BEGIN;

-- This transaction-local marker is set only for the validated Master Entry party/profile routes.
CREATE FUNCTION travel.master_entry_party_session(aal text) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT aal IS NOT DISTINCT FROM 'aal1'
    AND platform.current_scope_level() IS NOT DISTINCT FROM 'company'
    AND current_setting('app.master_entry_party',true) IS NOT DISTINCT FROM 'on';
$$;
REVOKE ALL ON FUNCTION travel.master_entry_party_session(text) FROM PUBLIC,erp_app_runtime;

-- Keep the existing owner, grants, checks, transaction locks and audit logic of each gateway.
DO $migration$
DECLARE
  sig text;
  original text;
  revised text;
  definition text;
BEGIN
  FOR sig,original,revised IN VALUES
  ('travel.ticket_master(text,text,text,text,jsonb)',
   $old$ELSIF aal IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF operation IS NULL$old$,
   $new$ELSIF aal IS NULL OR aal NOT IN ('aal1','aal2') THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF operation IS NULL$new$),
  ('travel.ticket_master(text,text,text,text,jsonb)',
   $old$deadline IS NULL OR (mode='routine-save' AND deadline<=clock_timestamp())$old$,
   $new$(mode='routine-save' AND (deadline IS NULL OR deadline<=clock_timestamp()))$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
   $old$IF action_name='receiving-account' THEN
    IF aal IS DISTINCT FROM 'aal2' OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') THEN$old$,
   $new$IF action_name='receiving-account' THEN
    IF aal IS NULL OR aal NOT IN ('aal1','aal2') OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') THEN$new$),
  ('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
   $old$travel.hq_party_rehearsal(aal) AND action_name IN ('party-create','party-edit')$old$,
   $new$(travel.hq_party_rehearsal(aal) OR travel.master_entry_party_session(aal))
      AND action_name IN ('party-create','party-edit')$new$),
  ('travel.party_profile(text,text,uuid,uuid,integer,text)',
   $old$IF aal IS DISTINCT FROM 'aal2' AND NOT travel.hq_party_rehearsal(aal) THEN$old$,
   $new$IF aal IS DISTINCT FROM 'aal2' AND NOT (travel.hq_party_rehearsal(aal) OR travel.master_entry_party_session(aal)) THEN$new$),
  ('travel.ticket_master(text,text,text,text,jsonb)',
   $old$IF mode='sector-check' THEN
    IF aal IS DISTINCT FROM 'aal2' AND NOT travel.hq_party_rehearsal(aal) THEN$old$,
   $new$IF mode='sector-check' THEN
    IF aal IS DISTINCT FROM 'aal2' AND NOT (travel.hq_party_rehearsal(aal) OR travel.master_entry_party_session(aal)) THEN$new$),
  ('assets.asset_draft_register(text,text,text,text,jsonb)',
   $old$IF aal IS DISTINCT FROM 'aal2' THEN RETURN jsonb_build_object('error','MFA_ASSURANCE_REQUIRED'); END IF;$old$,
   $new$IF aal IS NULL OR aal NOT IN ('aal1','aal2') THEN RETURN jsonb_build_object('error','MFA_ASSURANCE_REQUIRED'); END IF;$new$)
  LOOP
    definition := pg_get_functiondef(sig::regprocedure);
    IF strpos(definition,original)=0 OR strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
      RAISE EXCEPTION 'Unexpected Master Entry gateway definition for %',sig;
    END IF;
    EXECUTE replace(definition,original,revised);
  END LOOP;
END $migration$;

COMMIT;
