-- Socket-only restore. No changes survive the rehearsal.
BEGIN;
DO $$BEGIN
 IF current_setting('listen_addresses')<>'' OR current_database() NOT IN ('seri_bd_development','erp_phase07_browser')
 THEN RAISE EXCEPTION 'Requires the network-isolated restore'; END IF;
END $$;
SELECT l.tenant_id AS t,l.company_id AS c,l.policy_id AS policy,m.user_id AS actor,i.subject AS sub,
 v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch
 FROM config.local_ticket_source_policies l JOIN config.accounting_policy_versions v ON v.id=l.policy_id
 JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(l.tenant_id,l.company_id)
 JOIN platform.external_identities i ON i.user_id=m.user_id
 JOIN config.voucher_posting_rules vr ON vr.company_id=m.company_id AND vr.authority_ref='owner-managed-v1:'||m.user_id::text
 WHERE v.status='approved' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.master.manage') LIMIT 1 \gset
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SELECT p.id AS supplier FROM travel.ticket_parties p WHERE p.kind='supplier' AND p.company_id=:'c' AND p.active LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{}') AS info \gset
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":true}') AS directory \gset
SELECT 1/(CASE WHEN :'info'::jsonb->>'autoLinkSources'='true' AND
 (SELECT count(*) FROM jsonb_each_text(:'info'::jsonb->'sourcePosting') WHERE value='ready')=CASE WHEN current_database()='erp_phase07_browser' THEN 3 ELSE 2 END AND
 (SELECT bool_and((s->>'approved')::boolean AND (s->>'active')::boolean) FROM jsonb_array_elements(:'directory'::jsonb->'supplierSources') s)
 AND NOT has_table_privilege(current_user,'config.local_ticket_source_policies','INSERT,UPDATE,DELETE')
 THEN 1 ELSE 0 END) AS ready;
SELECT travel.ticket_master(:'sub','aal2','qa-link','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-AUTO','name','QA auto supplier','active',true,'details',jsonb_build_object('supplierId',:'supplier')))->>'id' AS linked \gset
SELECT travel.ticket_master(:'sub','aal2','qa-link','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-MISSING','name','QA no supplier','active',true,'details','{}'::jsonb))->>'id' AS missing \gset
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":true}') AS dir \gset
SELECT 1/(CASE WHEN :'dir'::jsonb->'sourcePosting'->>:'linked'='ready'
 AND :'dir'::jsonb->'sourcePosting'->>:'missing'='unlinked'
 AND EXISTS(SELECT FROM jsonb_array_elements(:'dir'::jsonb->'supplierSources') s WHERE s->>'id'=:'linked'
 AND s->>'supplierId'=:'supplier' AND s->>'approved'='true') THEN 1 ELSE 0 END) AS auto;
RESET ROLE;
SELECT set_config('test.sub',:'sub',true) IS NOT NULL;
DO $guard$
DECLARE s travel.ticket_master_entries%ROWTYPE; alt uuid;
BEGIN
 SELECT * INTO STRICT s FROM travel.ticket_master_entries WHERE code='QA-AUTO' AND company_id=platform.current_company_id();
 SELECT id INTO STRICT alt FROM travel.ticket_parties WHERE kind='supplier' AND active AND company_id=s.company_id AND id::text<>s.details->>'supplierId' LIMIT 1;
 BEGIN
  PERFORM travel.ticket_master(current_setting('test.sub'),'aal2','qa-lock','edit',
    jsonb_build_object('operationId',gen_random_uuid(),'kind','source','id',s.id,'code',s.code,'expectedVersion',s.version,'name',s.name,
      'details',jsonb_build_object('supplierId',alt)));
  RAISE EXCEPTION 'An existing posting link was overwritten';
 EXCEPTION WHEN SQLSTATE '22023' THEN IF SQLERRM<>'TICKET_SOURCE_SUPPLIER_LOCKED' THEN RAISE; END IF; END;
END $guard$;
-- The actual direct-sale guard must agree with Sources Info, including for
-- sources created in this transaction and for an inactive underlying supplier.
SELECT set_config('test.branch',:'branch',true) IS NOT NULL;
CREATE FUNCTION pg_temp.check_rule(code_to_test text,expected text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 s travel.ticket_master_entries%ROWTYPE; rule jsonb; today date;
BEGIN
 SELECT * INTO STRICT s FROM travel.ticket_master_entries WHERE company_id=c AND code=code_to_test AND kind='source';
 SELECT (transaction_timestamp() AT TIME ZONE timezone)::date INTO STRICT today FROM platform.companies WHERE id=c;
 IF travel.ticket_source_readiness(t,c)->'sourcePosting'->>s.id::text IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'Unexpected status for %',code_to_test;
 END IF;
 BEGIN
  rule:=accounting.confirmed_sale_policy(t,c,platform.current_actor_id(),current_setting('test.sub'),jsonb_build_object(
    'accountingDate',today,'branchId',current_setting('test.branch'),'sourceId',s.id,'pnr','QA0001',
    'lines',jsonb_build_array(jsonb_build_object('issuer','999','ticketNumber','9990000000001'))));
  IF expected<>'ready' OR rule->>'supplierId' IS DISTINCT FROM s.details->>'supplierId' THEN
    RAISE EXCEPTION 'Posting resolved an unexpected supplier';
  END IF;
 EXCEPTION WHEN SQLSTATE '23514' THEN
  IF expected='ready' OR SQLERRM<>'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' THEN RAISE; END IF;
 END;
END $$;
SELECT pg_temp.check_rule('QA-AUTO','ready'),pg_temp.check_rule('QA-MISSING','unlinked');
SAVEPOINT inactive;
UPDATE travel.ticket_parties SET active=false WHERE id=:'supplier';
SELECT pg_temp.check_rule('QA-AUTO','inactive');
ROLLBACK TO inactive;
SAVEPOINT disabled;
DELETE FROM config.local_ticket_source_policies WHERE policy_id=:'policy';
SELECT pg_temp.check_rule('QA-AUTO','pending');
ROLLBACK TO disabled;
SET LOCAL app.current_company_id='';
SELECT 1/(CASE WHEN travel.ticket_source_readiness(:'t',:'c')='{}'::jsonb AND travel.supplier_rules(:'t',:'c') IS NULL THEN 1 ELSE 0 END);
ROLLBACK;
\echo Source directory, posting policy, automatic binding, missing link and company isolation passed.
