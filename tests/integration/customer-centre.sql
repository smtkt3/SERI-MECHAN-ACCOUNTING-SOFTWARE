-- Run only on a disposable database with the shared rollback fixture.
\ir receipt-setup.psql
RESET ROLE;
DELETE FROM platform.branch_memberships WHERE user_id=:'actor' AND company_id=:'c' AND branch_id=:'branch';
CREATE FUNCTION pg_temp.assert_ok(b boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF b IS DISTINCT FROM true THEN RAISE EXCEPTION '%',msg; END IF; END $$;
CREATE FUNCTION pg_temp.denied(s text,d jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.customer_centre(s,d);
 RAISE EXCEPTION 'Expected rejection';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'CONTROL_DENIED' THEN RAISE; END IF;
END $$;
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.journal_gateway='off';
SELECT jsonb_build_object('customer',:'customer','action','list') AS args \gset
SELECT pg_temp.denied(:'sub',jsonb_build_object('customer',gen_random_uuid(),'action','list'));
SELECT pg_temp.denied(:'sub',:'args'::jsonb||'{"action":"follow"}'::jsonb);
SELECT pg_temp.denied('invalid-actor',:'args');
SELECT pg_temp.assert_ok(EXISTS(SELECT FROM jsonb_array_elements(travel.customer_centre(:'sub','{"action":"list","customer":"directory"}')->'contacts') r WHERE r->>'id'=:'customer'),'Walk-in missing');
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
SELECT :'booking'::jsonb #- '{collectionPlan}' AS doc \gset
SELECT travel.ticketing_write(:'sub','aal2','customer','create',null,:'doc')->>'id' AS sale \gset
SELECT travel.ticketing_write(:'sub','aal2','customer','create',null,:'doc')->>'id' AS replay \gset
SELECT pg_temp.assert_ok(:'sale'=:'replay' AND (travel.customer_centre(:'sub',:'args')->>'profit')::numeric=500,'Sale profit or replay');
SELECT business.control_access(:'sub','collections',jsonb_build_object('operationId',gen_random_uuid(),'action','follow','version',0,'note','Test reminder','source',:'sale','party',:'customer','staff',:'actor','due',:'today','promisedOn',:'today'::date+1,'promise','450','balance','2500','escalate',false));
SELECT pg_temp.assert_ok(EXISTS(SELECT FROM jsonb_array_elements(business.control_access(:'sub','collections','{"action":"list"}')->'rows') r
 WHERE r->>'party'=:'customer' AND (r->>'promisedOn')::date=:'today'::date+1 AND r->>'task' IS NOT NULL),'Reminder not scheduled');
SELECT pg_temp.assert_ok(EXISTS(SELECT FROM jsonb_array_elements(travel.customer_centre(:'sub',:'args')->'events') r
 WHERE r->>'reason'='Test reminder' AND r->>'doc'=:'sale'),'Missing follow-up');
\echo Walk-in profile, permissions, sale, replay, profit and collection reminder verified
-- Optional empty BD test company only. Pipe the payload after the marker
-- to customer-centre-sample.mjs with a private bd-fixture.json output path.
\if :{?customer_sample}
SELECT jsonb_build_object(
 'profile',travel.customer_centre(:'sub',:'args'),

 'party',(SELECT p FROM jsonb_array_elements(travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":"true"}')->'customers') p WHERE p->>'id'=:'customer'),
 'day',:'today',
 'tasks',business.control_access(:'sub','collections','{"action":"list"}')
) as packet \gset
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION erp_mail_box;
SELECT 'CUSTOMER_FIXTURE'||(:'packet'::jsonb||jsonb_build_object('sales',reporting.flown_statement(:'t',:'c',:'sub',:'today'::date,NULL)))::text;
\endif
ROLLBACK;
