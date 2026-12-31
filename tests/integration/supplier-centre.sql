-- Use only on a socket-only throwaway restore. All supplier and calendar writes roll back.
\ir receipt-setup.psql
RESET ROLE;
DELETE FROM platform.branch_memberships WHERE user_id=:'actor' AND company_id=:'c' AND branch_id=:'branch';
SELECT id as party FROM travel.ticket_parties WHERE company_id=:'c' and kind='supplier' ORDER BY id LIMIT 1 \gset
SELECT jsonb_agg(id) AS parties FROM travel.ticket_parties WHERE company_id=:'c' and kind='supplier' \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.journal_gateway='off';
SELECT (travel.supplier_centre(:'sub',jsonb_build_object('action','list','supplier','directory'))->>'supplier') IS NOT NULL;
SELECT (travel.supplier_centre(:'sub',jsonb_build_object('action','list','supplier',id))->>'supplier') IS NOT NULL FROM jsonb_array_elements_text(:'parties'::jsonb) id;
SELECT jsonb_build_object('action','supplier-note','supplier',:'party','source',:'party','version',0,'kind','Dispute','note','Test follow-up','due',:'today'::date+1,'staff',:'actor','task',null,'operationId',gen_random_uuid()) as note \gset
SELECT travel.supplier_centre(:'sub',:'note');
SELECT travel.supplier_centre(:'sub',:'note');
SELECT travel.supplier_centre(:'sub',jsonb_build_object('action','list','supplier',:'party')) as with_task \gset
SELECT (:'with_task'::jsonb->>'version')::int=1 AND (SELECT count(*) FROM jsonb_array_elements(:'with_task'::jsonb->'events') e WHERE e->>'kind'='Dispute' AND e->>'detail'='Test follow-up')=1 AS once \gset
\if :once
\else
DO $test$BEGIN RAISE EXCEPTION 'Duplicate supplier task'; END$test$;
\endif
SELECT elem->>'task' AS job FROM jsonb_array_elements(:'with_task'::jsonb->'events') elem WHERE elem->>'kind'='Dispute' AND elem->>'state'='open' \gset
SELECT travel.supplier_centre(:'sub',:'note'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'task',:'job','version',1,'kind','Resolved','due',null));
SELECT travel.supplier_centre(:'sub',jsonb_build_object('action','list','supplier',:'party')) as done \gset
SELECT (:'done'::jsonb->>'version')::int=2 AND EXISTS(SELECT FROM jsonb_array_elements(:'done'::jsonb->'events') e WHERE e->>'kind'='Dispute' AND e->>'task'=:'job' AND e->>'state'='done') AS resolved \gset
\if :resolved
\echo Dispute, duplicate retry and calendar resolution verified
\else
DO $test$BEGIN RAISE EXCEPTION 'Unresolved supplier task'; END$test$;
\endif
ROLLBACK;
