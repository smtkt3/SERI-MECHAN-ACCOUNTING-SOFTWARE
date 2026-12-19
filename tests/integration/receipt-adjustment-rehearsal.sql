-- Use psql on disposable copies of the two enrolled ADR-053 test companies only.
-- MY fixture: one 2300 cash sale. BD fixture: empty ticket ledger, configured operator.
-- Exercises existing receipt, first automatic voucher, reclassification, split, replay,
-- updated prices, audit history, ledger and the report read models. No commit.
\set ON_ERROR_STOP on
BEGIN;
SELECT current_database()='seri_bd_development' AS bd, current_database() IN ('erp_phase07_browser','seri_bd_development') AS eligible \gset
\if :eligible
\else
  ROLLBACK;
  \quit
\endif
\if :bd
SELECT m.tenant_id as t,m.company_id as c,m.user_id as actor,i.subject as sub,
  v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch,s.id AS source FROM platform.company_memberships m
  join platform.external_identities i on m.user_id=i.user_id
  join config.accounting_policy_versions v on v.company_id=m.company_id and v.status='approved'
  join travel.ticket_master_entries s on s.company_id=m.company_id and s.kind='source' and v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
  WHERE accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.draft') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';

select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','EDITTEST','name','BD Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset
select travel.ticketing_write(:'sub','aal2','create-check','create',null,jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',current_date,'businessDate',current_date,'travelDate',current_date+1,'currency','BDT','pnr','BDTEST',
    'sector','DAC-KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','BD Example',
    'lines','[{"passenger":"BD Example","ticketNumber":"1234567891000","carrier":"BG","issuer":"997","category":"adult","sell":"2600","cost":"2450","supplierTax":"0"}]'::jsonb))) ->>'id' as sale \gset

\else
SELECT id as sale,tenant_id as t,company_id as c,prepared_by as actor,prepared_subject as sub,customer_id as customer FROM travel.ticket_documents WHERE kind='sale' limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';

\endif
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as d \gset
select 'edit flags',:'d'::jsonb#>>'{receiptEdit,canAdjustAmounts}',:'d'::jsonb#>>'{receiptEdit,canAdjustCollection}';
select jsonb_build_object('operationId',gen_random_uuid(),'correctReceipt',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(jsonb_build_object('accountId',:'bank','method','bank','amount','2300.0000','currency',:'d'::jsonb#>>'{document,currency}','valueDate',:'d'::jsonb#>>'{document,accountingDate}','reference','Test only'))), 'customerName','New buyer','reason','Correct revised pricing',
 'draft',:'d'::jsonb->'draft') as input \gset
select travel.ticketing_write(:'sub','aal2','adr053','correct-receipt',:'sale',:'input') as posted \gset
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as changed \gset
select :'changed'::jsonb#>>'{document,amount}',:'changed'::jsonb#>>'{document,supplierAmount}',:'changed'::jsonb#>>'{document,outstanding}',:'changed'::jsonb#>>'{receiptEdit,collected}',:'posted'::jsonb#>>'{receipt,journalId}' is not null;

select travel.ticketing_write(:'sub','aal2','adr053','correct-receipt',:'sale',:'input')=(:'posted'::jsonb - 'receipt' - 'command') as replay \gset
\if :replay
\else
  DO $ BEGIN RAISE EXCEPTION 'Replay did not return original journal'; END $;
\endif
RESET ROLE;
select code,sum(l.base_debit-l.base_credit) from accounting.journal_lines l join accounting.accounts a on a.id=l.account_id group by code order by code;
select i.kind,i.amount,travel.ticket_remaining(:'t',:'c',i.id,i.amount,'infinity'::date) from finance.current_ticket_open_items i where document_id=:'sale';
select v.amount,r.draft#>>'{payments,0,method}',r.draft#>>'{allocations,0,amount}' from travel.current_tickets() v join travel.current_ticket_revisions r on r.document_id=v.id and r.revision=v.revision where v.plan_sale_id=:'sale';
SET LOCAL ROLE erp_app_runtime;
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as d \gset
select 'edit flags',:'d'::jsonb#>>'{receiptEdit,canAdjustAmounts}',:'d'::jsonb#>>'{receiptEdit,canAdjustCollection}';
select jsonb_build_object('operationId',gen_random_uuid(),'correctReceipt',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
 'collectionPlan',jsonb_build_object('payments',jsonb_build_array(jsonb_build_object('accountId',:'bank','method','bank','amount','1300.0000','currency',:'d'::jsonb#>>'{document,currency}','valueDate',:'d'::jsonb#>>'{document,accountingDate}','reference','Test only'),jsonb_build_object('accountId',:'cash','method','cash','amount','800.0000','currency',:'d'::jsonb#>>'{document,currency}','valueDate',:'d'::jsonb#>>'{document,accountingDate}'))), 'customerName','Corrected buyer','reason','Correct revised pricing',
 'draft',jsonb_set(jsonb_set(:'d'::jsonb->'draft','{lines,0,sell}','"2700.0000"'),'{lines,0,cost}','"2200.0000"')) as input \gset
select travel.ticketing_write(:'sub','aal2','adr053','correct-receipt',:'sale',:'input') as posted \gset
select travel.ticketing_read(:'sub','aal2','document',:'sale','{}') as changed \gset
select :'changed'::jsonb#>>'{document,amount}',:'changed'::jsonb#>>'{document,supplierAmount}',:'changed'::jsonb#>>'{document,outstanding}',:'changed'::jsonb#>>'{receiptEdit,collected}',:'posted'::jsonb#>>'{receipt,journalId}' is not null;

select travel.ticketing_write(:'sub','aal2','adr053','correct-receipt',:'sale',:'input')=(:'posted'::jsonb - 'receipt' - 'command') as replay \gset
\if :replay
\else
  DO $ BEGIN RAISE EXCEPTION 'Replay did not return original journal'; END $;
\endif
RESET ROLE;
select code,sum(l.base_debit-l.base_credit) from accounting.journal_lines l join accounting.accounts a on a.id=l.account_id group by code order by code;
select i.kind,i.amount,travel.ticket_remaining(:'t',:'c',i.id,i.amount,'infinity'::date) from finance.current_ticket_open_items i where document_id=:'sale';
select v.amount,r.draft#>>'{payments,0,method}',r.draft#>>'{allocations,0,amount}' from travel.current_tickets() v join travel.current_ticket_revisions r on r.document_id=v.id and r.revision=v.revision where v.plan_sale_id=:'sale';
SET LOCAL ROLE erp_app_runtime;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

select travel.ticket_dashboard(:'t',:'c',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,true) as dash,
 travel.ticket_statement(:'t',:'c',:'customer',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null) as ar,
 travel.ticket_statement(:'t',:'c',(select party_id from finance.current_ticket_open_items where document_id=:'sale' and kind='payable'),(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null) as ap,
 travel.sale_receipt_register(:'sub','{}')#>'{items,0}' as reg,
 travel.ticket_compare(:'sub','rows',(:'changed'::jsonb#>>'{document,accountingDate}')::date,(:'changed'::jsonb#>>'{document,accountingDate}')::date,null)#>>'{rows,0,cost}' as cmp \gset
select (:'ar'::jsonb->>'activityDebit'),(:'ar'::jsonb->>'activityCredit'),(:'ap'::jsonb->>'activityCredit'),(:'reg'::jsonb->>'cost'),(:'reg'::jsonb->>'collected'),(:'reg'::jsonb->>'outstanding'),(:'reg'::jsonb->>'customer'),:'cmp',:'dash'::jsonb->'reconciliation';
SELECT (:'ar'::jsonb->>'activityDebit')::numeric=2700 AND (:'ar'::jsonb->>'activityCredit')::numeric=2100
 AND (:'ap'::jsonb->>'activityCredit')::numeric=2200
 AND (:'reg'::jsonb->>'cost')::numeric=2200 AND (:'reg'::jsonb->>'collected')::numeric=2100
 AND (:'reg'::jsonb->>'outstanding')::numeric=600 AND :'reg'::jsonb->>'customer'='Corrected buyer'
 AND :'cmp'::numeric=2200 AND (:'dash'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (:'dash'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'dash'::jsonb->>'cashBankBalance')::numeric=2100 AND (:'dash'::jsonb->>'customerReceivables')::numeric=600
 AND (:'dash'::jsonb->>'outstandingPayables')::numeric=2200
 AND jsonb_array_length(:'changed'::jsonb#>'{receiptEdit,changes}')=2
 AND (SELECT count(*) FROM travel.receipt_edits WHERE document_id=:'sale')=2
 AND (SELECT count(*) FROM audit.ticketing_events WHERE document_id=:'sale' AND action='correct-receipt')=2
 AND (SELECT count(*) FROM accounting.journal_entries)=CASE WHEN current_database()='seri_bd_development' THEN 3 ELSE 4 END
 AND (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.code='1011')=800
 AND (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.code='1111')=1300
 AS reconciled \gset
\if :reconciled
  \echo 'Receipt, automatic voucher, movements, statements and dashboard reconcile.'
\else
  DO $$ BEGIN RAISE EXCEPTION 'Receipt adjustment failed reconciliation'; END $$;
\endif
ROLLBACK;
