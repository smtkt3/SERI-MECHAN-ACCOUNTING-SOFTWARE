-- Run with psql on disposable synthetic MY and BD restores only.
-- The extra branch, note and assignment are rolled back on success.
\set ON_ERROR_STOP on
BEGIN;
DO $$BEGIN
 IF current_database() NOT IN ('erp_phase07_browser','seri_bd_development')
 THEN RAISE EXCEPTION 'Local rehearsal database required'; END IF;
END$$;
SELECT c.id as company,c.tenant_id as tenant,m.user_id as actor,m.id as cm,e.subject as subject,c.code as co,
 b.id as hq FROM platform.companies c JOIN platform.company_memberships m ON c.id=m.company_id
JOIN platform.users u ON u.id=m.user_id JOIN platform.external_identities e ON e.user_id=m.user_id
JOIN platform.branches b ON b.company_id=c.id and b.code IN ('KUL-HQ','DAC')
WHERE u.display_name IN ('Demo administrator','Bangladesh Administrator') AND e.status='active' LIMIT 1 \gset
INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at)
VALUES(gen_random_uuid(),:'tenant',:'company','SCOPETEST','Branch isolation fixture',now()) RETURNING id AS other \gset
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_scope_level='company';
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.operating_branch=:'hq';
SET LOCAL ROLE erp_migrator;
SELECT set_config('app.journal_gateway','on',true);
INSERT INTO business.calendar_entries(id,tenant_id,company_id,kind,title,due_date,assignee_id,creator_id,state,remind,last_operation_id,last_fingerprint)
 VALUES (gen_random_uuid(),:'tenant',:'company','note','scope verification',CURRENT_DATE,:'actor',:'actor','open',false,gen_random_uuid(),repeat('c',64)) RETURNING id as note \gset
SET LOCAL ROLE erp_app_runtime;

SELECT 1/(count(*)=1 AND bool_and(in_branch))::integer FROM platform.section_record_keys('calendar',ARRAY[:'note'::uuid]);
SELECT count(*) AS lines FROM accounting.journal_lines \gset
SET LOCAL app.operating_branch=:'other';
SELECT 1/(count(*)=0)::integer FROM platform.section_record_keys('calendar',ARRAY[:'note'::uuid]);
SELECT 1/(count(*)=0)::integer FROM accounting.journal_lines;
SELECT 1/((travel.sale_receipt_register(:'subject','{}')->>'total')::int=0)::integer;
SET LOCAL app.operating_branch='';
SELECT 1/(count(*)=1)::integer FROM platform.section_record_keys('calendar',ARRAY[:'note'::uuid]);
SELECT 1/(count(*)>=:lines AND coalesce(sum(base_debit-base_credit),0)=0)::integer FROM accounting.journal_lines;
RESET ROLE;
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,company_membership_id,branch_id,user_id,status,version,updated_at)
 VALUES(gen_random_uuid(),:'tenant',:'company',:'cm',:'other',:'actor','active',1,now());
SET LOCAL ROLE erp_app_runtime;
SELECT 1/(platform.operating_branch()=:'other'::uuid)::integer;
SELECT 1/(count(*)=0)::integer FROM accounting.journal_lines;
SET LOCAL app.operating_branch=:'hq';
DO $$BEGIN
  PERFORM platform.operating_branch();
  RAISE EXCEPTION 'An assignment was bypassed';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END$$;
SET LOCAL app.operating_branch='';
RESET ROLE;
UPDATE platform.branch_memberships SET status='revoked',version=version+1 WHERE user_id=:'actor' AND company_id=:'company';
SET LOCAL ROLE erp_app_runtime;
SELECT 1/(cardinality(platform.staff_branch_ids())=0 AND platform.operating_branch() IS NOT NULL)::integer;
SELECT 1/(count(*)=0)::integer FROM accounting.journal_lines;
ROLLBACK;
\echo 'Branch isolation, consolidated ledger, cross-branch denial and revocation passed.'
