BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION accounting.journal_approval_context(subject text, requested_workflow uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  w accounting.journal_workflows%ROWTYPE;
  rev accounting.journal_workflow_revisions%ROWTYPE;
  receipt accounting.posting_authorizations%ROWTYPE;
  choices jsonb := '[]'::jsonb;
  company_day date;
  selected_day date;
  gateway_context text := coalesce(current_setting('app.journal_gateway',true),'');
  maker_name text;
  checker_name text;
  checker_subject text;
  projection jsonb;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) THEN
    RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
  END IF;
  SELECT * INTO w FROM accounting.journal_workflows
    WHERE (tenant_id,company_id,id)=(t,c,requested_workflow);
  IF NOT FOUND THEN
    PERFORM set_config('app.journal_gateway',gateway_context,true);
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT rev FROM accounting.journal_workflow_revisions
    WHERE (tenant_id,company_id,workflow_id,revision)=(t,c,w.id,w.revision);
  maker_name := platform.resolve_user_memberships('supabase',rev.prepared_subject)->'user'->>'displayName';
  IF w.authorization_id IS NOT NULL THEN
    SELECT * INTO STRICT receipt FROM accounting.posting_authorizations
      WHERE (tenant_id,company_id,id)=(t,c,w.authorization_id);
    SELECT event.actor_subject INTO checker_subject
      FROM audit.journal_workflow_events event
      WHERE (event.tenant_id,event.company_id,event.workflow_id,event.revision,event.authorization_id,event.actor_id)
        =(t,c,w.id,w.revision,receipt.id,receipt.approved_by_id)
        AND event.action='approve';
    IF checker_subject IS NOT NULL THEN
      checker_name := platform.resolve_user_memberships('supabase',checker_subject)->'user'->>'displayName';
    END IF;
  END IF;

  IF w.status='submitted' AND actor<>rev.prepared_by_id
     AND accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.approve')
     AND accounting.workflow_actor_has(t,c,rev.prepared_by_id,rev.prepared_subject,'accounting.journal.create') THEN
    SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO company_day
      FROM platform.companies WHERE (tenant_id,id)=(t,c);
    selected_day := (rev.draft->>'accountingDate')::date;
    SELECT coalesce(jsonb_agg(jsonb_build_object('value', candidate.value, 'actorId', candidate.actor_id,
      'name', coalesce(candidate.actor_name,'Name unavailable')) ORDER BY candidate.position), '[]'::jsonb)
      INTO choices
      FROM (VALUES (1, 'preparer', rev.prepared_by_id, rev.prepared_subject, maker_name),
                   (2, 'approver', actor, subject, platform.resolve_user_memberships('supabase',subject)->'user'->>'displayName'))
        candidate(position,value,actor_id,actor_subject,actor_name)
      WHERE accounting.workflow_actor_has(t,c,candidate.actor_id,candidate.actor_subject,'accounting.journal.post')
        AND (w.kind<>'reverse' OR accounting.workflow_actor_has(t,c,candidate.actor_id,candidate.actor_subject,'accounting.journal.reverse'))
        AND (selected_day>=company_day OR accounting.workflow_actor_has(t,c,candidate.actor_id,candidate.actor_subject,'accounting.journal.backdate'));
  END IF;

  projection := jsonb_build_object(
    'preparer',jsonb_build_object('id',rev.prepared_by_id,'name',coalesce(maker_name,'Name unavailable')),
    'approver',CASE WHEN receipt.approved_by_id IS NOT NULL
      THEN jsonb_build_object('id',receipt.approved_by_id,'name',coalesce(checker_name,'Name unavailable')) END,
    'executor',CASE WHEN receipt.executor_id IS NOT NULL THEN jsonb_build_object('id',receipt.executor_id,
      'name',coalesce(CASE WHEN receipt.executor_id=rev.prepared_by_id THEN maker_name ELSE checker_name END,'Name unavailable')) END,
    'expiresAt',receipt.expires_at, 'eligibleExecutors',choices,
    'expired',coalesce(receipt.expires_at <= statement_timestamp(),false));
  PERFORM set_config('app.journal_gateway',gateway_context,true);
  RETURN projection;
END
$$;
REVOKE ALL ON FUNCTION accounting.journal_approval_context(text,uuid) FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION accounting.journal_approval_context(text,uuid) FROM %I',api_role);
    END IF;
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION accounting.journal_approval_context(text,uuid) TO erp_app_runtime;

COMMIT;
