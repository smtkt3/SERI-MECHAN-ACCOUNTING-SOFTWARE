BEGIN;
SET LOCAL lock_timeout='8s';
CREATE TABLE integration.sabre_iur_files (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,
  pcc varchar(4) NOT NULL, environment text NOT NULL CHECK(environment IN ('CERT','PROD')),
  digest varchar(64) NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(), record jsonb NOT NULL,
  sale_id uuid,
  UNIQUE(tenant_id,company_id,pcc,environment,digest),
  FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY(tenant_id,company_id,sale_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sabre_iur_company_idx ON integration.sabre_iur_files(tenant_id,company_id,pcc,environment,id DESC);
CREATE INDEX sabre_iur_sale_idx ON integration.sabre_iur_files(tenant_id,company_id,sale_id);
ALTER TABLE integration.sabre_iur_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.sabre_iur_files FORCE ROW LEVEL SECURITY;
CREATE POLICY iur_read ON integration.sabre_iur_files FOR SELECT TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY iur_insert ON integration.sabre_iur_files FOR INSERT TO erp_migrator WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY iur_link ON integration.sabre_iur_files FOR UPDATE TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON integration.sabre_iur_files FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION integration.iur_ticket_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.draft->>'kind'='sale' AND EXISTS (
    SELECT 1 FROM integration.sabre_iur_files f JOIN travel.ticket_revisions original
      ON (original.tenant_id,original.company_id,original.document_id,original.revision)=(f.tenant_id,f.company_id,f.sale_id,1)
    WHERE (f.tenant_id,f.company_id)=(NEW.tenant_id,NEW.company_id) AND f.sale_id IS NOT NULL AND
      ((f.sale_id=NEW.document_id AND (upper(NEW.draft->>'pnr') IS DISTINCT FROM upper(original.draft->>'pnr')
        OR (SELECT array_agg(l->>'ticketNumber' ORDER BY l->>'ticketNumber') FROM jsonb_array_elements(NEW.draft->'lines') l)
          IS DISTINCT FROM (SELECT array_agg(l->>'ticketNumber' ORDER BY l->>'ticketNumber') FROM jsonb_array_elements(original.draft->'lines') l)))
      OR (f.sale_id<>NEW.document_id AND EXISTS(SELECT 1 FROM jsonb_array_elements(original.draft->'lines') l
        JOIN jsonb_array_elements(NEW.draft->'lines') n ON n->>'ticketNumber'=l->>'ticketNumber'))))
    THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION integration.iur_ticket_guard() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER iur_ticket_guard BEFORE INSERT ON travel.ticket_revisions FOR EACH ROW EXECUTE FUNCTION integration.iur_ticket_guard();

CREATE FUNCTION integration.iur_view(f integration.sabre_iur_files)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',f.id,'receivedAt',f.received_at,'environment',f.environment,'record',f.record,'saleId',f.sale_id,
    'customer',(SELECT CASE WHEN count(*)=1 THEN jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'kind',p.kind,'code',p.code))->0 END
      FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id)=(f.tenant_id,f.company_id)
        AND p.active AND p.kind IN ('agent','direct') AND jsonb_array_length(f.record->'customerCodes')=1
        AND NOT (f.record->'warnings' ? 'customer') AND p.code=f.record->'customerCodes'->>0))
$$;
REVOKE ALL ON FUNCTION integration.iur_view(integration.sabre_iur_files) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.sabre_iur(subject text,aal text,correlation text,op text,feed jsonb,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
  t uuid := platform.current_tenant_id(); c uuid := platform.current_company_id(); actor uuid := platform.current_actor_id();
  p text := feed->>'pcc'; env text := feed->>'environment'; f integration.sabre_iur_files%ROWTYPE;
  proposed_draft jsonb := input->'draft'; result jsonb; matched_customer text;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level() IS DISTINCT FROM 'company'
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
    OR (t,c) IS DISTINCT FROM ((feed->>'tenantId')::uuid,(feed->>'companyId')::uuid)
    OR env IS NULL OR env NOT IN ('CERT','PROD') OR p IS NULL OR p !~ '^[A-Z0-9]{4}$'
    THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  IF op IN ('receive','draft') AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
    THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
  IF op='receive' THEN
    IF subject IS DISTINCT FROM feed->>'actorSubject' OR (input->>'pcc' IS NOT NULL AND input->>'pcc'<>p)
      OR (input->>'pcc' IS NULL AND (input->>'reference' IS NOT NULL OR input->'tickets'<>'[]'::jsonb OR input->'customerCodes'<>'[]'::jsonb))
      THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
    INSERT INTO integration.sabre_iur_files(id,tenant_id,company_id,pcc,environment,digest,record)
      VALUES(accounting.journal_uuid_v7(),t,c,p,env,input->>'digest',input) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT f FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment,x.digest)=(t,c,p,env,input->>'digest');
    IF f.record IS DISTINCT FROM input THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',f.id);
  ELSIF op='list' THEN
    RETURN (WITH page AS MATERIALIZED (SELECT x FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment)=(t,c,p,env)
      AND (input->>'cursor' IS NULL OR x.id<(input->>'cursor')::uuid) ORDER BY x.id DESC LIMIT 31)
      SELECT jsonb_build_object('enabled',true,'items',coalesce((SELECT jsonb_agg(integration.iur_view(x) ORDER BY (x).id DESC)
        FROM (SELECT x FROM page ORDER BY (x).id DESC LIMIT 30) q),'[]'::jsonb),
        'nextCursor',(SELECT (x).id FROM page ORDER BY (x).id DESC OFFSET 29 LIMIT 1)
          ) || CASE WHEN (SELECT count(*) FROM page)<=30 THEN '{"nextCursor":null}'::jsonb ELSE '{}'::jsonb END);
  END IF;
  IF op='draft' THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED'; END IF;
    PERFORM accounting.lock_journal_company(t,c,true);
  END IF;
  SELECT * INTO f FROM integration.sabre_iur_files x WHERE (x.tenant_id,x.company_id,x.pcc,x.environment,x.id)=(t,c,p,env,(input->>'id')::uuid);
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF op='detail' THEN RETURN integration.iur_view(f); END IF;
  IF op<>'draft' OR env<>'PROD' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
    OR input->>'originalIssueConfirmed' IS DISTINCT FROM 'true' OR f.record->>'transaction' IS DISTINCT FROM '1'
    OR (f.record->'warnings')-'customer' IS DISTINCT FROM '[]'::jsonb OR f.record->>'pcc' IS DISTINCT FROM p
    OR proposed_draft->>'pnr' IS NULL OR upper(proposed_draft->>'pnr') IS DISTINCT FROM f.record->>'reference'
    OR jsonb_array_length(f.record->'tickets') NOT BETWEEN 1 AND 60
    OR jsonb_array_length(f.record->'tickets') IS DISTINCT FROM jsonb_array_length(proposed_draft->'lines')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(f.record->'tickets') ticket WHERE
      (SELECT count(*) FROM jsonb_array_elements(proposed_draft->'lines') l WHERE l->>'ticketNumber' ~ '^[0-9]{13}$'
        AND left(l->>'ticketNumber',3)=l->>'issuer' AND right(l->>'ticketNumber',10)=ticket->>'serial'
        AND (l->>'carrier',l->>'passenger',l->>'category')=(ticket->>'carrier',ticket->>'passenger',ticket->>'category'))<>1)
    THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF f.sale_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM travel.ticket_revisions r WHERE
      (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,f.sale_id,1) AND r.draft=proposed_draft)
      THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',f.sale_id,'replayed',true);
  END IF;
  matched_customer := integration.iur_view(f)->'customer'->>'id';
  IF matched_customer IS NOT NULL AND matched_customer IS DISTINCT FROM proposed_draft->>'customerId'
    THEN RAISE EXCEPTION 'IUR_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT 1 FROM travel.ticket_documents d JOIN travel.ticket_revisions r
     ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision),
     LATERAL jsonb_array_elements(r.draft->'lines') existing, LATERAL jsonb_array_elements(proposed_draft->'lines') incoming
     WHERE (d.tenant_id,d.company_id,d.kind)=(t,c,'sale') AND existing->>'ticketNumber'=incoming->>'ticketNumber')
    THEN RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505'; END IF;
  result := travel.ticketing_write(subject,aal,correlation,'create',NULL,jsonb_build_object('operationId',input->>'operationId','draft',proposed_draft));
  UPDATE integration.sabre_iur_files SET sale_id=(result->>'id')::uuid WHERE id=f.id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION travel.sabre_iur(text,text,text,text,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.sabre_iur(text,text,text,text,jsonb,jsonb) TO erp_app_runtime;
COMMIT;
