-- Disposable fixtures only. Compare original and optimized live resolvers
-- under the same RLS, including an assigned branch, unassigned users and
-- a missing identity. Restore the original fixture by rolling everything back.
BEGIN;
SELECT current_setting('listen_addresses')='127.0.0.1' AND inet_server_addr() IS NULL
 AND current_database() IN ('erp_phase07_browser','seri_bd_development')
 AND EXISTS (SELECT FROM pg_roles WHERE rolname='sm_disposable_scale_marker')
 AND (SELECT count(*) FROM platform.users WHERE primary_email LIKE 'money-load-%@example.invalid')=5000
 AND NOT EXISTS (SELECT FROM accounting.journal_entries) AS disposable \gset
\if :disposable
SET LOCAL random_page_cost=1.1;
SET LOCAL statement_timeout='60s';
SELECT m.tenant_id AS ta, m.company_id AS ca, m.id AS cm, m.user_id AS ua
FROM platform.company_memberships m JOIN platform.users u ON u.id=m.user_id
WHERE u.primary_email='money-load-0@example.invalid' \gset
INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at)
VALUES(accounting.journal_uuid_v7(),:'ta',:'ca','TEST-LOOKUP','Synthetic test branch',now()) RETURNING id AS branch \gset
INSERT INTO platform.branch_memberships(id,tenant_id,company_id,branch_id,company_membership_id,user_id,updated_at)
VALUES(accounting.journal_uuid_v7(),:'ta',:'ca',:'branch',:'cm',:'ua',now());

-- @measure
SET LOCAL ROLE erp_migrator;
-- @function
SET LOCAL ROLE erp_app_runtime;
SELECT clock_timestamp() AS began \gset
WITH resolved AS MATERIALIZED (
 SELECT j,platform.resolve_user_memberships('supabase','019b4a00-1234-7000-a001-'||lpad(j::text,12,'0')) AS payload
 FROM generate_series(0,519) j
)
SELECT encode(sha256(convert_to(jsonb_agg(payload ORDER BY j)::text,'UTF8')),'hex') AS fingerprintN,
 round(extract(epoch FROM clock_timestamp()-:'began'::timestamptz)*1000) AS elapsedN,
 bool_and(CASE WHEN j=0 THEN jsonb_array_length(payload->'branchMemberships')=1
               WHEN j=519 THEN jsonb_array_length(payload->'roleAssignments')=0
               ELSE jsonb_array_length(payload->'branchMemberships')=0 END)
 AND count(payload)=520 AS validN
FROM resolved \gset
-- @measure
SELECT json_build_object(
 'same', (SELECT count(DISTINCT value)=1 FROM (VALUES (:'fingerprint0'),(:'fingerprint1'),(:'fingerprint2'),(:'fingerprint3'),(:'fingerprint4'),(:'fingerprint5')) AS hashes(value)),
 'valid', :'valid0'::boolean AND :'valid1'::boolean AND :'valid2'::boolean AND :'valid3'::boolean AND :'valid4'::boolean AND :'valid5'::boolean
   AND platform.resolve_user_memberships('supabase','missing@example.invalid') IS NULL,
 'baseline',json_build_array(:elapsed0,:elapsed3,:elapsed4),'cte',json_build_array(:elapsed1,:elapsed2,:elapsed5));
ROLLBACK;
\else
\quit
\endif
