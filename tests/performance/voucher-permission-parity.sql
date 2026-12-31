-- Compare the original per-code checks with the combined permission check.
-- Only the local money fixture's synthetic subjects are eligible.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_scope_level='company';
SELECT id AS fixture_actor FROM platform.users
 WHERE primary_email='money-load-0@example.invalid' AND current_setting('listen_addresses')=''
 AND inet_server_addr() IS NULL AND current_database() IN ('erp_phase07_browser','seri_bd_development') \gset
SET LOCAL app.current_actor_id=:'fixture_actor';
SET LOCAL ROLE erp_migrator;
-- Same transaction-local RLS context as submit_confirmed_voucher.
SET LOCAL app.journal_gateway='on';
SET LOCAL app.verified_aal='aal2';
DO $compare$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  subject text := '019b4a00-1234-7000-a001-000000000000';
  codes text[] := ARRAY['accounting.journal.create','accounting.journal.post','accounting.ledger.read'];
  code text;
BEGIN
  IF has_function_privilege('erp_app_runtime','accounting.workflow_actor_has_all(uuid,uuid,uuid,text,text[])','EXECUTE') THEN
    RAISE EXCEPTION 'Combined permission check failed (privilege)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,actor,subject,codes) IS NOT TRUE THEN
    RAISE EXCEPTION 'Combined permission check failed (positive)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,actor,subject,ARRAY[]::text[]) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (empty)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,actor,subject,ARRAY[NULL]::text[]) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (null)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,actor,subject,codes||ARRAY['ungranted']) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (missing)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,actor,subject||'-wrong',codes) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (wrong identity)';
  END IF;
  IF accounting.workflow_actor_has_all(t,c,gen_random_uuid(),subject,codes) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (wrong user)';
  END IF;
  IF accounting.workflow_actor_has_all(t,gen_random_uuid(),actor,subject,codes) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (wrong company)';
  END IF;
  IF accounting.workflow_actor_has_all(gen_random_uuid(),c,actor,subject,codes) IS NOT FALSE THEN
    RAISE EXCEPTION 'Combined permission check failed (wrong tenant)';
  END IF;
  FOREACH code IN ARRAY codes||ARRAY['travel.ticketing.read','travel.ticketing.draft','travel.ticketing.cost','ungranted'] LOOP
    IF accounting.workflow_actor_has_all(t,c,actor,subject,ARRAY[code])
       IS DISTINCT FROM accounting.workflow_actor_has(t,c,actor,subject,code)
      THEN RAISE EXCEPTION 'Permission projection changed'; END IF;
  END LOOP;
END $compare$;
ROLLBACK;
