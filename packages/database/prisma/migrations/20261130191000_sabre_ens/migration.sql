BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE integration.sabre_ens_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  branch_id uuid,
  subscription_id uuid NOT NULL,
  message_id varchar(160) NOT NULL,
  reference varchar(6) NOT NULL CHECK (reference ~ '^[A-Z0-9]{6}$'),
  environment text NOT NULL CHECK (environment IN ('CERT','PROD')),
  pcc varchar(4) NOT NULL CHECK (pcc ~ '^[A-Z0-9]{4}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','duplicate','unticketed','failed')),
  attempts integer NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  evidence varchar(64) CHECK (evidence ~ '^[a-f0-9]{64}$'),
  observation_id uuid,
  CONSTRAINT sabre_ens_delivery_key UNIQUE (tenant_id,company_id,connection_id,subscription_id,message_id,reference),
  CHECK ((status IN ('confirmed','duplicate'))=(observation_id IS NOT NULL)),
  CHECK ((status='confirmed')=(evidence IS NOT NULL)),
  FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,observation_id) REFERENCES integration.sabre_observations(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sabre_ens_due_idx ON integration.sabre_ens_events(tenant_id,company_id,connection_id,status,due_at);
CREATE UNIQUE INDEX sabre_ens_evidence_uq ON integration.sabre_ens_events(tenant_id,company_id,connection_id,environment,pcc,reference,evidence);
ALTER TABLE integration.sabre_ens_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.sabre_ens_events FORCE ROW LEVEL SECURITY;
CREATE POLICY sabre_ens_owner_read ON integration.sabre_ens_events FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY sabre_ens_owner_insert ON integration.sabre_ens_events FOR INSERT TO erp_migrator
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY sabre_ens_owner_update ON integration.sabre_ens_events FOR UPDATE TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE TRIGGER sabre_ens_no_delete BEFORE DELETE ON integration.sabre_ens_events
  FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER sabre_ens_no_truncate BEFORE TRUNCATE ON integration.sabre_ens_events
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();
REVOKE ALL ON integration.sabre_ens_events FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION integration.sabre_ens_customer(t uuid,c uuid,booking jsonb,scope jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=1 THEN jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'kind',p.kind))->0 END
  FROM travel.ticket_parties p
  WHERE (p.tenant_id,p.company_id)=(t,c) AND p.active AND p.kind IN ('direct','agent')
    AND p.code=coalesce((scope->'partyCodes')->>(booking->>'agencyCustomerNumber'),
      CASE WHEN scope->>'matchDkToPartyCode'='true' THEN booking->>'agencyCustomerNumber' END);
$$;
REVOKE ALL ON FUNCTION integration.sabre_ens_customer(uuid,uuid,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.sabre_ens(subject text, aal text, correlation_id text, operation text, scope jsonb, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='3s' AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  connection uuid := (scope->>'connectionId')::uuid;
  subscription uuid := (scope->>'subscriptionId')::uuid;
  branch uuid := (scope->>'branchId')::uuid;
  env text := scope->>'environment';
  pcc_code text := scope->>'pcc';
  job integration.sabre_ens_events%ROWTYPE;
  observed uuid;
  digest text := input->>'evidence';
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR connection IS NULL
    OR subscription IS NULL OR env IS NULL OR pcc_code IS NULL OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') OR
    (operation NOT IN ('status','party') AND NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  IF branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
    WHERE (b->>'tenantId',b->>'companyId',b->>'branchId',b->>'branchStatus',b->>'membershipStatus')
      =(t::text,c::text,branch::text,'active','active')
  ) THEN RAISE EXCEPTION 'SABRE_SCOPE_DENIED' USING ERRCODE='42501'; END IF;

  IF operation='enqueue' THEN
    INSERT INTO integration.sabre_ens_events(id,tenant_id,company_id,connection_id,branch_id,subscription_id,message_id,reference,environment,pcc)
    SELECT accounting.journal_uuid_v7(),t,c,connection,branch,subscription,input->>'messageId',r,env,pcc_code
      FROM jsonb_array_elements_text(input->'references') r
    ON CONFLICT (tenant_id,company_id,connection_id,subscription_id,message_id,reference) DO NOTHING;
    RETURN 'true'::jsonb;
  ELSIF operation='status' THEN
    RETURN (WITH events AS MATERIALIZED (
      SELECT e.status,e.reference,e.received_at,e.observation_id,e.id
      FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.environment,e.pcc)=(t,c,connection,env,pcc_code)
        AND e.branch_id IS NOT DISTINCT FROM branch
    ) SELECT jsonb_build_object('enabled',true,
      'pending',(SELECT count(*) FROM events WHERE status='pending'),
      'failed',(SELECT count(*) FROM events WHERE status='failed'),
      'lastReceivedAt',(SELECT max(received_at) FROM events),
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('observationId',obs,'reference',ref,'receivedAt',received,'customer',customer))
        FROM (SELECT e.observation_id obs,e.reference ref,e.received_at received,
                  integration.sabre_ens_customer(t,c,o.booking,scope) customer FROM events e
          JOIN integration.sabre_observations o ON (o.tenant_id,o.company_id,o.id)=(t,c,e.observation_id)
          WHERE e.status='confirmed' AND integration.sabre_linked_sale(o) IS NULL
          ORDER BY e.received_at DESC,e.id DESC LIMIT 20) visible),'[]'::jsonb)));
  ELSIF operation='party' THEN
    RETURN (SELECT jsonb_build_object('customer',integration.sabre_ens_customer(t,c,o.booking,scope))
      FROM integration.sabre_observations o
      WHERE (o.tenant_id,o.company_id,o.connection_id,o.environment,o.pcc,o.id)=(t,c,connection,env,pcc_code,(input->>'id')::uuid)
        AND o.branch_id IS NOT DISTINCT FROM branch AND EXISTS (
          SELECT 1 FROM integration.sabre_ens_events e WHERE (e.tenant_id,e.company_id,e.observation_id,e.status)=(t,c,o.id,'confirmed')
        ));
  ELSIF operation='claim' THEN
    WITH due AS (
      SELECT e.id FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.subscription_id,e.environment,e.pcc)=(t,c,connection,subscription,env,pcc_code)
        AND e.branch_id IS NOT DISTINCT FROM branch AND e.status='pending' AND e.due_at<=clock_timestamp()
      ORDER BY e.due_at,e.id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE integration.sabre_ens_events e SET attempts=e.attempts+1,due_at=clock_timestamp()+interval '40 seconds'
      FROM due WHERE e.id=due.id RETURNING e.* INTO job;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',job.id,'reference',job.reference,'attempt',job.attempts);
  ELSIF operation<>'complete' THEN
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;

  SELECT * INTO job FROM integration.sabre_ens_events e
    WHERE (e.tenant_id,e.company_id,e.connection_id,e.subscription_id,e.environment,e.pcc,e.id)=(t,c,connection,subscription,env,pcc_code,(input->>'id')::uuid)
      AND e.branch_id IS NOT DISTINCT FROM branch AND e.status='pending' AND e.attempts=(input->>'attempt')::int FOR UPDATE;
  IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
  IF input->>'status'='retry' THEN
    UPDATE integration.sabre_ens_events SET due_at=clock_timestamp()+make_interval(secs=>least(greatest((input->>'seconds')::int,1),300)) WHERE id=job.id;
  ELSIF input->>'status' IN ('failed','unticketed') THEN
    UPDATE integration.sabre_ens_events SET status=input->>'status' WHERE id=job.id;
  ELSIF input->>'status'='confirmed' AND digest IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ens-observation:'||t||':'||c||':'||connection||':'||env||':'||pcc_code||':'||job.reference||':'||digest,0));
    SELECT observation_id INTO observed FROM integration.sabre_ens_events e
      WHERE (e.tenant_id,e.company_id,e.connection_id,e.environment,e.pcc,e.reference,e.evidence)=(t,c,connection,env,pcc_code,job.reference,digest)
        AND e.branch_id IS NOT DISTINCT FROM branch;
    IF observed IS NOT NULL THEN
      UPDATE integration.sabre_ens_events SET status='duplicate',observation_id=observed WHERE id=job.id;
    ELSE
      observed := (travel.sabre_import(subject,aal,correlation_id,'stage',scope,
        (input->'snapshot')||jsonb_build_object('reference',job.reference,'kind','booking','service','getBooking'))->>'id')::uuid;
      UPDATE integration.sabre_ens_events SET status='confirmed',observation_id=observed,evidence=digest WHERE id=job.id;
    END IF;
  ELSE
    RAISE EXCEPTION 'SABRE_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN 'true'::jsonb;
END $$;

REVOKE ALL ON FUNCTION travel.sabre_ens(text,text,text,text,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=external_role) THEN
      EXECUTE format('REVOKE ALL ON integration.sabre_ens_events FROM %I',external_role);
      EXECUTE format('REVOKE ALL ON FUNCTION integration.sabre_ens_customer(uuid,uuid,jsonb,jsonb) FROM %I',external_role);
      EXECUTE format('REVOKE ALL ON FUNCTION travel.sabre_ens(text,text,text,text,jsonb,jsonb) FROM %I',external_role);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION travel.sabre_ens(text,text,text,text,jsonb,jsonb) TO erp_app_runtime;
COMMIT;
