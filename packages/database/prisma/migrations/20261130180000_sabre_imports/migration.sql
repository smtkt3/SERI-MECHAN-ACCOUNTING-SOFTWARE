BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE integration.sabre_observations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  branch_id uuid,
  environment text NOT NULL CHECK (environment IN ('CERT','PROD')),
  pcc varchar(4) NOT NULL CHECK (pcc ~ '^[A-Z0-9]{4}$'),
  credential_version varchar(40) NOT NULL,
  reference varchar(70) NOT NULL,
  kind text NOT NULL CHECK (kind IN ('booking','document')),
  service text NOT NULL CHECK (service IN ('getBooking','agencyDocument')),
  mapping_version varchar(40) NOT NULL DEFAULT 'get-booking-v1.33-r1',
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  correlation varchar(128) NOT NULL,
  digest varchar(64) CHECK (digest ~ '^[a-f0-9]{64}$'),
  error varchar(64),
  provider_code varchar(64) CHECK (provider_code ~ '^[A-Z0-9_.-]+$'),
  auth_verified boolean NOT NULL,
  booking jsonb CHECK (booking IS NULL OR jsonb_typeof(booking)='object'),
  redacted_response jsonb,
  UNIQUE (tenant_id,company_id,id),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (booking IS NOT NULL OR error IS NOT NULL)
);
CREATE INDEX sabre_observations_connection_idx ON integration.sabre_observations(tenant_id,company_id,connection_id,environment,pcc,id DESC);

CREATE TABLE integration.sabre_sale_claims (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  number varchar(13) NOT NULL CHECK (number ~ '^[0-9]{13}$'),
  issued_on date NOT NULL,
  issuing_pcc varchar(4) NOT NULL CHECK (issuing_pcc ~ '^[A-Z0-9]{4}$'),
  actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  correlation varchar(128) NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  selection jsonb NOT NULL CHECK (jsonb_typeof(selection)='object'),
  UNIQUE (tenant_id,company_id,number),
  FOREIGN KEY (tenant_id,company_id,observation_id) REFERENCES integration.sabre_observations(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,sale_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sabre_claims_sale_idx ON integration.sabre_sale_claims(tenant_id,company_id,sale_id);

DO $$
DECLARE
  rel regclass;
  external_role text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['integration.sabre_observations'::regclass,'integration.sabre_sale_claims'::regclass] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
    EXECUTE format('CREATE POLICY sabre_owner_select ON %s FOR SELECT TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id))',rel);
    EXECUTE format('CREATE POLICY sabre_owner_insert ON %s FOR INSERT TO erp_migrator WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))',rel);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
    EXECUTE format('CREATE TRIGGER sabre_immutable BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history()',rel);
    EXECUTE format('CREATE TRIGGER sabre_no_truncate BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history()',rel);
    FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
        EXECUTE format('REVOKE ALL ON %s FROM %I',rel,external_role);
      END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION integration.sabre_claim_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.draft->>'kind'='sale' AND EXISTS (
    SELECT 1 FROM integration.sabre_sale_claims c
    WHERE (c.tenant_id,c.company_id)=(NEW.tenant_id,NEW.company_id)
      AND (
        c.sale_id<>NEW.document_id AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(NEW.draft->'lines') l WHERE l->>'ticketNumber'=c.number
        ) OR c.sale_id=NEW.document_id AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(NEW.draft->'lines') l
          WHERE l->>'ticketNumber'=c.number AND l->>'issuer'=left(c.number,3)
        )
      )
  ) THEN
    RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sabre_claim_guard BEFORE INSERT ON travel.ticket_revisions
  FOR EACH ROW EXECUTE FUNCTION integration.sabre_claim_guard();

CREATE FUNCTION integration.sabre_linked_sale(item integration.sabre_observations)
RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(DISTINCT c.sale_id)=1 THEN (array_agg(DISTINCT c.sale_id))[1] END
  FROM jsonb_array_elements(item.booking->'documents') ticket
  JOIN integration.sabre_sale_claims c ON (c.tenant_id,c.company_id)=(item.tenant_id,item.company_id)
    AND c.number=coalesce(ticket->>'relatedNumber',ticket->>'number')
  WHERE item.environment='PROD' AND ticket->>'kind'='TICKET'
    AND (ticket->>'event'='adjustment' OR (c.issued_on,c.issuing_pcc)=((ticket->>'issueDate')::date,ticket->>'issuingPcc'))
$$;

CREATE FUNCTION integration.sabre_observation_view(item integration.sabre_observations, include_cost boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'id',item.id,'reference',item.reference,'pcc',item.pcc,'kind',item.kind,'environment',item.environment,
    'fetchedAt',item.fetched_at,'digest',item.digest,'error',item.error,'service',item.service,'providerCode',item.provider_code,
    'mappingVersion',item.mapping_version,
    'linkedSaleId',integration.sabre_linked_sale(item),
    'booking',CASE WHEN include_cost OR item.booking IS NULL THEN item.booking ELSE
      jsonb_set(item.booking,'{documents}',coalesce((
        SELECT jsonb_agg(value || '{"baseFare":null,"taxes":null,"total":null,"commission":null,"commissionCurrency":null,"taxBreakdown":[]}'::jsonb ORDER BY position)
        FROM jsonb_array_elements(item.booking->'documents') WITH ORDINALITY AS doc(value,position)
      ),'[]'::jsonb)) END
  )
$$;

CREATE FUNCTION integration.sabre_sale_candidates(item integration.sabre_observations)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'documentNumber',document_number,
    'status',status,'pnr',pnr,'exact',exact) ORDER BY exact DESC,id),'[]'::jsonb)
  FROM (
    SELECT d.id,d.document_number,d.status,r.draft->>'pnr' AS pnr,
      d.status<>'cancelled' AND coalesce(upper(r.draft->>'pnr')=upper(item.booking->>'locator'),false)
      AND (SELECT count(*) FROM jsonb_array_elements(item.booking->'documents') x WHERE x->>'kind'='TICKET')
        =jsonb_array_length(r.draft->'lines')
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(item.booking->'documents') x
        WHERE x->>'kind'='TICKET' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(r.draft->'lines') y
          WHERE y->>'ticketNumber'=x->>'number' AND y->>'issuer'=left(x->>'number',3)
        )
      ) AS exact
    FROM travel.ticket_documents d JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
    WHERE (d.tenant_id,d.company_id,d.kind)=(item.tenant_id,item.company_id,'sale')
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(item.booking->'documents') x
        JOIN LATERAL jsonb_array_elements(r.draft->'lines') y ON y->>'ticketNumber'=coalesce(x->>'relatedNumber',x->>'number')
        WHERE x->>'kind'='TICKET'
      )
    ORDER BY exact DESC,d.id LIMIT 20
  ) choices
$$;

CREATE FUNCTION travel.sabre_import(subject text, aal text, correlation_id text, operation text, scope jsonb, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  connection uuid := (scope->>'connectionId')::uuid;
  branch uuid := (scope->>'branchId')::uuid;
  env text := scope->>'environment';
  pcc_code text := scope->>'pcc';
  item integration.sabre_observations%ROWTYPE;
  draft jsonb;
  tickets jsonb;
  candidates jsonb;
  linked uuid;
  result jsonb;
  can_cost boolean;
  customer_hint uuid;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
    WHERE (b->>'tenantId',b->>'companyId',b->>'branchId',b->>'branchStatus',b->>'membershipStatus')
      =(t::text,c::text,branch::text,'active','active')
  ) THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  can_cost := accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost');
  IF operation IN ('stage','diagnostic','create','link')
    AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF operation IN ('diagnostic','create','link') AND NOT can_cost THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF connection IS NULL OR env IS NULL OR pcc_code IS NULL THEN
    RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501';
  END IF;

  IF operation='list' THEN
    RETURN (WITH page AS MATERIALIZED (
      SELECT x AS observed,x.id FROM integration.sabre_observations x
      WHERE (x.tenant_id,x.company_id,x.connection_id,x.environment,x.pcc)=(t,c,connection,env,pcc_code)
        AND x.branch_id IS NOT DISTINCT FROM branch
        AND (input->>'cursor' IS NULL OR x.id<(input->>'cursor')::uuid)
        AND (input->>'from' IS NULL OR (x.fetched_at AT TIME ZONE 'UTC')::date>=(input->>'from')::date)
        AND (input->>'to' IS NULL OR (x.fetched_at AT TIME ZONE 'UTC')::date<=(input->>'to')::date)
        AND (input->>'reference' IS NULL OR upper(x.reference)=upper(input->>'reference'))
        AND (input->>'status' IS NULL OR (input->>'status'='failed')=(x.error IS NOT NULL))
      ORDER BY x.id DESC LIMIT 31
    ) SELECT jsonb_build_object(
      'items',coalesce(jsonb_agg(integration.sabre_observation_view(observed,can_cost) ORDER BY id DESC),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>30 THEN (SELECT id FROM page ORDER BY id DESC OFFSET 29 LIMIT 1) END,
      'lastChecks',(SELECT coalesce(jsonb_object_agg(latest.service,jsonb_build_object('fetchedAt',latest.fetched_at,
        'error',latest.error,'authVerified',latest.auth_verified)),'{}'::jsonb)
        FROM (SELECT DISTINCT ON (o.service) o.service,o.fetched_at,o.error,o.auth_verified FROM integration.sabre_observations o
          WHERE (o.tenant_id,o.company_id,o.connection_id,o.environment,o.pcc,o.credential_version)
            =(t,c,connection,env,pcc_code,scope->>'credentialVersion') AND o.branch_id IS NOT DISTINCT FROM branch
          ORDER BY o.service,o.id DESC) latest)
      ) FROM (SELECT * FROM page ORDER BY id DESC LIMIT 30) visible);
  ELSIF operation='stage' THEN
    INSERT INTO integration.sabre_observations(id,tenant_id,company_id,connection_id,branch_id,environment,pcc,
      credential_version,reference,kind,service,actor_id,correlation,digest,error,provider_code,auth_verified,booking,redacted_response)
    VALUES (accounting.journal_uuid_v7(),t,c,connection,branch,env,pcc_code,scope->>'credentialVersion',
      input->>'reference',input->>'kind',input->>'service',actor,correlation_id,input->>'digest',input->>'error',
      input->>'providerCode',(input->>'authVerified')::boolean,nullif(input->'booking','null'::jsonb),nullif(input->'response','null'::jsonb))
    RETURNING * INTO item;
    RETURN integration.sabre_observation_view(item,can_cost);
  END IF;

  SELECT * INTO item FROM integration.sabre_observations x
    WHERE (x.tenant_id,x.company_id,x.connection_id,x.environment,x.pcc,x.id)=(t,c,connection,env,pcc_code,(input->>'id')::uuid)
      AND x.branch_id IS NOT DISTINCT FROM branch;
  IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF scope->>'matchDkToPartyCode'='true' AND operation IN ('review','create','link') THEN
    SELECT (array_agg(id))[1] INTO customer_hint FROM travel.ticket_parties
    WHERE (tenant_id,company_id,code)=(t,c,item.booking->>'agencyCustomerNumber')
      AND kind IN ('agent','direct') AND active HAVING count(*)=1;
  END IF;
  IF operation='diagnostic' THEN
    RETURN jsonb_build_object('observation',integration.sabre_observation_view(item,true),'response',item.redacted_response);
  ELSIF operation='review' THEN
    RETURN jsonb_build_object('observation',integration.sabre_observation_view(item,can_cost),
      'companyCurrency',(SELECT base_currency FROM platform.companies WHERE (tenant_id,id)=(t,c)),
      'suggestedCustomerId',customer_hint,
      'candidates',CASE WHEN env='PROD' THEN integration.sabre_sale_candidates(item) ELSE '[]'::jsonb END);
  END IF;

  IF env<>'PROD' OR item.error IS NOT NULL OR operation NOT IN ('create','link')
     OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM accounting.lock_journal_company(t,c,true);
  linked := integration.sabre_linked_sale(item);
  SELECT jsonb_agg(doc) INTO tickets FROM jsonb_array_elements(item.booking->'documents') doc WHERE doc->>'kind'='TICKET';
  IF tickets IS NULL OR item.booking->>'ticketed' IS DISTINCT FROM 'true'
    OR item.booking->>'content' IS DISTINCT FROM 'ATPCO'
    OR (item.booking->'warnings') - 'ANCILLARIES_PRESENT'::text IS DISTINCT FROM '[]'::jsonb
    OR jsonb_array_length(tickets) NOT BETWEEN 1 AND 60
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(tickets) doc LEFT JOIN platform.companies owner ON (owner.tenant_id,owner.id)=(t,c)
      WHERE doc->>'event' IS DISTINCT FROM 'issued' OR doc->>'issuingPcc' IS DISTINCT FROM pcc_code
        OR doc->>'issueDate' IS NULL OR doc->>'travelerIndex' IS NULL
        OR doc->>'currency' IS DISTINCT FROM owner.base_currency OR doc->>'total' IS NULL
    ) THEN RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  IF linked IS NOT NULL THEN
    IF (operation='link' AND linked<>(input->>'documentId')::uuid) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(tickets) doc WHERE NOT EXISTS (
        SELECT 1 FROM integration.sabre_sale_claims claim WHERE (claim.tenant_id,claim.company_id,claim.sale_id,claim.number,
          claim.issued_on,claim.issuing_pcc)=(t,c,linked,doc->>'number',(doc->>'issueDate')::date,doc->>'issuingPcc')
      )
    ) THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('id',linked,'replayed',true);
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(tickets) doc JOIN integration.sabre_sale_claims claim
      ON (claim.tenant_id,claim.company_id,claim.number)=(t,c,doc->>'number')
  ) THEN RAISE EXCEPTION 'SABRE_TICKET_CLAIMED' USING ERRCODE='23505'; END IF;
  candidates := integration.sabre_sale_candidates(item);
  IF operation='create' THEN
    IF jsonb_array_length(candidates)>0 THEN RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505'; END IF;
    draft := input->'draft';
    IF draft->>'sourceId' IS NULL OR draft->>'routeId' IS NULL
      OR upper(draft->>'pnr') IS DISTINCT FROM upper(item.booking->>'locator')
      OR jsonb_array_length(draft->'lines') IS DISTINCT FROM jsonb_array_length(tickets)
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(tickets) doc
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(draft->'lines') line WHERE (line->>'ticketNumber',line->>'issuer',line->>'carrier')
            =(doc->>'number',left(doc->>'number',3),doc->>'carrier')
        )
      ) THEN RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
    result := travel.ticketing_write(subject,aal,correlation_id,'create',NULL,
      jsonb_build_object('operationId',input->>'operationId','draft',draft));
    linked := (result->>'id')::uuid;
  ELSE
    linked := (input->>'documentId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(candidates) candidate WHERE (candidate->>'id',candidate->>'exact')=(linked::text,'true')) THEN
      RAISE EXCEPTION 'SABRE_DUPLICATE_CANDIDATE' USING ERRCODE='23505';
    END IF;
    SELECT r.draft INTO STRICT draft FROM travel.ticket_documents d JOIN travel.ticket_revisions r
      ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(d.tenant_id,d.company_id,d.id,d.revision)
      WHERE (d.tenant_id,d.company_id,d.id)=(t,c,linked);
  END IF;
  INSERT INTO integration.sabre_sale_claims(id,tenant_id,company_id,observation_id,sale_id,number,issued_on,issuing_pcc,actor_id,correlation,selection)
  SELECT accounting.journal_uuid_v7(),t,c,item.id,linked,doc->>'number',(doc->>'issueDate')::date,doc->>'issuingPcc',actor,correlation_id,
    jsonb_build_object('rule',CASE WHEN customer_hint::text=draft->>'customerId' THEN 'exact-master-dk-code-v1'
      ELSE 'operator-reviewed-v1' END,'operation',operation,'customerId',draft->>'customerId',
      'supplierId',draft->>'supplierId','sourceId',draft->>'sourceId','routeId',draft->>'routeId',
      'sourceDk',item.booking->>'agencyCustomerNumber')
  FROM jsonb_array_elements(tickets) doc;
  RETURN jsonb_build_object('id',linked);
END $$;

REVOKE ALL ON FUNCTION travel.sabre_import(text,text,text,text,jsonb,jsonb),
  integration.sabre_claim_guard(),integration.sabre_linked_sale(integration.sabre_observations),
  integration.sabre_observation_view(integration.sabre_observations,boolean),
  integration.sabre_sale_candidates(integration.sabre_observations) FROM PUBLIC,erp_app_runtime;
DO $$
DECLARE
  external_role text;
  fn regprocedure;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      FOREACH fn IN ARRAY ARRAY['travel.sabre_import(text,text,text,text,jsonb,jsonb)'::regprocedure,
        'integration.sabre_claim_guard()'::regprocedure,'integration.sabre_linked_sale(integration.sabre_observations)'::regprocedure,
        'integration.sabre_observation_view(integration.sabre_observations,boolean)'::regprocedure,
        'integration.sabre_sale_candidates(integration.sabre_observations)'::regprocedure] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',fn,external_role);
      END LOOP;
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.sabre_import(text,text,text,text,jsonb,jsonb) TO erp_app_runtime;
COMMIT;
