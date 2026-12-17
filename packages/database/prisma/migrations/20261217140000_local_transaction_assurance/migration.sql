BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

-- ADR-052. The extra password-only paths are restricted to the two synthetic
-- databases and their explicit test tenants. Preserve the actual session AAL.
CREATE FUNCTION platform.local_transaction_assured(assurance text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF assurance = 'aal2' THEN RETURN true; END IF;
  IF assurance IS DISTINCT FROM 'aal1'
    OR platform.current_scope_level() IS DISTINCT FROM 'company'
    OR platform.current_company_id() IS NULL
    OR ((current_database(),platform.current_tenant_id()) IN (
      ('erp_phase07_browser','01937000-0000-7000-8000-000000000001'::uuid),
      ('seri_bd_development','019b4a00-0faa-7000-8000-000000004868'::uuid)
    )) IS NOT TRUE
  THEN RETURN false; END IF;
  -- Shared lock through commit. Restoring On cannot race a password-only write.
  RETURN platform.workspace_assurance_satisfied(assurance);
END $$;
REVOKE ALL ON FUNCTION platform.local_transaction_assured(text) FROM PUBLIC,erp_app_runtime;

-- Preserve explicit approval evidence even when verification is restored later.
-- The private gateway must validate the actual policy before inserting a row.
ALTER TABLE config.ticket_collection_approvals
  DROP CONSTRAINT ticket_collection_approvals_approved_assurance_check,
  ADD CONSTRAINT ticket_collection_approvals_approved_assurance_check CHECK (
    approved_assurance = 'aal2' OR (approved_assurance = 'aal1' AND tenant_id IN (
      '01937000-0000-7000-8000-000000000001'::uuid,
      '019b4a00-0faa-7000-8000-000000004868'::uuid
    ))
  );

-- Only substitute the assurance predicates. Keep the original grants, ownership,
-- search paths, separation-of-duties rules, scope and posting checks.
DO $migration$
DECLARE
  target regprocedure;
  definition text;
  predicate constant text := $pattern$(\maal\M|current_setting\('app\.verified_aal',true\)) IS DISTINCT FROM 'aal2'$pattern$;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'business.payroll_access(text,text,text,text,uuid,jsonb)'::regprocedure,
    'business.payroll_assert_actor(uuid,uuid,uuid,text,jsonb)'::regprocedure,
    'finance.approval_settings(text,text,jsonb)'::regprocedure,
    'finance.decide_payment_approval(text,text,text,uuid,jsonb)'::regprocedure,
    'finance.service_write(text,text,text,text,jsonb)'::regprocedure,
    'config.approve_ticket_collection(text,text,jsonb)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(target);
    IF regexp_count(definition,predicate) <>
       (CASE WHEN target='business.payroll_access(text,text,text,text,uuid,jsonb)'::regprocedure THEN 2 ELSE 1 END)
    THEN RAISE EXCEPTION 'Unexpected local assurance predicate inventory for %',target;
    END IF;
    EXECUTE regexp_replace(definition,predicate,$to$NOT platform.local_transaction_assured(\1)$to$,'g');
  END LOOP;
END $migration$;
COMMIT;
