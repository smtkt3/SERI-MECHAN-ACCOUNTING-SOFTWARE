-- Included by supplier-payables.mjs inside a rollback-only, socket-only local restore.
\if :{?supplier_rehearsal}
\else
\quit 1
\endif
SET LOCAL jit=off;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='45s';
SELECT l.tenant_id AS t,l.company_id AS c,m.user_id AS actor,i.subject AS sub,
 v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch
 FROM config.local_ticket_source_policies l JOIN config.accounting_policy_versions v ON v.id=l.policy_id
 JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(l.tenant_id,l.company_id)
 JOIN platform.external_identities i ON i.user_id=m.user_id
 JOIN config.voucher_posting_rules vr ON vr.company_id=m.company_id AND vr.authority_ref='owner-managed-v1:'||m.user_id::text
 WHERE v.status='approved' AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.master.manage')
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.control_account.manage')
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.pay')
 AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.account.create')
 ORDER BY m.user_id LIMIT 1 \gset
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SELECT id AS bank FROM accounting.accounts WHERE company_id=:'c' AND code='1111' \gset

-- A genuinely unused, ordinary account simulates the choice from the chart of accounts.
SELECT gen_random_uuid() AS existing \gset
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
 VALUES(:'existing',:'t',:'c','219921','QA unused payable','liability','current_liability','credit',true,now());
SELECT count(*) AS accounts_before FROM accounting.accounts WHERE company_id=:'c' \gset

CREATE FUNCTION pg_temp.check_payable(ok boolean,step text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Supplier payable check failed at %',step; END IF;
END $$;
CREATE FUNCTION pg_temp.reject_control(subject text,prev uuid,target uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticketing_write(subject,'aal2','payable-invalid','party-create',null,jsonb_build_object(
   'operationId',gen_random_uuid(),'kind','supplier','code','QAAPINVALID','name','QA invalid choice','termsDays',0,
   'control',jsonb_build_object('accountId',target,'previous',prev,'reason','QA protected account')));
 RAISE EXCEPTION 'A reserved or incompatible account was accepted';
EXCEPTION WHEN check_violation THEN
 IF SQLERRM NOT IN ('PARTY_CONTROL_INVALID','PARTY_CONTROL_STALE') THEN RAISE; END IF;
END $$;

-- Take deltas so pre-existing transactions can never satisfy the expected movement.
CREATE TEMP VIEW payable_reports WITH (security_invoker=true) AS
WITH p AS (@report(profit-loss)), b AS (@report(balance-sheet)), cb AS (@report(cash-book)),
  rp AS (@report(receipts-and-payments)), f AS (@report(statements)), tb AS (@report(trial))
SELECT (SELECT coalesce(sum((x->>'closing')::numeric),0) FROM p,jsonb_array_elements(p.items) x) AS pl,
  (SELECT coalesce(jsonb_object_agg(x->>'accountId',x->>'closing'),'{}') FROM b,jsonb_array_elements(b.items) x) AS bs,
  (cb.totals->>'received')::numeric AS received, (cb.totals->>'paid')::numeric AS paid,
  (rp.totals->>'received')::numeric AS rp_in, (rp.totals->>'paid')::numeric AS rp_out,
  (f.current->>'cashClosing')::numeric AS flow, (f.current->>'cashDifference')::numeric AS flow_diff,
  (f.current->>'positionDifference')::numeric AS bs_diff,
  (tb.totals->>'periodDebit')::numeric AS dr,(tb.totals->>'periodCredit')::numeric AS cr
FROM cb,rp,f,tb;
GRANT SELECT ON pg_temp.payable_reports TO erp_app_runtime;
SET LOCAL ROLE erp_app_runtime;
SELECT to_jsonb(v) AS baseline,v.* FROM pg_temp.payable_reports v \gset old_
SELECT pg_temp.check_payable(:'old_dr'::numeric=:'old_cr'::numeric
  AND :'old_flow_diff'::numeric=0 AND :'old_bs_diff'::numeric=0,'opening trial balance and financial statements');


SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":true}') AS before \gset
SELECT :'before'::jsonb#>>'{partyControls,shared,supplier,id}' AS shared \gset
RESET ROLE;
SELECT to_jsonb(a) AS shared_original FROM accounting.accounts a WHERE id=:'shared' \gset
SELECT count(*) AS shared_lines FROM accounting.journal_lines WHERE account_id=:'shared' \gset
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_payable(EXISTS(SELECT FROM jsonb_array_elements(:'before'::jsonb#>'{partyControls,choices}') x
 WHERE x->>'id'=:'existing' AND x->>'kind'='supplier'),'unused account listed');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'kind','supplier','code','QAAPFOO',
 'name','QA automatic supplier','termsDays',0,'autoCreatePayable',true) AS create_supplier \gset
SELECT travel.ticketing_write(:'sub','aal2','auto-supplier','party-create',null,:'create_supplier')->>'id' AS supplier \gset
SELECT pg_temp.check_payable(travel.ticketing_write(:'sub','aal2','auto-supplier','party-create',null,:'create_supplier')->>'id'=:'supplier',
 'new supplier replay');
CREATE FUNCTION pg_temp.reject_auto(subject text,request jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM travel.ticketing_write(subject,'aal2','payable-invalid','party-create',null,request);
 RAISE EXCEPTION 'Incorrect payable request was accepted';
EXCEPTION WHEN check_violation OR unique_violation THEN
 IF SQLERRM NOT IN ('PARTY_CONTROL_INVALID','TICKET_OPERATION_MISMATCH') THEN RAISE; END IF;
END $$;
SELECT pg_temp.reject_auto(:'sub',:'create_supplier'::jsonb||'{"name":"Replay with different name"}');
SELECT pg_temp.reject_auto(:'sub',:'create_supplier'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),
 'code','QAAPINVALID','kind','agent'));
SELECT pg_temp.reject_auto(:'sub',:'create_supplier'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),
 'code','QAAPINVALID','control',jsonb_build_object('accountId',:'existing','previous',:'shared','reason','QA conflict')));
SELECT travel.ticketing_write(:'sub','aal2','existing-supplier','party-create',null,jsonb_build_object(
 'operationId',gen_random_uuid(),'kind','supplier','code','QAAPBAR','name','QA existing supplier','termsDays',0,
 'control',jsonb_build_object('accountId',:'existing','previous',:'shared','reason','Initial dedicated account')))->>'id' AS chosen \gset
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":true}') AS directory \gset
SELECT x#>>'{control,id}' AS payable FROM jsonb_array_elements(:'directory'::jsonb->'suppliers') x
 WHERE x->>'id'=:'supplier' AND x#>>'{control,dedicated}'='true' \gset
SELECT pg_temp.check_payable(:'payable' NOT IN (:'existing',:'shared') AND EXISTS(
 SELECT FROM jsonb_array_elements(:'directory'::jsonb->'suppliers') x
 WHERE x->>'id'=:'chosen' AND x#>>'{control,id}'=:'existing' AND x#>>'{control,dedicated}'='true'),
 'automatic and existing payable identities');
SELECT pg_temp.reject_control(:'sub',:'shared',:'payable');
SELECT pg_temp.reject_control(:'sub',:'shared',:'existing');
SELECT pg_temp.reject_control(:'sub',:'shared',:'bank');
RESET ROLE;
SELECT pg_temp.check_payable((SELECT count(*)=:'accounts_before'::int+1 FROM accounting.accounts WHERE company_id=:'c')
 AND (SELECT count(*)=2 FROM accounting.accounts WHERE company_id=:'c' AND id IN (:'existing',:'payable')
   AND classification='liability' AND reporting_subcategory='current_liability' AND normal_balance='credit'
   AND is_posting_account AND is_control_account AND status='active' AND btrim(code)<>'')
 AND (SELECT count(*)=1 FROM audit.financial_configuration_events WHERE company_id=:'c'
   AND entity_id=:'payable' AND entity_type='account' AND action='account.created' AND actor_user_id=:'actor')
 AND (SELECT code ~ '^2[0-9]{7}$' AND name='QA automatic supplier' FROM accounting.accounts WHERE id=:'payable')
 AND NOT EXISTS(SELECT FROM travel.ticket_parties WHERE company_id=:'c' AND code='QAAPINVALID')
 AND (SELECT count(*)=2 FROM finance.party_control_events WHERE party_id IN (:'supplier',:'chosen') AND dedicated AND action='activate'),
 'one new account, no accidental party, two dedicated assignments');
SET LOCAL ROLE erp_app_runtime;

-- The source carries only a supplier ID. It must inherit the control without a second mapping.
SELECT travel.ticket_master(:'sub','aal2','payable-link','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-AP','name','QA linked source','active',true,'details',jsonb_build_object('supplierId',:'supplier')))->>'id' AS source \gset
SELECT travel.ticket_master(:'sub','aal2','payable-link2','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-AP2','name','QA second source','active',true,'details',jsonb_build_object('supplierId',:'supplier')))->>'id' AS source2 \gset
SELECT travel.ticket_master(:'sub','aal2','payable-link3','create',jsonb_build_object('operationId',gen_random_uuid(),
 'kind','source','code','QA-AP3','name','QA selected source','active',true,'details',jsonb_build_object('supplierId',:'chosen')))->>'id' AS source3 \gset
SELECT travel.ticketing_read(:'sub','aal2','lookups',null,'{"supplierDirectory":true}') AS linked \gset
SELECT pg_temp.check_payable(:'linked'::jsonb->'sourcePosting'->>:'source'='ready'
 AND :'linked'::jsonb#>>'{partyControls,shared,supplier,id}'=:'shared'
 AND (SELECT count(*)=2 FROM jsonb_array_elements(:'linked'::jsonb->'supplierSources') s
    WHERE s->>'id' IN (:'source',:'source2') AND s->>'supplierId'=:'supplier' AND s#>>'{control,id}'=:'payable')
 AND EXISTS(SELECT FROM jsonb_array_elements(:'linked'::jsonb->'supplierSources') s
    WHERE s->>'id'=:'source3' AND s->>'supplierId'=:'chosen' AND s#>>'{control,id}'=:'existing')
 AND EXISTS(SELECT FROM jsonb_array_elements(:'linked'::jsonb->'supplierSources') s
   WHERE s->>'id'=:'source' AND s->>'supplierId'=:'supplier' AND s->>'approved'='true'),'Sources Info readiness');
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS pricing \gset
SELECT travel.ticketing_write(:'sub','aal2','payable-customer','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
 'kind','direct','code','QAAPCUSTOMER','name','QA buyer','termsDays',0,'phone','01700000000'))->>'id' AS buyer \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
 'draft',jsonb_build_object('kind','sale','customerId',:'buyer','branchId',:'branch','sourceId',:'source',
  'accountingDate',:'today','businessDate',:'today','travelDate',current_date+1,'currency',:'ccy','pnr','QAP001',
  'sector','KUL/DAC/KUL','purchaseSource','QA linked source','settlement','supplier_credit','issuedByStaff','QA operator',
  'bookingType','FIT','customerPhone',CASE WHEN :'bd'::boolean THEN '+8801700000000' ELSE '+601700000000' END,
  'lines',jsonb_build_array(jsonb_build_object('passenger','QA buyer','ticketNumber','9991000300001',
    'carrier','MH','issuer','999','category','adult','sell','1000','cost','800','supplierTax','0'))),
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
   jsonb_build_object('accountId',:'bank','method','bank','amount','1000.0000','currency',:'ccy','valueDate',:'today','reference','QA-AP-DEPOSIT')))) AS booking \gset
SELECT travel.ticketing_write(:'sub','aal2','payable-sale','create',null,:'booking') AS issued \gset
SELECT :'issued'::jsonb->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT id AS bill FROM finance.ticket_open_items WHERE company_id=:'c' AND document_id=:'sale'
 AND kind='payable' AND party_id=:'supplier' AND amount=800 AND control_account_id=:'payable' \gset

-- Verify each posting boundary with application-role reads. Include the settled history at zero.
CREATE FUNCTION pg_temp.check_supplier(subject text,supplier uuid,buyer uuid,bill uuid,sale uuid,acct uuid,bank uuid,
 opening jsonb,paid_so_far numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE remaining_due numeric:=800-paid_so_far; centre jsonb; available jsonb; r record; history jsonb;
BEGIN
 SELECT * INTO STRICT r FROM pg_temp.payable_reports;
 PERFORM pg_temp.check_payable(r.dr=r.cr AND r.dr-(opening->>'dr')::numeric=2800+paid_so_far
  AND r.flow_diff=0 AND r.bs_diff=0 AND r.pl-(opening->>'pl')::numeric=-200,'trial balance, P&L, financial statements');
 PERFORM pg_temp.check_payable(coalesce((r.bs->>acct::text)::numeric,0)=-remaining_due
  AND (r.bs->>bank::text)::numeric-coalesce((opening->'bs'->>bank::text)::numeric,0)=1000-paid_so_far,
  'dedicated liability and bank on balance sheet');
 PERFORM pg_temp.check_payable(r.received-(opening->>'received')::numeric=1000 AND r.paid-(opening->>'paid')::numeric=paid_so_far
  AND r.rp_in-(opening->>'rp_in')::numeric=1000 AND r.rp_out-(opening->>'rp_out')::numeric=paid_so_far
  AND r.flow-(opening->>'flow')::numeric=1000-paid_so_far,'cash book, receipts and payments, cash flow');
 history:=travel.sale_receipt_register(subject,jsonb_build_object('customerId',buyer));
 PERFORM pg_temp.check_payable(jsonb_array_length(history->'items')=1 AND history#>>'{items,0,id}'=sale::text
  AND history#>>'{items,0,status}'='posted' AND (history#>>'{items,0,cost}')::numeric=800
  AND (history#>>'{items,0,selling}')::numeric=1000 AND (history#>>'{items,0,collected}')::numeric=1000
  AND (history#>>'{items,0,outstanding}')::numeric=0,'receipt history, gross, collected and balance');
 PERFORM pg_temp.check_payable(EXISTS(SELECT FROM jsonb_array_elements(
    travel.ticketing_read(subject,'aal2','lookups',NULL,'{"supplierDirectory":true}')->'suppliers') x
    WHERE x->>'id'=supplier::text AND (x->>'outstanding')::numeric=remaining_due AND x#>>'{control,id}'=acct::text),
  'supplier payment outstanding and account');
 available:=travel.ticketing_read(subject,'aal2','supplier-items',supplier,jsonb_build_object('asOf',current_date));
 PERFORM pg_temp.check_payable(CASE WHEN remaining_due>0 THEN jsonb_array_length(available)=1
  AND available#>>'{0,id}'=bill::text AND (available#>>'{0,remaining}')::numeric=remaining_due
  ELSE available='[]'::jsonb END,'available for supplier payment');
 centre:=travel.supplier_centre(subject,jsonb_build_object('action','list','supplier',supplier));
 PERFORM pg_temp.check_payable((centre#>>'{totals,due}')::numeric=remaining_due
  AND EXISTS(SELECT FROM jsonb_array_elements(centre->'items') x WHERE x->>'id'=bill::text
    AND (x->>'cost')::numeric=800 AND (x->>'paid')::numeric=paid_so_far AND (x->>'remaining')::numeric=remaining_due),
   'supplier centre, cumulative payments and remaining balance');
END $$;

-- Read the report engine directly because the public statement endpoint requires a separate repeatable-read transaction.
CREATE FUNCTION pg_temp.check_ledger(supplier uuid,bill uuid,acct uuid,paid_so_far numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); s jsonb; recon jsonb;
BEGIN
 s:=travel.ticket_statement(t,c,supplier,current_date,current_date,current_date,NULL);
 PERFORM pg_temp.check_payable((s->>'opening')::numeric=0 AND (s->>'activityDebit')::numeric=paid_so_far
  AND (s->>'activityCredit')::numeric=800 AND (s#>>'{party,balance}')::numeric=800-paid_so_far,
  'supplier statement opening, movement and outstanding');
 PERFORM pg_temp.check_payable((SELECT sum(base_credit)=800 AND sum(base_debit)=paid_so_far
    AND bool_and(subledger_type='ticket_supplier' AND subledger_id=bill::text)
    FROM accounting.journal_lines WHERE account_id=acct)
  AND (SELECT coalesce(sum(amount),0)=paid_so_far FROM finance.ticket_supplier_allocations WHERE item_id=bill),
   'supplier liability and allocations');
 recon:=travel.ticket_dashboard(t,c,current_date,current_date,current_date,true)->'reconciliation';
 PERFORM pg_temp.check_payable((recon->>'arDifference')::numeric=0 AND (recon->>'apDifference')::numeric=0,
  'customer and supplier control reconciliation');
END $$;

SELECT pg_temp.check_ledger(:'supplier',:'bill',:'payable',0);
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_supplier(:'sub',:'supplier',:'buyer',:'bill',:'sale',:'payable',:'bank',:'old_baseline',0);
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postVoucher',true,
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',:'supplier','accountingDate',current_date,
 'businessDate',current_date,'currency',:'ccy','payments',jsonb_build_array(jsonb_build_object(
 'method','bank','accountId',:'bank','reference','QA-AP-FIRST','currency',:'ccy','valueDate',current_date,'amount','300.0000')),
 'allocations',jsonb_build_array(jsonb_build_object('itemId',:'bill','amount','300.0000')))) AS payment \gset
SELECT travel.ticketing_write(:'sub','aal2','supplier-first','create',null,:'payment') AS first_result \gset
SELECT pg_temp.check_payable(travel.ticketing_write(:'sub','aal2','supplier-first','create',null,:'payment')->>'id'=
 :'first_result'::jsonb->>'id','supplier payment replay');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.check_ledger(:'supplier',:'bill',:'payable',300);
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_supplier(:'sub',:'supplier',:'buyer',:'bill',:'sale',:'payable',:'bank',:'old_baseline',300);

SELECT jsonb_set(jsonb_set(jsonb_set(jsonb_set(:'payment'::jsonb,'{operationId}',to_jsonb(gen_random_uuid())),
 '{draft,payments,0,reference}','"QA-AP-FINAL"'),'{draft,payments,0,amount}','"500.0000"'),
 '{draft,allocations,0,amount}','"500.0000"') AS remainder \gset
SELECT travel.ticketing_write(:'sub','aal2','supplier-final','create',null,:'remainder') AS last_result \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.check_ledger(:'supplier',:'bill',:'payable',800);
SELECT pg_temp.check_payable((SELECT count(*)=:'initial'::int+4 FROM accounting.journal_entries)
 AND NOT EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit))
 AND (SELECT count(*)=:'shared_lines'::int FROM accounting.journal_lines WHERE account_id=:'shared')
 AND (SELECT to_jsonb(a)=:'shared_original'::jsonb FROM accounting.accounts a WHERE id=:'shared')
 AND NOT EXISTS(SELECT FROM accounting.journal_lines WHERE account_id=:'existing')
 AND travel.party_account(:'t',:'c',:'supplier','supplier')=:'payable'
 AND travel.party_account(:'t',:'c',:'chosen','supplier')=:'existing','balanced, no duplicate, no cross-posting');
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.check_supplier(:'sub',:'supplier',:'buyer',:'bill',:'sale',:'payable',:'bank',:'old_baseline',800);
ROLLBACK;
SELECT 'SUPPLIER_COMMAND '||jsonb_build_object('command',r->'command','receipt',r->'receipt')::text
 FROM (VALUES (:'issued'::jsonb),(:'first_result'::jsonb),(:'last_result'::jsonb)) results(r);
\echo SUPPLIER_ROLLED_BACK
