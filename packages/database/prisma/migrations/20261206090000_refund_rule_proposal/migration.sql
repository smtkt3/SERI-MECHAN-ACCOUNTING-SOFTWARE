BEGIN;
CREATE TABLE config.ticket_refund_rule_drafts (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 operation_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 proposal jsonb NOT NULL CHECK(jsonb_typeof(proposal)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,revision), UNIQUE(tenant_id,company_id,actor_id,operation_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE config.ticket_refund_rule_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.ticket_refund_rule_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY refund_rule_read ON config.ticket_refund_rule_drafts FOR SELECT TO erp_migrator USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY refund_rule_insert ON config.ticket_refund_rule_drafts FOR INSERT TO erp_migrator WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND actor_id=platform.current_actor_id());
REVOKE ALL ON config.ticket_refund_rule_drafts FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER refund_rule_history BEFORE UPDATE OR DELETE ON config.ticket_refund_rule_drafts FOR EACH ROW EXECUTE FUNCTION accounting.protect_posting_history();
CREATE TRIGGER refund_rule_truncate BEFORE TRUNCATE ON config.ticket_refund_rule_drafts FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

-- Proposals are exclusively read by Settings. Saving a proposal cannot activate a posting policy.
CREATE FUNCTION travel.ticket_refund_rule_draft(subject text,aal text,action_name text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 previous config.ticket_refund_rule_drafts%ROWTYPE; latest config.ticket_refund_rule_drafts%ROWTYPE;
BEGIN
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR actor IS NULL OR NOT accounting.journal_company_scope(t,c) THEN
   RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') THEN
   RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF action_name='save-rule' THEN
   IF aal IS DISTINCT FROM 'aal2' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') THEN
     RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
   PERFORM accounting.lock_journal_company(t,c,true);
   SELECT * INTO previous FROM config.ticket_refund_rule_drafts WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,(input->>'operationId')::uuid);
   IF FOUND THEN
     IF previous.proposal IS DISTINCT FROM input->'proposal' OR previous.revision-1 IS DISTINCT FROM (input->>'expectedVersion')::int THEN
       RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
     RETURN jsonb_build_object('version',previous.revision,'proposal',previous.proposal);
   END IF;
 ELSIF action_name<>'rule' THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 SELECT * INTO latest FROM config.ticket_refund_rule_drafts WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1;
 IF action_name='save-rule' THEN
   IF coalesce(latest.revision,0) IS DISTINCT FROM (input->>'expectedVersion')::int THEN RAISE EXCEPTION 'REFUND_RULE_STALE' USING ERRCODE='40001'; END IF;
   INSERT INTO config.ticket_refund_rule_drafts(id,tenant_id,company_id,revision,actor_id,operation_id,proposal)
     VALUES(accounting.journal_uuid_v7(),t,c,coalesce(latest.revision,0)+1,actor,(input->>'operationId')::uuid,input->'proposal') RETURNING * INTO latest;
 END IF;
 RETURN jsonb_build_object('version',coalesce(latest.revision,0),'proposal',latest.proposal);
END $$;
REVOKE ALL ON FUNCTION travel.ticket_refund_rule_draft(text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.ticket_refund_rule_draft(text,text,text,jsonb) TO erp_app_runtime;
COMMIT;
