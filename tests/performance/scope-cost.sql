-- Network-isolated fixture only. Count accesses by relation inside this session.
BEGIN READ ONLY;
SELECT current_setting('listen_addresses')='127.0.0.1' AND inet_server_addr() IS NULL
 AND current_database() IN ('erp_phase07_browser','seri_bd_development')
 AND EXISTS (SELECT FROM pg_roles WHERE rolname='sm_disposable_scale_marker')
 AND (SELECT count(*) FROM platform.users WHERE primary_email LIKE 'money-load-%@example.invalid')=5000 AS disposable \gset
\if :disposable
-- Verify both paths against the same warmed plans. Do not write a grant or
-- keep a previous operator's decision when scope, identity or action changes.
SELECT m.tenant_id AS ta, m.company_id AS ca, m.user_id AS ua
FROM platform.company_memberships m JOIN platform.users u ON u.id=m.user_id
WHERE u.primary_email='money-load-0@example.invalid' \gset
SELECT m.company_id AS cb FROM platform.company_memberships m
JOIN platform.users u ON u.id=m.user_id WHERE u.primary_email='money-load-12@example.invalid' \gset
SET LOCAL ROLE erp_migrator;
SELECT set_config('app.current_tenant_id', :'ta',true) AS t,
 set_config('app.current_company_id', :'ca',true) AS c,
 set_config('app.current_scope_level','company',true) AS scope,
 set_config('app.current_actor_id', :'ua',true) AS actor \gset
\set first_subject '019b4a00-1234-7000-a001-000000000000'
\set other_subject '019b4a00-1234-7000-a001-000000000001'
-- The posting gateway itself sets this flag before calling the predicate.
-- First assert the fixture cannot get a positive result outside that context.
SELECT accounting.workflow_actor_has(:'ta',:'ca',:'ua',:'first_subject','accounting.journal.post') IS FALSE AS outside_denied \gset
SET LOCAL app.journal_gateway='on';
SELECT bool_and(:'outside_denied'::boolean AND
 accounting.journal_company_scope(:'ta',:'ca')
 AND NOT accounting.journal_company_scope(:'ta',:'cb')
 AND accounting.workflow_actor_has(:'ta',:'ca',:'ua',:'first_subject','accounting.journal.post')
 AND NOT accounting.workflow_actor_has(:'ta',:'ca',:'ua',:'other_subject','accounting.journal.post')
 AND NOT accounting.workflow_actor_has(:'ta',:'ca',:'ua',:'first_subject','accounting.journal.approve')
 AND NOT accounting.workflow_actor_has(:'ta',:'cb',:'ua',:'first_subject','accounting.journal.post')
 AND accounting.journal_uuid_v7() <> accounting.journal_uuid_v7()) AS checks_ok
FROM generate_series(1,10) \gset
SELECT set_config('app.current_scope_level','branch',true) AS scope \gset
SELECT :'checks_ok'::boolean AND accounting.journal_company_scope(:'ta',:'ca') IS FALSE AS live_checks \gset
RESET ROLE;
RESET app.journal_gateway;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL statement_timeout='30s';
SET LOCAL random_page_cost=1.1;
SELECT clock_timestamp() AS t0 \gset
WITH run AS MATERIALIZED (
 SELECT j, platform.resolve_user_memberships('supabase','019b4a00-1234-7000-a001-'||lpad(j::text,12,'0')) AS profile
 FROM generate_series(0,499) j
)
SELECT count(*) FILTER (WHERE (profile->'user'->>'status')='active'
 AND jsonb_array_length(profile->'companyMemberships')=1
 AND jsonb_array_length(profile->'roleAssignments')=1) AS matched
FROM run \gset
SELECT json_build_object('liveChecks',:'live_checks'::boolean,'matched',:matched,'elapsedMs',round(extract(epoch from clock_timestamp()-:'t0'::timestamptz)*1000),
 'relations',(SELECT json_agg(t) FROM (SELECT relname,seq_scan,seq_tup_read,idx_scan,idx_tup_fetch FROM pg_stat_xact_user_tables WHERE seq_scan>0 OR idx_scan>0 ORDER BY seq_tup_read+coalesce(idx_tup_fetch,0) DESC LIMIT 18) t));
ROLLBACK;
\else
\quit 4
\endif
