-- Included by card-payments.mjs after BEGIN and the socket-only restore check.
\if :{?card_rehearsal}
\else
\quit 1
\endif
SET LOCAL jit = off;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '40s';
SELECT id AS bank FROM accounting.accounts WHERE company_id=:'c' AND code='1111' \gset
SELECT id AS cash FROM accounting.accounts WHERE company_id=:'c' AND code='1011' \gset

CREATE FUNCTION pg_temp.expect_card(matched boolean, checkpoint text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF matched IS DISTINCT FROM true THEN RAISE EXCEPTION 'Card test failed at %', checkpoint; END IF;
END $$;

CREATE FUNCTION pg_temp.reject_card(subject text, action text, payload jsonb, checkpoint text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF action='create' THEN
    PERFORM travel.ticketing_write(subject,'aal2','card-negative','create',null,payload);
  ELSE
    PERFORM finance.card_workspace(subject,'aal2',action,payload);
  END IF;
  RAISE EXCEPTION 'Invalid request accepted at %', checkpoint;
EXCEPTION WHEN check_violation OR insufficient_privilege OR unique_violation OR invalid_parameter_value THEN RETURN;
END $$;

SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';

-- Take deltas so pre-existing transactions can never satisfy the expected movement.
CREATE TEMP VIEW card_reports WITH (security_invoker=true) AS
WITH p AS (@report(profit-loss)), b AS (@report(balance-sheet)), cb AS (@report(cash-book)),
  rp AS (@report(receipts-and-payments)), f AS (@report(statements)), tb AS (@report(trial))
SELECT (SELECT coalesce(jsonb_object_agg(x->>'accountId',x->>'closing'),'{}') FROM p,jsonb_array_elements(p.items) x) AS pl,
  (SELECT coalesce(jsonb_object_agg(x->>'accountId',x->>'closing'),'{}') FROM b,jsonb_array_elements(b.items) x) AS bs,
  (cb.totals->>'received')::numeric AS received, (cb.totals->>'paid')::numeric AS paid,
  (rp.totals->>'received')::numeric AS rp_in, (rp.totals->>'paid')::numeric AS rp_out,
  (f.current->>'cashClosing')::numeric AS flow, (f.current->>'cashDifference')::numeric AS flow_diff,
  (f.current->>'positionDifference')::numeric AS bs_diff,
  (tb.totals->>'periodDebit')::numeric AS dr,(tb.totals->>'periodCredit')::numeric AS cr
FROM cb,rp,f,tb;
GRANT SELECT ON pg_temp.card_reports TO erp_app_runtime;
SET LOCAL ROLE erp_app_runtime;
SELECT * FROM pg_temp.card_reports \gset old_
SELECT pg_temp.expect_card(:'old_dr'::numeric=:'old_cr'::numeric
  AND :'old_flow_diff'::numeric=0 AND :'old_bs_diff'::numeric=0,'opening trial balance and financial statements');

SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS price \gset
SELECT travel.ticketing_write(:'sub','aal2','card-customer','party-create',null,jsonb_build_object('operationId',gen_random_uuid(),
  'kind','direct','code','CARDFIXTURE','name','Card Example','termsDays',0,'phone','01700000000'))->>'id' AS buyer \gset

SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', jsonb_build_object('kind','sale','customerId',:'buyer','branchId',:'branch','sourceId',:'source',
    'accountingDate',:'today','businessDate',:'today','travelDate',current_date+1,'currency',:'ccy','pnr','CRD001',
    'sector','KUL/DAC/KUL','purchaseSource','Test supplier','settlement','supplier_credit','issuedByStaff','Card tester',
    'bookingType','FIT','customerPhone',CASE WHEN :'bd'::boolean THEN '+8801700000000' ELSE '+601700000000' END,
    'lines',jsonb_build_array(jsonb_build_object('passenger','Card Example','ticketNumber','9991000200001',
      'carrier','MH','issuer','999','category','adult','sell','1620','cost','1450','supplierTax','0'))),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
    jsonb_build_object('accountId',:'bank','method','bank','amount','1000.0000','currency',:'ccy','valueDate',:'today',
       'reference','QA-CARD-A','card',jsonb_build_object('expectedDate',current_date+1,'fee','20.0000','feeRate','2','brand','visa')),
    jsonb_build_object('accountId',:'cash','method','cash','amount','620.0000','currency',:'ccy','valueDate',:'today')))) AS first_sale \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'recordReceipt',true,
  'draft', (:'first_sale'::jsonb->'draft') || jsonb_build_object('pnr','CRD002','lines',
    jsonb_build_array((:'first_sale'::jsonb#>'{draft,lines,0}') || jsonb_build_object('ticketNumber','9991000200002','sell','500','cost','400'))),
  'collectionPlan',jsonb_build_object('payments',jsonb_build_array(
    jsonb_build_object('accountId',:'bank','method','bank','amount','500.0000','currency',:'ccy','valueDate',:'today',
      'reference','QA-CARD-B','card',jsonb_build_object('expectedDate',current_date+3,'fee','10.0000','brand','mastercard'))))) AS second_sale \gset

SELECT pg_temp.reject_card(:'sub','create',jsonb_set(:'second_sale','{collectionPlan,payments,0,card,fee}','"501.0000"'),'fee exceeds charge');
SELECT pg_temp.reject_card(:'sub','create',jsonb_set(:'second_sale','{collectionPlan,payments,0,card,fee}','"-1.0000"'),'negative charge fee');
SELECT pg_temp.reject_card(:'sub','create',jsonb_set(:'first_sale','{collectionPlan,payments,1,card}',
  :'first_sale'::jsonb#>'{collectionPlan,payments,0,card}'),'cash card');
SELECT travel.ticketing_write(:'sub','aal2','card-split','create',null,:'first_sale') AS first_result \gset
SELECT travel.ticketing_write(:'sub','aal2','card-only','create',null,:'second_sale') AS second_result \gset
SELECT :'first_result'::jsonb->>'id' AS first_id, :'second_result'::jsonb->>'id' AS second_id \gset
SELECT pg_temp.expect_card(travel.ticketing_write(:'sub','aal2','card-split','create',null,:'first_sale')->>'id'=:'first_id','sale replay');
SELECT pg_temp.expect_card(bool_and(coalesce(doc#>>'{document,status}'='posted'
  AND (doc#>>'{document,amount}')::numeric=gross AND (doc#>>'{saleItem,remaining}')::numeric=0
  AND (doc#>>'{receiptEdit,collected}')::numeric=gross,false)), 'posted sale and full allocation')
FROM (VALUES (travel.ticketing_read(:'sub','aal2','document',:'first_id','{}'),1620),
             (travel.ticketing_read(:'sub','aal2','document',:'second_id','{}'),500)) sales(doc,gross);
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT id AS a, clearing_id AS clearing, expense_id AS expense FROM finance.card_captures
  WHERE sale_id=:'first_id' AND bank_id=:'bank' AND amount=1000 AND fee=20 AND brand='visa' AND fee_rate=2 AND expected_on=current_date+1
    AND reference='QA-CARD-A' AND voucher_id IS NOT NULL \gset
SELECT id AS b FROM finance.card_captures WHERE sale_id=:'second_id' AND bank_id=:'bank' AND amount=500 AND fee=10 AND brand='mastercard' AND fee_rate IS NULL
  AND expected_on=current_date+3 AND reference='QA-CARD-B' AND clearing_id=:'clearing' AND expense_id=:'expense' AND voucher_id IS NOT NULL \gset
SELECT pg_temp.expect_card((SELECT count(*)=2 FROM finance.card_captures WHERE sale_id IN (:'first_id',:'second_id'))
  AND (SELECT count(*)=:'initial'::int+4 FROM accounting.journal_entries)
  AND NOT EXISTS (SELECT FROM finance.card_payout_lines WHERE capture_id IN (:'a',:'b')), 'two receipts, two collections, no payout');

SET LOCAL ROLE erp_app_runtime;
SELECT * FROM pg_temp.card_reports \gset held_
SELECT pg_temp.expect_card(coalesce((:'held_bs'::jsonb->>:'clearing')::numeric,0)-coalesce((:'old_bs'::jsonb->>:'clearing')::numeric,0)=1500
  AND coalesce((:'held_bs'::jsonb->>:'cash')::numeric,0)-coalesce((:'old_bs'::jsonb->>:'cash')::numeric,0)=620
  AND coalesce((:'held_bs'::jsonb->>:'bank')::numeric,0)=coalesce((:'old_bs'::jsonb->>:'bank')::numeric,0)
  AND coalesce((:'held_pl'::jsonb->>:'expense')::numeric,0)=coalesce((:'old_pl'::jsonb->>:'expense')::numeric,0),
  'pending captures are receivables, cash collected, no bank deposit or expense yet');
SELECT pg_temp.expect_card(:'held_received'::numeric-:'old_received'::numeric=620 AND :'held_paid'::numeric=:'old_paid'::numeric
  AND :'held_rp_in'::numeric-:'old_rp_in'::numeric=620 AND :'held_rp_out'::numeric=:'old_rp_out'::numeric
  AND :'held_flow'::numeric-:'old_flow'::numeric=620 AND :'held_dr'::numeric=:'held_cr'::numeric
  AND :'held_flow_diff'::numeric=0 AND :'held_bs_diff'::numeric=0,'pending cash book, receipts and payments, cash flow and trial balance');

-- The processor settled early and charged 9.50 rather than the estimated 10 on the second capture.
SELECT jsonb_build_object('operationId',gen_random_uuid(),'bankId',:'bank','date',:'today','reference','QA-DEPOSIT-01','statementAmount','1470.50',
  'lines',jsonb_build_array(jsonb_build_object('id',:'a','fee','20.0000'),jsonb_build_object('id',:'b','fee','9.5000'))) AS payout \gset
-- Read through the same authorized register the web page uses. Capture IDs never come from user data.
SELECT pg_temp.expect_card(EXISTS(SELECT FROM jsonb_array_elements(
  finance.card_workspace(:'sub','aal2','options','{}')->'banks') opt
  WHERE opt->>'bankId'=:'bank' AND opt->>'clearingId'=:'clearing' AND opt->>'expenseId'=:'expense'
    AND (opt->>'enabled')::boolean),'configured card bank and accounts');
SELECT pg_temp.expect_card(count(*)=2 AND bool_and(r->>'status'='pending' AND r->>'paidOn' IS NULL
   AND r->>'bankId'=:'bank' AND r->>'branchId'=:'branch')
   AND sum((r->>'net')::numeric)=1470,'pending card register')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r
 WHERE r->>'id' IN (:'a',:'b');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'id',:'a','expectedDate',:'today'::date+7,
 'reason','Fixture revised ETA') AS reschedule \gset
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','reschedule',:'reschedule')->>'id'=:'a',
 'set a new expected date');
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','reschedule',:'reschedule')->>'id'=:'a',
 'reschedule replay');
SELECT jsonb_build_object('operationId',gen_random_uuid(),'captureId',:'a','kind','dispute','date',:'today',
 'reference','QA-HOLD-01','reason','Fixture bank investigation') AS disputed \gset
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','exception',:'disputed')->>'id'=:'a',
 'open dispute before payout');
SELECT pg_temp.expect_card(count(*)=1 AND bool_and(r->>'status'='dispute'
   AND r->>'expectedDate'=(:'today'::date+7)::text AND jsonb_array_length(r->'history')=2
   AND r->>'journalId' IS NULL),'held register and schedule history')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r WHERE r->>'id'=:'a';
SELECT pg_temp.reject_card(:'sub','settle',:'payout','disputed card cannot be settled');
SELECT pg_temp.reject_card(:'sub','exception',:'disputed'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),
  'kind','chargeback'),'no bank chargeback before settlement');
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','exception',:'disputed'::jsonb ||
  jsonb_build_object('operationId',gen_random_uuid(),'kind','release','reference','QA-RELEASE-01',
    'reason','Fixture bank released payment'))->>'id'=:'a','release dispute');
SELECT pg_temp.expect_card(count(*)=1 AND bool_and(r->>'status'='pending' AND jsonb_array_length(r->'history')=3
   AND r->>'paidOn' IS NULL),'released payment remains pending')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r WHERE r->>'id'=:'a';

SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{bankId}',to_jsonb(:'cash'::text)),'wrong bank');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{lines,1,id}',to_jsonb(:'a'::text)),'duplicate capture in batch');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{lines,1,fee}','"501.0000"'),'fee exceeds second capture');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{lines,1,fee}','"-0.0100"'),'negative settlement charge');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{date}',to_jsonb(current_date+1)),'future bank deposit');
SELECT pg_temp.reject_card(:'sub','settle',:'payout'::jsonb - 'statementAmount','missing evidence');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{statementAmount}',v),'invalid statement')
 FROM (VALUES ('"0"'::jsonb),('"1470.49"'),('"1470.51"'),('"1470.5001"'),('1470.50'),('"1.4705e3"')) bad(v);
SELECT finance.card_workspace(:'sub','aal2','settle',:'payout') AS result \gset
SELECT :'result'::jsonb->>'id' AS payout_id, :'result'::jsonb->>'journalId' AS journal \gset
SELECT finance.card_workspace(:'sub','aal2','settle',:'payout') AS replay \gset
SELECT pg_temp.expect_card(:'replay'::jsonb->>'id'=:'payout_id' AND :'replay'::jsonb->>'journalId'=:'journal','settlement replay');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{statementAmount}','"1470.51"'),'changed evidence on replay');
SELECT pg_temp.reject_card(:'sub','settle',jsonb_set(:'payout','{lines,1,fee}','"8.0000"'),'changed operation replay');
SELECT pg_temp.reject_card(:'sub','settle',:'payout'::jsonb || jsonb_build_object('operationId',gen_random_uuid(),
  'reference','QA-DEPOSIT-02'),'second settlement');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.expect_card(EXISTS (SELECT FROM finance.card_payouts WHERE id=:'payout_id' AND journal_id=:'journal' AND gross=1500 AND net=1470.50 AND fee=29.50 AND bank_id=:'bank')
  AND (SELECT count(*)=2 AND count(*) FILTER(WHERE capture_id=:'a' AND fee=20)=1
    AND count(*) FILTER(WHERE capture_id=:'b' AND fee=9.50)=1 FROM finance.card_payout_lines WHERE payout_id=:'payout_id'),
  'payment allocations and actual charges');
SELECT pg_temp.expect_card(sum(base_debit-base_credit) FILTER(WHERE account_id=:'bank')=1470.50
    AND sum(base_debit-base_credit) FILTER(WHERE account_id=:'expense')=29.50
    AND sum(base_credit-base_debit) FILTER(WHERE account_id=:'clearing')=1500
    AND sum(base_debit)=1500 AND sum(base_credit)=1500,'net deposit and fee journal')
  FROM accounting.journal_lines WHERE journal_id=:'journal';
SELECT pg_temp.expect_card((SELECT count(*)=:'initial'::int+5 FROM accounting.journal_entries)
  AND NOT EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),
  'no duplicate or unbalanced journals');
SELECT travel.ticket_dashboard(:'t',:'c',current_date,current_date,current_date,true) AS dashboard \gset
SELECT pg_temp.expect_card((:'dashboard'::jsonb#>>'{reconciliation,arDifference}')::numeric=0
  AND (:'dashboard'::jsonb#>>'{reconciliation,apDifference}')::numeric=0, 'customer and supplier control accounts');

SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.expect_card(count(*)=2 AND bool_and(coalesce(r->>'status'='posted'
   AND (r->>'outstanding')::numeric=0 AND (r->>'collected')::numeric=(r->>'selling')::numeric,false))
   AND sum((r->>'collected')::numeric)=2120,'receipt register after settlement')
 FROM jsonb_array_elements(travel.sale_receipt_register(:'sub',jsonb_build_object('customerId',:'buyer')) -> 'items') r;
SELECT * FROM pg_temp.card_reports \gset paid_
SELECT pg_temp.expect_card(coalesce((:'paid_bs'::jsonb->>:'clearing')::numeric,0)=coalesce((:'old_bs'::jsonb->>:'clearing')::numeric,0)
  AND coalesce((:'paid_bs'::jsonb->>:'cash')::numeric,0)-coalesce((:'old_bs'::jsonb->>:'cash')::numeric,0)=620
  AND coalesce((:'paid_bs'::jsonb->>:'bank')::numeric,0)-coalesce((:'old_bs'::jsonb->>:'bank')::numeric,0)=1470.50
  AND coalesce((:'paid_pl'::jsonb->>:'expense')::numeric,0)-coalesce((:'old_pl'::jsonb->>:'expense')::numeric,0)=29.50,
  'balance sheet and income and expense');
SELECT pg_temp.expect_card(:'paid_received'::numeric-:'old_received'::numeric=2090.50 AND :'paid_paid'::numeric=:'old_paid'::numeric
  AND :'paid_rp_in'::numeric-:'old_rp_in'::numeric=2090.50 AND :'paid_rp_out'::numeric=:'old_rp_out'::numeric
  AND :'paid_flow'::numeric-:'old_flow'::numeric=2090.50 AND :'paid_dr'::numeric=:'paid_cr'::numeric
  AND :'paid_dr'::numeric-:'held_dr'::numeric=1500 AND :'paid_flow_diff'::numeric=0 AND :'paid_bs_diff'::numeric=0,
  'settled cash book, receipts and payments, cash flow and trial balance');
-- The report deltas above describe the initial payout. Now exercise the later bank debit
-- and full recovery independently. Neither event changes the receipt or the final fee.
SELECT pg_temp.expect_card(count(*)=2 AND bool_and(r->>'status'='settled' AND r->>'payoutId'=:'payout_id'
   AND r->>'journalId'=:'journal' AND r->>'paidOn'=:'today' AND r->>'depositReference'='QA-DEPOSIT-01')
   AND sum((r->>'fee')::numeric)=29.50 AND sum((r->>'net')::numeric)=1470.50,'confirmed register and fees')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r
 WHERE r->>'id' IN (:'a',:'b');
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','exception',:'disputed'::jsonb ||
  jsonb_build_object('operationId',gen_random_uuid(),'reference','QA-HOLD-02'))->>'id'=:'a','dispute after settlement');
SELECT pg_temp.expect_card(sum((r->>'net')::numeric)=1470.50 AND count(*) FILTER(WHERE r->>'status'='dispute')=1,
  'dispute does not change bank proceeds') FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r
  WHERE r->>'payoutId'=:'payout_id';
SELECT jsonb_build_object('operationId',gen_random_uuid(),'captureId',:'a','kind','chargeback','date',:'today',
  'reference','QA-DEBIT-01','reason','Fixture processor debited gross') AS chargeback \gset
SELECT pg_temp.reject_card(:'sub','exception',:'chargeback'::jsonb||jsonb_build_object('kind','recovery'),
  'cannot recover before a chargeback');
SELECT finance.card_workspace(:'sub','aal2','exception',:'chargeback')->>'journalId' AS debit_journal \gset
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','exception',:'chargeback')->>'journalId'=:'debit_journal',
  'chargeback replay');
SELECT pg_temp.reject_card(:'sub','exception',:'chargeback'::jsonb||jsonb_build_object('operationId',gen_random_uuid()),
  'duplicate chargeback');
SELECT pg_temp.expect_card(count(*)=1 AND bool_and(r->>'status'='chargeback' AND r->>'payoutId'=:'payout_id'
   AND r#>>'{history,0,journalId}'=:'debit_journal' AND r#>>'{history,0,kind}'='chargeback'),
   'chargeback visible against settled deposit')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r WHERE r->>'id'=:'a';
SELECT * FROM pg_temp.card_reports \gset debit_
SELECT pg_temp.expect_card(:'debit_paid'::numeric-:'paid_paid'::numeric=1000
   AND :'debit_rp_out'::numeric-:'paid_rp_out'::numeric=1000 AND :'debit_flow'::numeric-:'paid_flow'::numeric=-1000
   AND coalesce((:'debit_bs'::jsonb->>:'clearing')::numeric,0)-coalesce((:'paid_bs'::jsonb->>:'clearing')::numeric,0)=1000
   AND :'debit_pl'::jsonb=:'paid_pl'::jsonb AND :'debit_dr'::numeric=:'debit_cr'::numeric
   AND :'debit_flow_diff'::numeric=0 AND :'debit_bs_diff'::numeric=0,'chargeback reports and retained fee');
SELECT :'chargeback'::jsonb||jsonb_build_object('operationId',gen_random_uuid(),'kind','recovery',
  'reference','QA-CREDIT-01','reason','Fixture bank returned full charge') AS recovery \gset
SELECT finance.card_workspace(:'sub','aal2','exception',:'recovery')->>'journalId' AS recovered_journal \gset
SELECT pg_temp.expect_card(finance.card_workspace(:'sub','aal2','operation',jsonb_build_object(
  'id',:'recovery'::jsonb->>'operationId'))->>'journalId'=:'recovered_journal','operation recovery lookup');
SELECT pg_temp.expect_card(count(*)=1 AND bool_and(r->>'status'='settled' AND r->>'journalId'=:'journal'
   AND r#>>'{history,0,journalId}'=:'recovered_journal' AND r#>>'{history,0,kind}'='recovery'
   AND r#>>'{history,2,reference}'='QA-HOLD-02' AND jsonb_array_length(r->'history')=6),'recovered deposit preserves full history')
 FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r WHERE r->>'id'=:'a';
SELECT * FROM pg_temp.card_reports \gset restored_
SELECT pg_temp.expect_card(:'restored_received'::numeric-:'debit_received'::numeric=1000
  AND :'restored_rp_in'::numeric-:'debit_rp_in'::numeric=1000 AND :'restored_flow'::numeric=:'paid_flow'::numeric
  AND :'restored_bs'::jsonb=:'paid_bs'::jsonb AND :'restored_pl'::jsonb=:'paid_pl'::jsonb
  AND :'restored_dr'::numeric=:'restored_cr'::numeric AND :'restored_dr'::numeric-:'paid_dr'::numeric=2000
  AND :'restored_flow_diff'::numeric=0 AND :'restored_bs_diff'::numeric=0,'recovery financial reports');
SELECT pg_temp.expect_card(count(*)=2 AND sum((r->>'outstanding')::numeric)=0
  AND sum((r->>'collected')::numeric)=2120,'chargeback and recovery preserve customer settlement')
 FROM jsonb_array_elements(travel.sale_receipt_register(:'sub',jsonb_build_object('customerId',:'buyer')) -> 'items') r;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.expect_card(count(*)=4
  AND sum(base_credit) FILTER(WHERE journal_id=:'debit_journal' AND account_id=:'bank')=1000
  AND sum(base_debit) FILTER(WHERE journal_id=:'debit_journal' AND account_id=:'clearing')=1000
  AND sum(base_debit) FILTER(WHERE journal_id=:'recovered_journal' AND account_id=:'bank')=1000
  AND sum(base_credit) FILTER(WHERE journal_id=:'recovered_journal' AND account_id=:'clearing')=1000,
  'gross chargeback and recovery are exact opposites')
 FROM accounting.journal_lines WHERE journal_id IN (:'debit_journal',:'recovered_journal');
SELECT pg_temp.expect_card((SELECT count(*)=:'initial'::int+7 FROM accounting.journal_entries)
 AND NOT EXISTS(SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit)<>sum(base_credit)),
 'chargeback and recovery journal count and trial balance');

-- Restore deferred commit checks for the next command after the previous evidence check.
SET CONSTRAINTS ALL DEFERRED;
-- Keep the buyer's partial balance independent from the processor's net deposit.
SET LOCAL ROLE erp_app_runtime;
SELECT jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(:'second_sale'::jsonb,
  '{operationId}',to_jsonb(gen_random_uuid())),'{draft,pnr}','"CRD003"'),
  '{draft,lines,0,ticketNumber}','"9991000200003"'),'{collectionPlan,payments,0,amount}','"100.00"'),
  '{collectionPlan,payments,0,reference}','"QA-CARD-C"'),'{collectionPlan,payments,0,card,fee}','"0.00"') AS partial_sale \gset
SELECT pg_temp.reject_card(:'sub','create',jsonb_set(:'partial_sale'::jsonb,'{collectionPlan,payments,0,reference}','"qa-card-b"'),'reused terminal reference');
SELECT travel.ticketing_write(:'sub','aal2','card-partial','create',null,:'partial_sale')->>'id' AS partial_id \gset
SELECT r->>'id' AS part FROM jsonb_array_elements(finance.card_workspace(:'sub','aal2','register','{}')->'items') r
 WHERE r->>'saleId'=:'partial_id' AND r->>'status'='pending' AND (r->>'fee')::numeric=0 \gset
SELECT pg_temp.expect_card((finance.card_workspace(:'sub','aal2','settle',jsonb_build_object(
 'operationId',gen_random_uuid(),'bankId',:'bank','reference','QA-DEPOSIT-02','date',:'today','statementAmount','100.00',
 'lines',jsonb_build_array(jsonb_build_object('id',:'part','fee','0.00'))))->>'journalId') IS NOT NULL,'single payout without a fee');
SELECT pg_temp.expect_card(count(*)=3 AND sum((r->>'outstanding')::numeric)=400 AND sum((r->>'collected')::numeric)=2220,
 'partial payment leaves exactly 400 outstanding')
 FROM jsonb_array_elements(travel.sale_receipt_register(:'sub',jsonb_build_object('customerId',:'buyer'))->'items') r;
SELECT * FROM pg_temp.card_reports \gset partial_
SELECT pg_temp.expect_card(:'partial_dr'::numeric=:'partial_cr'::numeric AND :'partial_flow_diff'::numeric=0
 AND :'partial_bs_diff'::numeric=0 AND :'partial_received'::numeric-:'restored_received'::numeric=100
 AND :'partial_rp_in'::numeric-:'restored_rp_in'::numeric=100 AND :'partial_flow'::numeric-:'restored_flow'::numeric=100
 AND (:'partial_pl'::jsonb->>:'expense')::numeric=(:'paid_pl'::jsonb->>:'expense')::numeric
 AND (:'partial_bs'::jsonb->>:'bank')::numeric-(:'paid_bs'::jsonb->>:'bank')::numeric=100,'single settlement report movement');
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

ROLLBACK;
SELECT 'CARD_COMMAND '||jsonb_build_object('command',r->'command','receipt',r->'receipt')::text
  FROM (VALUES (:'first_result'::jsonb),(:'second_result'::jsonb)) results(r);
\echo CARD_ROLLED_BACK
