BEGIN;

INSERT INTO platform.permissions
  (id, code, module, scope_level, sensitivity, requires_mfa, requires_sod, is_implemented, description)
VALUES
  ('019b0aaa-3000-7000-8100-000000000001','accounting.refund_policy.approve','accounting','company','critical',true,true,true,
   'Independently approve refund posting terms submitted through Settings');

ALTER TABLE platform.role_assignments ADD COLUMN expires_at timestamptz;
-- Membership resolution and database financial gateways consult this FORCE RLS table.
-- Existing indefinite assignments retain their current visibility.
CREATE POLICY active_grant_lifetime ON platform.role_assignments AS RESTRICTIVE
  FOR SELECT TO PUBLIC USING (expires_at IS NULL OR expires_at > statement_timestamp());

CREATE OR REPLACE FUNCTION travel.ticket_refund_rule_draft(subject text,aal text,action_name text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 previous config.ticket_refund_rule_drafts%ROWTYPE; latest config.ticket_refund_rule_drafts%ROWTYPE;
BEGIN
 IF platform.current_scope_level() IS DISTINCT FROM 'company' OR actor IS NULL OR NOT accounting.journal_company_scope(t,c) THEN
   RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF action_name IS NULL OR action_name NOT IN ('rule','save-rule') THEN
   RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
 END IF;
 -- This gateway returns only the company policy draft. Ticket amounts use a separate gateway.
 IF NOT COALESCE((
   accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')
   AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
 ) OR (
   accounting.workflow_actor_has(t,c,actor,subject,'accounting.configuration.read')
   AND (accounting.workflow_actor_has(t,c,actor,subject,'accounting.refund_policy.approve')
     OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.configuration.approve')
     OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage'))
 ), false) THEN
   RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
 END IF;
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
 END IF;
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
