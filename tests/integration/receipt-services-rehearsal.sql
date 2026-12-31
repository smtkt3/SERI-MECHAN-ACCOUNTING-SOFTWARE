-- psql, disposable copies of the two enrolled local workspaces only.
\set ON_ERROR_STOP on
BEGIN;
SELECT current_database()='seri_bd_development' AS bd \gset
\if :bd
SET LOCAL TIME ZONE 'Asia/Dhaka';
\set ccy BDT
\else
SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur';
\set ccy MYR
\endif
SELECT current_date AS today, count(*) AS initial FROM accounting.journal_entries \gset
SELECT m.tenant_id as t,m.company_id as c,m.user_id as actor,i.subject as sub,
  v.policy_payload#>>'{ticketDirectSaleV1,branchIds,0}' AS branch,s.id AS source FROM platform.company_memberships m
  join platform.external_identities i on m.user_id=i.user_id
  join config.voucher_posting_rules vr on vr.company_id=m.company_id and vr.authority_ref='owner-managed-v1:'||m.user_id::text
  join config.accounting_policy_versions v on v.company_id=m.company_id and v.status='approved'
  join travel.ticket_master_entries s on s.company_id=m.company_id and s.kind='source' and v.policy_payload#>'{ticketDirectSaleV1,sources}' ? s.id::text
  WHERE EXISTS(SELECT 1 FROM config.local_receipt_corrections k WHERE k.tenant_id=m.tenant_id AND k.company_id=m.company_id) AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'travel.ticketing.post') AND accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.post') limit 1 \gset
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE method='bank' LIMIT 1 \gset
SELECT account_id as cash FROM config.ticketing_cash_accounts WHERE method='cash' LIMIT 1 \gset
SET LOCAL ROLE erp_app_runtime;
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
-- Both the base service sale and the distribution case use manual amounts.
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS distribution_pricing \gset
SELECT travel.ticket_issuance_summary(:'sub',current_date,null)->>'total' AS issued_before \gset

select travel.ticketing_write(:'sub','aal2','create-check','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','SVCFIXTURE','name','Service Example','termsDays',0,'phone','01700000000'))->>'id' as customer \gset
select travel.ticketing_write(:'sub','aal2','create-check','create',null,jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
      jsonb_build_object('accountId',:'bank','method','bank','amount','600.0000','currency',:'ccy','valueDate',:'today','reference','Test only'),
      jsonb_build_object('accountId',:'cash','method','cash','amount','400.0000','currency',:'ccy','valueDate',:'today'))),
  'draft', jsonb_build_object('kind','sale','customerId',:'customer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',(:'today'::date+1),'currency',:'ccy','pnr','BDTEST',
    'sector','DAC-KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Service Example',
    'lines','[{"passenger":"Service Example","ticketNumber":"1234567891000","carrier":"BG","issuer":"997","category":"adult","sell":"1000","cost":"800","supplierTax":"0"}]'::jsonb))) ->>'id' as sale \gset


SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT :'d'::jsonb#>>'{receiptEdit,canPostChange}' AS allowed,:'d'::jsonb#>>'{document,documentNumber}' AS num \gset
\if :allowed
\else
 DO $$ BEGIN RAISE EXCEPTION 'No service access'; END $$;
\endif
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','ancillary','service','Baggage','reference','SERVICE-QA-1','changeDate',:'today',
     'originalTicket','1234567891000','sell','80.25','cost','50','agencyFee','9.75')) AS extra \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'extra') as posted \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'extra')=(:'posted'::jsonb-'command'-'receipt') AS replay \gset
\if :replay
\else
 DO $$ BEGIN RAISE EXCEPTION 'Replay failed'; END $$;
\endif
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','reissue','linkedTicket','1234567891001','pnr','SVC01','travelDate',:'today'::date+2,
     'changeDate',:'today','originalTicket','1234567891000','fareDifference','100','taxDifference','20','airlinePenalty','15',
     'penaltyBearer','customer','agencyFee','5')) AS exchange \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'exchange') AS posted \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','reissue','linkedTicket','1234567891002','pnr','SVC02','travelDate',:'today'::date+3,
     'changeDate',:'today','originalTicket','1234567891001','fareDifference','20','taxDifference','0','airlinePenalty','15',
     'penaltyBearer','agency','agencyFee','10')) AS exchange2 \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'sale',:'exchange2') AS posted \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS dash,
 travel.ticket_statement(:'t',:'c',:'customer',current_date,current_date,current_date,null) AS ar,
 travel.ticket_statement(:'t',:'c',(select party_id from finance.current_ticket_open_items where document_id=:'sale' and kind='payable'),current_date,current_date,current_date,null) AS ap,
 travel.dashboard_sales_insights(:'t',:'c',current_date) AS charts \gset
SELECT 'Total, cost, due, collected, AR, reconciliation',:'d'::jsonb#>>'{document,amount}',:'d'::jsonb#>>'{document,supplierAmount}',:'d'::jsonb#>>'{saleItem,remaining}',:'d'::jsonb#>>'{receiptEdit,collected}',:'ar'::jsonb->>'activityDebit',:'dash'::jsonb->'reconciliation';
SELECT (:'d'::jsonb#>>'{document,documentNumber}')=:'num' AND (:'d'::jsonb#>>'{document,amount}')::numeric=1260
 AND (:'d'::jsonb#>>'{document,supplierAmount}')::numeric=1020 AND (:'d'::jsonb#>>'{saleItem,remaining}')::numeric=260
 AND (:'d'::jsonb#>>'{receiptEdit,collected}')::numeric=1000 AND jsonb_array_length(:'d'::jsonb#>'{receiptEdit,payments}')=2
 AND (:'d'::jsonb#>>'{draft,lines,0,ticketNumber}')='1234567891002' AND (:'d'::jsonb#>>'{document,ticketCount}')::int=1
 AND (:'ar'::jsonb->>'activityDebit')::numeric=1260 AND (:'ar'::jsonb->>'activityCredit')::numeric=1000
 AND (:'dash'::jsonb#>>'{reconciliation,arDifference}')::numeric=0 AND (:'dash'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+5
 AND (SELECT count(*) FROM travel.receipt_edits WHERE document_id=:'sale' AND journal_id IS NOT NULL)=3
 AND NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)) AS matched \gset
\if :matched
\echo Receipt services reconcile
\else
 DO $$ BEGIN RAISE EXCEPTION 'Service reconciliation failed'; END $$;
\endif
-- Simulate double submit with a new operation key, stale versions, retired tickets,
-- duplicate evidence, invalid amounts and invalid days without rolling back good work.
SELECT set_config('qa.svc_subject',:'sub',true) IS NOT NULL, set_config('qa.svc_sale',:'sale',true) IS NOT NULL,
  set_config('qa.svc_repeat',:'extra',true) IS NOT NULL,set_config('qa.svc_exchange',:'exchange2',true) IS NOT NULL,
  set_config('qa.svc_current',:'d'::jsonb#>>'{document,version}',true) IS NOT NULL;
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE req jsonb; attempt record; base jsonb; exchange jsonb;
BEGIN
  base:=jsonb_set(current_setting('qa.svc_repeat')::jsonb,'{change,originalTicket}','"1234567891002"')||
    jsonb_build_object('expectedVersion',current_setting('qa.svc_current')::int);
  exchange:=jsonb_set(current_setting('qa.svc_exchange')::jsonb,'{change,originalTicket}','"1234567891002"')||
    jsonb_build_object('expectedVersion',current_setting('qa.svc_current')::int);
  FOR attempt IN SELECT * FROM (VALUES
    (base,'TICKET_SERVICE_DUPLICATE'),
    (jsonb_set(base,'{expectedVersion}','1'),'RECEIPT_EDIT_CONFLICT'),
    (jsonb_set(base,'{change,originalTicket}','"1234567891000"'),'TICKET_SERVICE_INVALID'),
    (jsonb_set(base,'{change,changeDate}','"2020-01-01"'),'TICKET_SERVICE_UNAVAILABLE'),
    (jsonb_set(exchange,'{change,linkedTicket}','"1234567891001"'),'TICKET_SERVICE_DUPLICATE'),
    (jsonb_set(jsonb_set(exchange,'{change,linkedTicket}','"1234567891003"'),'{change,agencyFee}','"-1"'),'TICKET_AMOUNT_INVALID')
  ) checks(payload,expected) LOOP
    req:=attempt.payload||jsonb_build_object('operationId',gen_random_uuid());
    BEGIN
      PERFORM travel.ticketing_write(current_setting('qa.svc_subject'),'aal2','svc','post-change',current_setting('qa.svc_sale')::uuid,req);
      RAISE EXCEPTION 'Unexpected acceptance of %',attempt.expected;
    EXCEPTION WHEN check_violation OR unique_violation THEN
      IF SQLERRM<>attempt.expected THEN RAISE; END IF;
    END;
  END LOOP;
END $$;

SET CONSTRAINTS ALL DEFERRED;
SELECT travel.ticketing_write(:'sub','aal2','svc','create',null,jsonb_build_object(
  'operationId',gen_random_uuid(),'postVoucher',true,'draft',jsonb_build_object(
    'kind','receipt','customerId',:'customer','accountingDate',current_date,'businessDate',current_date,'currency',:'ccy',
    'payments',jsonb_build_array(
      jsonb_build_object('method','cash','accountId',:'cash','amount','60.0000','currency',:'ccy','valueDate',current_date),
      jsonb_build_object('method','bank','accountId',:'bank','amount','200.0000','currency',:'ccy','valueDate',current_date,'reference','QA second collection')),
    'allocations',jsonb_build_array(jsonb_build_object('itemId',:'sale','amount','260.0000'))))) AS collection \gset
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS settled \gset
SELECT travel.sale_receipt_register(:'sub','{"ticket":"1234567891002"}')#>'{items,0}' AS reg,
 travel.ticket_issuance_summary(:'sub',current_date,null)->>'total' AS issued_after,
 travel.ticket_refund(:'sub','aal2','svc','source',:'sale','{}') AS source_info,
 travel.ticketing_read(:'sub','aal2','operation',(:'exchange2'::jsonb->>'operationId')::uuid,'{}') AS recovered,
 travel.ticket_compare(:'sub','rows',current_date,current_date,null) AS compare \gset
SELECT (:'reg'::jsonb->>'selling')::numeric=1260 AND (:'reg'::jsonb->>'cost')::numeric=1020
 AND (:'reg'::jsonb->>'collected')::numeric=1260 AND (:'reg'::jsonb->>'outstanding')::numeric=0
 AND :'issued_after'::int=:'issued_before'::int+1
 AND :'source_info'::jsonb#>>'{tickets,0,number}'='1234567891002'
 -- Refundable services are reserved separately from the ticket.
 AND (:'source_info'::jsonb#>>'{tickets,0,grossRemaining}')::numeric=1170
 AND (:'source_info'::jsonb#>>'{tickets,0,supplierRemaining}')::numeric=970
 AND (SELECT sum((x->>'gross')::numeric)=90 AND sum((x->>'supplierCredit')::numeric)=50
      FROM jsonb_array_elements(:'source_info'::jsonb#>'{tickets,0,ancillaries}') x WHERE x->>'refunded'='false')
 AND (:'source_info'::jsonb#>>'{tickets,0,sell}')::numeric=1260
 AND (:'source_info'::jsonb#>>'{tickets,0,cost}')::numeric=1020
 AND :'recovered'::jsonb->>'journalId'=:'posted'::jsonb->>'journalId'
 AND EXISTS(SELECT FROM jsonb_array_elements(:'compare'::jsonb->'rows') x
    WHERE x->>'ticketNumber'='1234567891002' AND (x->>'cost')::numeric=1020)
 AS reports \gset
\if :reports
\echo Register, ticket summary, refund source, operation recovery and Compare passed
\else
 DO $$ BEGIN RAISE EXCEPTION 'Reporting mismatch'; END $$;
\endif
RESET ROLE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS final \gset
SELECT (:'settled'::jsonb#>>'{saleItem,remaining}')::numeric=0
 AND (:'settled'::jsonb#>>'{receiptEdit,collected}')::numeric=1260
 AND (:'final'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'final'::jsonb#>>'{reconciliation,apDifference}')::numeric=0
 AND (SELECT count(*) FROM accounting.journal_entries)=:'initial'::int+6
 AND (SELECT count(*) FROM audit.ticketing_events WHERE document_id=:'sale' AND action='post-change')=3
 AND (SELECT count(*) FROM travel.current_issued_tickets WHERE document_id=:'sale' AND ticket_number='1234567891002')=1
 AND (SELECT count(*) FROM travel.issued_ticket_occurrences WHERE document_id=:'sale' AND ticket_number='1234567891000')=1
 AND (SELECT count(*) FROM jsonb_array_elements(:'ap'::jsonb->'entries') x WHERE x->>'documentId'=:'sale' AND x->>'kind' IN ('ancillary','reissue'))=3
 AND jsonb_array_length(:'settled'::jsonb->'paymentHistory')=2
 AND (SELECT count(DISTINCT v.id)=2
      AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'cash')=460
      AND sum(l.base_debit-l.base_credit) FILTER (WHERE l.account_id=:'bank')=800
      AND sum(l.base_debit-l.base_credit)=0
      FROM finance.ticket_receipt_allocations a JOIN travel.ticket_documents v ON v.id=a.document_id
      JOIN accounting.journal_lines l ON l.journal_id=v.journal_id
      WHERE a.item_id=:'sale' AND v.status='posted')
 AS paid \gset
\if :paid
\echo Duplicate controls, reissue chain, final receipt voucher and ledger checks passed
\if :{?check_distribution}
\ir supplier-distribution.psql
\endif
\else
 DO $$ BEGIN RAISE EXCEPTION 'Collection failed'; END $$;
\endif
\if :{?controls}
\ir receipt-control-rehearsal.sql
\else
-- Read the previous day before and after changing an older settled sale in a disposable copy.
\if :bd
\else
SET CONSTRAINTS ALL DEFERRED;
SELECT id as older FROM travel.ticket_documents WHERE kind='sale' AND prepared_by=:'actor' AND accounting_date<current_date ORDER BY accounting_date DESC LIMIT 1 \gset
\if :{?older}
SELECT travel.ticket_dashboard(:'t',:'c',current_date-1,current_date-7,current_date-1,true) AS before_day,
  travel.dashboard_sales_insights(:'t',:'c',current_date-1) AS before_chart \gset
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_read(:'sub','aal2','document',:'older','{}') AS original \gset
SELECT travel.ticketing_write(:'sub','aal2','svc','post-change',:'older', jsonb_build_object(
  'operationId',gen_random_uuid(),'expectedVersion',:'original'::jsonb#>'{document,version}','postChange',true,
  'change',jsonb_build_object('kind','ancillary','service','Seat','reference','LATER-1','agencyFee','4','sell','40','cost','30',
    'originalTicket',:'original'::jsonb#>>'{draft,lines,0,ticketNumber}','changeDate',current_date))) AS later \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT travel.ticket_dashboard(:'t',:'c',current_date-1,current_date-7,current_date-1,true) AS after_day,
  travel.dashboard_sales_insights(:'t',:'c',current_date-1) AS after_chart,
  travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS after_current \gset
SELECT :'before_day'::jsonb->'sales'=:'after_day'::jsonb->'sales'
 AND :'before_chart'::jsonb=:'after_chart'::jsonb
 AND :'before_day'::jsonb->'reconciliation'=:'after_day'::jsonb->'reconciliation'
 AND (:'after_current'::jsonb#>>'{sales,amount}')::numeric=(:'final'::jsonb#>>'{sales,amount}')::numeric+44
 AND (:'after_current'::jsonb#>>'{sales,count}')=(:'final'::jsonb#>>'{sales,count}')
 AND (:'after_current'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
 AND (:'after_current'::jsonb#>>'{reconciliation,apDifference}')::numeric=0 AS historical \gset
\if :historical
\echo Older settled receipt, prior-day and current-day checks passed
\else
 DO $$ BEGIN RAISE EXCEPTION 'Historical statements changed'; END $$;
\endif
\endif
\endif
\endif
ROLLBACK;
