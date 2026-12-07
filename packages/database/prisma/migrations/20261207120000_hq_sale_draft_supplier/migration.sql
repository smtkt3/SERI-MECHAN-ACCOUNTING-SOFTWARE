BEGIN;
-- Allow a pending supplier only on an unposted HQ sale revision during ADR-028.
-- Keep the locked company command, journal preparation, source scope and replay logic intact.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
  original text := $before$IF document_kind='sale' AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE
      (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid) AND p.kind='supplier' AND p.active) THEN$before$;
  revised text := $after$IF document_kind='sale' AND NOT (
      NOT (draft ? 'supplierId') AND EXISTS (
        SELECT 1 FROM config.hq_directory_rehearsal h
        WHERE (h.tenant_id,h.company_id)=(t,c) AND h.activated_at<=clock_timestamp()
          AND clock_timestamp()<h.activated_at+interval '168 hours'
          AND accounting.workflow_actor_has(t,c,actor,subject,'travel.master.manage')
      )
    ) AND NOT EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE
      (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid) AND p.kind='supplier' AND p.active) THEN$after$;
BEGIN
  IF regexp_count(definition,'IF document_kind=''sale'' AND NOT EXISTS [(]SELECT 1 FROM travel.ticket_parties p WHERE')<>1
    OR strpos(definition,original)=0 THEN RAISE EXCEPTION 'Unexpected ticket draft validation'; END IF;
  EXECUTE replace(definition,original,revised);
END $migration$;

-- The trusted company context and installed activation record determine eligibility.
CREATE FUNCTION travel.hq_party_rehearsal(aal text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT aal IS NOT DISTINCT FROM 'aal1' AND platform.current_scope_level()='company'
    AND EXISTS (SELECT 1 FROM config.hq_directory_rehearsal h
      WHERE (h.tenant_id,h.company_id)=(platform.current_tenant_id(),platform.current_company_id())
      AND h.activated_at<=clock_timestamp() AND clock_timestamp()<h.activated_at+interval '168 hours');
$$;
REVOKE ALL ON FUNCTION travel.hq_party_rehearsal(text) FROM PUBLIC,erp_app_runtime;

-- Only the party create/edit branch, encrypted profile operation and sector lookup change.
DO $migration$
DECLARE
  sig text;
  original text;
  revised text;
  definition text;
BEGIN
  FOR sig,original,revised IN VALUES
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
   $old$IF action_name IN ('party-create','party-edit','party-disable') THEN
    IF aal IS DISTINCT FROM 'aal2' THEN$old$,
   $new$IF action_name IN ('party-create','party-edit','party-disable') THEN
    IF aal IS DISTINCT FROM 'aal2' AND NOT (
      travel.hq_party_rehearsal(aal) AND action_name IN ('party-create','party-edit')
      AND coalesce(input->>'kind','') IN ('agent','direct')
    ) THEN$new$),
  ('travel.party_profile(text,text,uuid,uuid,integer,text)',
   $old$IF aal IS DISTINCT FROM 'aal2' THEN$old$,
   $new$IF aal IS DISTINCT FROM 'aal2' AND NOT travel.hq_party_rehearsal(aal) THEN$new$),
  ('travel.ticket_master(text,text,text,text,jsonb)',
   $old$IF mode='sector-check' THEN
    IF aal IS DISTINCT FROM 'aal2' THEN$old$,
   $new$IF mode='sector-check' THEN
    IF aal IS DISTINCT FROM 'aal2' AND NOT travel.hq_party_rehearsal(aal) THEN$new$)
  LOOP
    definition := pg_get_functiondef(sig::regprocedure);
    IF strpos(definition,original)=0 OR strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected party gateway definition for %',sig;
    END IF;
    EXECUTE replace(definition,original,revised);
  END LOOP;
END $migration$;
COMMIT;
