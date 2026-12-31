-- Direct owner journals for the twelve unchanged transaction types. Refund and
-- supplier correction confirmations are covered separately by owner-off.psql.
\set local_review 1
\ir receipt-setup.psql
RESET ROLE;
CREATE TEMP TABLE existing_usage ON COMMIT DROP AS SELECT journal_id FROM audit.approval_usage;
SELECT 1/((finance.approval_mode()='standard' AND platform.company_owner(:'t',:'c')=:'actor')::int);
SET LOCAL ROLE erp_app_runtime;
SELECT travel.receipt_pricing(:'sub','aal2','save',jsonb_build_object('operationId',gen_random_uuid(),'version',
 (travel.receipt_pricing(:'sub','aal2','options','{}')->>'version')::int,'mode','manual','aitRate','0','aitBasis','off')) AS manual_option \gset
\if :{?check_staff_off}
\ir staff-off-setup.psql
\endif
SELECT travel.ticketing_write(:'sub','aal2','qa','create',null,:'booking')->>'id' AS sale \gset
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT document_number AS original_number,journal_id AS original_journal FROM travel.ticket_documents WHERE id=:'sale' \gset
SELECT id AS ap2,party_id AS sup2 FROM finance.ticket_open_items WHERE document_id=:'sale' AND booking_index=1 AND kind='payable' \gset
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE erp_app_runtime;
SELECT travel.ticketing_write(:'sub','aal2','qa','create',NULL,jsonb_build_object('operationId',gen_random_uuid(),'postVoucher',true,
 'draft',jsonb_build_object('kind','supplier_payment','supplierId',:'sup2','accountingDate',current_date,'businessDate',current_date,'currency',:'ccy',
 'payments',jsonb_build_array(jsonb_build_object('method','bank','accountId',:'bank','reference','Supplier QA','currency',:'ccy','valueDate',current_date,'amount','100.00')),
 'allocations',jsonb_build_array(jsonb_build_object('itemId',:'ap2','amount','100.00'))))) AS supplier_payment \gset

SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','advance','partyId',:'customer','branchId',:'branch',
 'reason','Rehearsal advance','payments',jsonb_build_array(
 jsonb_build_object('accountId',:'cash','method','cash','amount','70.00','currency',:'ccy','valueDate',:'today'),
 jsonb_build_object('accountId',:'bank','method','bank','amount','30.00','currency',:'ccy','valueDate',:'today','reference','QA-STRICT-ADV'))) AS advance \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'advance')->>'id' AS credit \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'action','apply','partyId',:'customer','branchId',:'branch',
 'itemId',:'sale','amount','80.00','funding',jsonb_build_array(jsonb_build_object('advanceId',:'credit','amount','80.00'))) AS application \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','party-credit',null,:'application') AS applied \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','ancillary','service','Baggage','reference','STRICT-SVC-01','changeDate',:'today',
     'originalTicket','9991000000001','sell','80.25','cost','50','agencyFee','9.75')) AS extra \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','post-change',:'sale',:'extra') AS added \gset
SELECT travel.ticketing_read(:'sub','aal2','document',:'sale','{}') AS d \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'postChange',true,'expectedVersion',:'d'::jsonb#>'{document,version}',
  'change',jsonb_build_object('kind','reissue','linkedTicket','1234567891001','pnr','SVC01','travelDate',:'today'::date+2,
     'changeDate',:'today','originalTicket','9991000000001','fareDifference','100','taxDifference','20','airlinePenalty','15',
     'penaltyBearer','customer','agencyFee','5')) AS exchange \gset
SELECT travel.ticketing_write(:'sub','aal2','qa','post-change',:'sale',:'exchange') AS exchanged \gset

RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL test.owner_sub=:'sub';
SELECT account_id as bank FROM config.ticketing_cash_accounts WHERE company_id=:'c' AND method='bank' LIMIT 1 \gset
SELECT id AS income FROM accounting.accounts WHERE company_id=:'c' AND classification='income' AND is_posting_account AND NOT is_control_account AND status='active' LIMIT 1 \gset
SET LOCAL test.bank=:'bank';
SET LOCAL test.income=:'income';
SELECT a.id AS expense,b.account_id AS cash,co.base_currency AS cur
 FROM accounting.accounts a JOIN config.ticketing_cash_accounts b ON b.company_id=a.company_id
 JOIN platform.companies co ON co.id=a.company_id WHERE a.company_id=:'c' AND a.classification='expense'
 AND a.is_posting_account AND NOT a.is_control_account AND a.status='active' AND b.method='cash' LIMIT 1 \gset
SET LOCAL test.debit=:'expense';
SET LOCAL test.cash=:'cash';
SET LOCAL test.cur=:'cur';
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE s text:=current_setting('test.owner_sub'); k text; draft jsonb; entry_data jsonb; cmd jsonb; result jsonb;
BEGIN
 FOREACH k IN ARRAY ARRAY['payment','receive','contra','journal'] LOOP
  SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
  entry_data:=CASE WHEN k='receive' THEN
   jsonb_build_object('accountId',current_setting('test.income'),'direction','credit','classification','income','payer','QA')
   WHEN k='contra' THEN jsonb_build_object('accountId',current_setting('test.bank'),'direction','debit','classification','asset')
   ELSE jsonb_build_object('accountId',current_setting('test.debit'),'direction','debit','classification','expense','payee','QA') END;
  draft:=jsonb_build_object('description','Owner direct '||k,'businessDate',current_date,'accountingDate',current_date,'voucherKind',k,
   'lines',jsonb_build_array(entry_data||jsonb_build_object('currency',current_setting('test.cur'),'amount','10.01'),
   jsonb_build_object('accountId',current_setting('test.cash'),'currency',current_setting('test.cur'),'amount','10.01',
   'direction',CASE WHEN k='receive' THEN 'debit' ELSE 'credit' END,'classification','asset')));
  IF k='journal' THEN draft:=(draft-'voucherKind')#-'{lines,0,payee}'; END IF;
  result:=accounting.submit_confirmed_voucher(s,'aal2','qa',jsonb_build_object('operationId',gen_random_uuid(),'draft',draft))->'result';
  IF result->>'journalId' IS NULL THEN RAISE EXCEPTION 'Missing owner journal for %',k; END IF;
 END LOOP;
 SET CONSTRAINTS accounting.check_committed_journal DEFERRED;
 cmd:=jsonb_build_object('operationId',gen_random_uuid(),'invoice',jsonb_build_object('kind','incentive','entryDate',current_date,
   'name','Synthetic incentive','paymentReported',false,'lines',jsonb_build_array(
    jsonb_build_object('description','Test fee','quantity','1','unitAmount','25.00','taxAmount','0.00'))));
 result:=accounting.submit_confirmed_voucher(s,'aal2','qa',cmd)->'result';
 IF result->>'journalId' IS NULL THEN RAISE EXCEPTION 'Missing invoice journal'; END IF;
END $$;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
CREATE TEMP TABLE owner_journals ON COMMIT DROP AS
 SELECT u.kind,u.journal_id,sum(l.base_debit) AS debit,sum(l.base_credit) AS credit,u.amount,
  u.direct_decision->>'mode' AS mode,a.approved_by_id
 FROM audit.approval_usage u JOIN accounting.journal_entries j ON j.id=u.journal_id
 JOIN accounting.posting_authorizations a ON a.id=j.authorization_id
 JOIN accounting.journal_lines l ON l.journal_id=u.journal_id
 WHERE (u.tenant_id,u.company_id,u.maker)=(:'t',:'c',:'actor')
 AND NOT EXISTS(SELECT 1 FROM existing_usage old WHERE old.journal_id=u.journal_id)
 GROUP BY u.kind,u.journal_id,u.amount,u.direct_decision,a.approved_by_id;
SELECT kind,debit,credit,mode FROM owner_journals ORDER BY kind;
DO $$BEGIN
 IF (SELECT count(*) FROM owner_journals)<>12 OR (SELECT count(DISTINCT kind) FROM owner_journals)<>12
  OR EXISTS(SELECT 1 FROM owner_journals WHERE mode IS DISTINCT FROM 'standard' OR approved_by_id IS NOT NULL
    OR debit<>credit OR debit<=0 OR amount<>debit)
 THEN RAISE EXCEPTION 'Unexpected direct journal or ledger totals'; END IF;
END$$;
\if :{?check_staff_off}
\ir staff-off-effects.psql
\else
\echo All twelve other owner postings and journals balanced
\endif
ROLLBACK;
