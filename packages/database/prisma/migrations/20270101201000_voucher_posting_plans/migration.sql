-- Limit work inside the existing exclusive company gate. No authority is
-- carried across statements, stages, actors, companies or transactions.
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- As in workflow_actor_has, resolve the verified identity under forced RLS.
-- For a single conjunctive permission check one live snapshot suffices. The
-- permissions may come from different eligible roles. Fail closed on empty sets.
CREATE FUNCTION accounting.workflow_actor_has_all(t uuid, c uuid, actor uuid, subject text, required_codes text[])
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $check$
BEGIN
  RETURN (
  WITH resolved AS MATERIALIZED (SELECT platform.resolve_user_memberships('supabase',subject) AS claims)
  SELECT coalesce(bool_and(coalesce((claims->'user'->>'id')::uuid=actor AND claims->'user'->>'status'='active'
    AND claims->'user'->>'identityStatus'='active'
    AND EXISTS (SELECT 1 FROM platform.companies WHERE tenant_id=t AND id=c AND status='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'tenantMemberships') memberships(m)
      WHERE (m->>'tenantId')::uuid=t AND m->>'membershipStatus'='active' AND m->>'tenantStatus'='active')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'roleAssignments') assignments(a)
      WHERE (a->>'tenantId')::uuid=t AND a->>'status'='active' AND a->'permissions' ? permission
        AND (a->>'scopeLevel'='tenant' OR (a->>'scopeLevel'='company' AND (a->>'companyId')::uuid=c
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(claims->'companyMemberships') memberships(m)
            WHERE (m->>'tenantId')::uuid=t AND (m->>'companyId')::uuid=c
              AND m->>'membershipStatus'='active' AND m->>'companyStatus'='active')))),false)),false)
  FROM resolved CROSS JOIN unnest(required_codes) required(permission)
  );
END;
$check$;
REVOKE ALL ON FUNCTION accounting.workflow_actor_has_all(uuid,uuid,uuid,text,text[])
  FROM PUBLIC, erp_app_runtime;

-- Patch only the verified permission expressions. Preserve posted records,
-- ACLs, gate order, live revalidation and the original lock timeout.
DO $upgrade$
DECLARE
  f regprocedure;
  src text;
  old_sql text;
  new_sql text;
BEGIN
  FOR f, old_sql, new_sql IN
    SELECT * FROM (VALUES
      ('accounting.manage_journal_workflow(text,text,text,text,uuid,jsonb)'::regprocedure,
$old$  can_prepare := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create');
  can_approve := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.approve');$old$,
$new$  -- These flags are read only for review, withdrawal or cancellation.
  IF action_name IN ('review','withdraw','cancel') THEN
    can_prepare := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create');
    can_approve := accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.approve');
  END IF;$new$),
      ('accounting._review_active_voucher_rule(text,date,uuid)'::regprocedure,
$old$    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.post')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')$old$,
$new$    OR NOT accounting.workflow_actor_has_all(t,c,actor,subject,
      ARRAY['accounting.journal.create','accounting.journal.post','accounting.ledger.read'])$new$),
      ('accounting.submit_confirmed_voucher(text,text,text,jsonb)'::regprocedure,
$old$  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.create')
    OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read')
    OR (invoice IS NOT NULL AND (NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft')
      OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
      OR NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read')))$old$,
$new$  IF NOT accounting.workflow_actor_has_all(t,c,actor,subject,
    ARRAY['accounting.journal.create','accounting.ledger.read'] ||
    CASE WHEN invoice IS NOT NULL THEN ARRAY['travel.ticketing.draft','travel.ticketing.cost','travel.ticketing.read']
      ELSE ARRAY[]::text[] END)$new$)
    ) AS changes(signature, prior, updated)
  LOOP
    src := replace(pg_get_functiondef(f),chr(13),'');
    IF array_length(string_to_array(src,old_sql),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected voucher function definition for %', f;
    END IF;
    EXECUTE replace(src,old_sql,new_sql);
  END LOOP;
END $upgrade$;

-- Reuse parameterised plans on the current connection, never permission data.
ALTER FUNCTION accounting.submit_confirmed_voucher(text,text,text,jsonb)
  SET plan_cache_mode TO force_generic_plan;
COMMIT;
