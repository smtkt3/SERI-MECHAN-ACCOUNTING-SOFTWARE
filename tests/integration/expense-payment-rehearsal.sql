-- Disposable socket-only PostgreSQL, empty FY2026 local MY or BD fixture.
-- The caller must set test.expense_rehearsal=isolated and pass -v currency=MYR or BDT.
-- No live profile, worker or email service. Only the application's gateways write ERP data.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'postgres' OR current_setting('listen_addresses') <> ''
    OR inet_server_addr() IS NOT NULL
    OR current_setting('test.expense_rehearsal',true) IS DISTINCT FROM 'isolated'
    OR EXISTS (SELECT FROM accounting.journal_entries)
    OR EXISTS (SELECT FROM business.expense_plans)
    OR EXISTS (SELECT FROM business.calendar_entries)
    OR EXISTS (SELECT FROM platform.users WHERE primary_email NOT LIKE 'qa-%@example.invalid')
  THEN RAISE EXCEPTION 'Requires a clean network-isolated synthetic fixture'; END IF;
END $guard$;
SELECT m.tenant_id AS t,m.company_id AS c,m.user_id AS actor,i.subject AS sub, co.timezone AS zone
 FROM platform.company_memberships m JOIN platform.external_identities i ON m.user_id=i.user_id
 JOIN config.voucher_posting_rules vr ON vr.company_id=m.company_id AND vr.authority_ref='owner-managed-v1:'||m.user_id::text
 JOIN platform.companies co ON co.id=m.company_id AND co.base_currency=:'currency'
 WHERE accounting.workflow_actor_has(m.tenant_id,m.company_id,m.user_id,i.subject,'accounting.journal.create') ORDER BY vr.installed_at DESC LIMIT 1 \gset

SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
CREATE FUNCTION pg_temp.verify(ok boolean, reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'Expense rehearsal failed: %',reason; END IF;
END $$;

CREATE TEMP TABLE cases (
  kind text, scenario text, plan uuid UNIQUE, item uuid PRIMARY KEY, bill numeric, first_part numeric,
  due date, count_due int, debit uuid, payable uuid, cash uuid, bank uuid
);
CREATE TEMP TABLE proofs (
  item uuid REFERENCES cases, step text, journal uuid UNIQUE NOT NULL, voucher text UNIQUE NOT NULL,
  workflow uuid UNIQUE NOT NULL, expected_debit uuid, expected_credit uuid, movement numeric,
  paid numeric, balance numeric, task text, reminder_count int, PRIMARY KEY (item,step)
);
GRANT SELECT,INSERT ON cases,proofs TO erp_app_runtime;

-- Return the same scoped register and main Calendar projections as the UI.
CREATE FUNCTION pg_temp.bill(k uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT x FROM jsonb_array_elements(business.expense_access(
    current_setting('test.expense_subject'),'{"action":"list"}')->'items') x WHERE x->>'id'=k::text
$$;
CREATE FUNCTION pg_temp.calendar_row(k uuid, d date, expected text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE e jsonb;
BEGIN
  SELECT x INTO STRICT e FROM jsonb_array_elements(business.calendar_access(
    current_setting('test.expense_subject'),'list',jsonb_build_object('from',d,'to',d))->'items') x
    WHERE x->>'id'=k::text;
  PERFORM pg_temp.verify(e->>'state'=expected AND e->>'dueDate'=d::text AND
    e->>'assigneeId'=platform.current_actor_id()::text,'calendar state, date and owner');
  IF expected='open' THEN
    PERFORM pg_temp.verify((e->>'remind')::boolean AND jsonb_array_length(e->'reminders')=2
      AND (SELECT array_agg((r->>'daysBefore')::int ORDER BY (r->>'daysBefore')::int)=ARRAY[1,3]
        AND bool_and(r->>'status'='pending' AND (r->>'scheduledAt')::timestamptz =
          ((d-(r->>'daysBefore')::int)+time '09:00') AT TIME ZONE current_setting('TimeZone'))
        FROM jsonb_array_elements(e->'reminders') r),'open reminders at company-local 09:00');
  ELSE
    PERFORM pg_temp.verify(NOT (e->>'remind')::boolean AND jsonb_array_length(e->'reminders')=0
      AND e->>'reminderAt' IS NULL,'completed task has no reminders');
  END IF;
  RETURN e;
END $$;

CREATE FUNCTION pg_temp.command_for(b jsonb, debit uuid, credit uuid, value numeric,
  recognition boolean, liability boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE cur text:=current_setting('test.expense_currency');
BEGIN
  RETURN jsonb_build_object('operationId',gen_random_uuid(),'draft',
    jsonb_build_object('description','Synthetic expense rehearsal','accountingDate',current_date,
      'businessDate',current_date,'lines',jsonb_build_array(
        jsonb_build_object('accountId',debit,'currency',cur,'amount',value::text,'direction','debit',
          'classification',CASE WHEN liability THEN 'liability' ELSE 'expense' END,
          'description',concat(CASE WHEN recognition THEN 'ACCR/' ELSE 'EXP/' END,b->>'id','/',b->>'version'))
          || CASE WHEN recognition THEN '{}'::jsonb ELSE '{"payee":"Test supplier"}'::jsonb END,
        jsonb_build_object('accountId',credit,'currency',cur,'amount',value::text,'direction','credit',
          'classification',CASE WHEN recognition THEN 'liability' ELSE 'asset' END)))
      || CASE WHEN recognition THEN '{}'::jsonb ELSE '{"voucherKind":"payment"}'::jsonb END);
END $$;
CREATE FUNCTION pg_temp.reject_payment(cmd jsonb, reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM accounting.submit_confirmed_voucher(current_setting('test.expense_subject'),'aal2',
      gen_random_uuid()::text,cmd);
    RAISE EXCEPTION 'Unexpectedly accepted: %',reason;
  EXCEPTION WHEN OTHERS THEN
    IF sqlerrm NOT LIKE '%INVALID_PAYMENT_VOUCHER%' THEN RAISE; END IF;
  END;
END $$;

SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
SET LOCAL ROLE erp_app_runtime;
DO $setup$
DECLARE
  subject text:=current_setting('test.expense_subject');
  acc jsonb:=business.expense_access(subject,'{"action":"list"}')->'accounts';
  exp uuid; cash_account uuid; bank_account uuid; liability uuid;
  test record; cmd jsonb; p uuid; d date; b jsonb; items jsonb; k uuid; cycle_count int;
BEGIN
  PERFORM pg_temp.verify(current_setting('TimeZone')=CASE current_setting('test.expense_currency')
    WHEN 'MYR' THEN 'Asia/Kuala_Lumpur' WHEN 'BDT' THEN 'Asia/Dhaka' END,'company edition');
  SELECT (x->>'id')::uuid INTO STRICT exp FROM jsonb_array_elements(acc) x WHERE x->>'classification'='expense' LIMIT 1;
  SELECT (x->>'id')::uuid INTO STRICT liability FROM jsonb_array_elements(acc) x WHERE x->>'classification'='liability' LIMIT 1;
  SELECT (x->>'id')::uuid INTO STRICT cash_account FROM jsonb_array_elements(acc) x
    WHERE x->>'cash'='true' AND x->>'subtype' IN ('cash_in_hand','petty_cash') LIMIT 1;
  SELECT (x->>'id')::uuid INTO STRICT bank_account FROM jsonb_array_elements(acc) x
    WHERE x->>'cash'='true' AND x->>'subtype'='bank_account' LIMIT 1;
  FOR test IN SELECT * FROM (VALUES
    ('fixed','Office rent',1200.00,450.00),('variable','Electricity',213.75,80.25),
    ('once','Printer repair',145.90,50.00),('instalment','Water filter',320.50,100.50)
    ) s(kind,title,bill,part) CROSS JOIN (VALUES ('split'),('full')) m(scenario)
  LOOP
    d:=current_date+7;
    cmd:=jsonb_build_object('action','create','operationId',gen_random_uuid(),'rule',jsonb_build_object(
      'kind',test.kind,'name',test.title||' '||test.scenario,'category','Office',
      'vendor',CASE WHEN test.kind='once' THEN '' ELSE 'Test supplier' END,
      'amount',CASE WHEN test.kind='variable' THEN '180.00' ELSE test.bill::text END,
      'frequency','month','interval',1,'start',d,
      'end',CASE WHEN test.kind IN ('fixed','variable') THEN d+75 END,
      'count',CASE WHEN test.kind='instalment' THEN 3 END,'accountId',exp,
      'fundingId',bank_account,'method','Bank','assigneeId',platform.current_actor_id(),
      'reminders','[1,3]'::jsonb,'allocation','[]'::jsonb,'notes','','reference','','budget','0',
      'deposit','0','noticeDays',7,'expiry',null,'renew',false,'downPayment','0',
      'financeCharge','0','paidBefore',0,'template',false));
    p:=(business.expense_access(subject,cmd)->>'id')::uuid;
    PERFORM pg_temp.verify(business.expense_access(subject,cmd)->>'id'=p::text,'duplicate schedule request');
    items:=business.expense_access(subject,'{"action":"list"}')->'items';
    SELECT count(*) INTO cycle_count FROM jsonb_array_elements(items) x WHERE x->>'planId'=p::text;
    PERFORM pg_temp.verify(cycle_count=CASE WHEN test.kind='once' THEN 1 ELSE 3 END,'schedule count');
    SELECT x INTO STRICT b FROM jsonb_array_elements(items) x WHERE x->>'planId'=p::text AND x->>'sequence'='1';
    k:=(b->>'id')::uuid;
    PERFORM pg_temp.calendar_row(k,d,'open');
    IF test.kind='variable' THEN
      PERFORM pg_temp.verify((b->>'amount')::numeric=180 AND b->>'confirmed'='false','estimate');
      PERFORM pg_temp.reject_payment(pg_temp.command_for(b,exp,bank_account,10,false,false),'unconfirmed utility');
      d:=d+1;
      PERFORM business.expense_access(subject,jsonb_build_object('action','batch','operationId',gen_random_uuid(),
        'rows',jsonb_build_array(jsonb_build_object('operationId',gen_random_uuid(),'id',k,'version',1,
          'amount',test.bill::text,'reference','SYN-'||test.scenario,'due',d))));
      PERFORM pg_temp.calendar_row(k,d,'open');
      PERFORM pg_temp.verify(NOT EXISTS(SELECT FROM jsonb_array_elements(business.calendar_access(
        subject,'list',jsonb_build_object('from',d-1,'to',d-1))->'items') x WHERE x->>'id'=k::text),'old due date cleared');
    END IF;
    b:=pg_temp.bill(k);
    PERFORM pg_temp.verify((b->>'amount')::numeric=test.bill AND b->>'confirmed'='true' AND
      (b->>'paid')::numeric=0 AND (b->>'reserved')::numeric=0,'confirmed and unpaid');
    INSERT INTO pg_temp.cases VALUES(test.kind,test.scenario,p,k,test.bill,test.part,d,cycle_count,
      exp,liability,cash_account,bank_account);
  END LOOP;
END $setup$;
RESET ROLE;
SELECT pg_temp.verify(NOT EXISTS(SELECT FROM accounting.journal_entries),'no ledger impact on scheduling');

-- The split utility goes through an unpaid liability. All other bills are expensed on payment.
CREATE FUNCTION pg_temp.post_stage(stage text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s text:=current_setting('test.expense_subject');
  row_data pg_temp.cases;
  b jsonb; after_bill jsonb; cmd jsonb; receipt jsonb; replay jsonb; task jsonb;
  dr uuid; cr uuid; value numeric; paid_now numeric; incurred boolean; recognition boolean;
BEGIN
  FOR row_data IN SELECT * FROM pg_temp.cases ORDER BY kind,scenario LOOP
    incurred:=row_data.kind='variable' AND row_data.scenario='split';
    recognition:=stage='recognise';
    IF (recognition AND NOT incurred) OR ((stage='full')<>(row_data.scenario='full')) THEN CONTINUE; END IF;
    b:=pg_temp.bill(row_data.item);
    PERFORM pg_temp.verify((b->>'paid')::numeric=CASE WHEN stage='remainder' THEN row_data.first_part ELSE 0 END,
      'prior payment retained before '||stage);
    dr:=CASE WHEN incurred AND NOT recognition THEN row_data.payable ELSE row_data.debit END;
    cr:=CASE WHEN recognition THEN row_data.payable WHEN stage='partial' THEN row_data.cash ELSE row_data.bank END;
    value:=CASE WHEN stage='partial' THEN row_data.first_part
      WHEN stage='remainder' THEN row_data.bill-row_data.first_part ELSE row_data.bill END;
    paid_now:=CASE WHEN recognition THEN 0 WHEN stage='partial' THEN value ELSE row_data.bill END;
    IF stage='remainder' THEN
      PERFORM pg_temp.reject_payment(pg_temp.command_for(b,dr,cr,value+0.01,false,incurred),'overpayment');
      BEGIN
        PERFORM business.expense_access(s,jsonb_build_object('action','skip','id',row_data.item,
          'version',(b->>'version')::int,'operationId',gen_random_uuid()));
        RAISE EXCEPTION 'Skipping a partial payment succeeded';
      EXCEPTION WHEN OTHERS THEN
        IF sqlerrm NOT LIKE '%EXPENSE_CHANGED%' THEN RAISE; END IF;
      END;
    END IF;
    cmd:=pg_temp.command_for(b,dr,cr,value,recognition,incurred AND NOT recognition);
    receipt:=accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,cmd)->'result';
    replay:=accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,cmd)->'result';
    PERFORM pg_temp.verify(receipt=replay AND receipt->>'journalNumber' IS NOT NULL,'idempotent posting receipt');
    IF NOT recognition THEN
      PERFORM pg_temp.reject_payment(jsonb_set(cmd,'{operationId}',to_jsonb(gen_random_uuid())),'stale voucher');
    END IF;
    after_bill:=pg_temp.bill(row_data.item);
    PERFORM pg_temp.verify((after_bill->>'paid')::numeric=paid_now AND (after_bill->>'reserved')::numeric=0
      AND (after_bill->>'amount')::numeric=row_data.bill AND (after_bill->>'due')::date=row_data.due
      AND jsonb_array_length(after_bill->'payments')=CASE WHEN recognition THEN 0 WHEN stage='remainder' THEN 2 ELSE 1 END,
      'expense register totals '||row_data.kind||' '||stage);
    IF incurred THEN
      PERFORM pg_temp.verify(after_bill#>>'{accrual,state}'='posted' AND
        after_bill#>>'{accrual,accountId}'=row_data.payable::text,'liability posting');
    END IF;
    IF NOT recognition THEN
      PERFORM pg_temp.verify(EXISTS(SELECT FROM jsonb_array_elements(after_bill->'payments') x(payment_row)
        WHERE x->>'number'=receipt->>'journalNumber' AND x->>'id'=receipt->>'workflowId'
          AND x->>'status'='posted' AND x->>'fundingId'=cr::text AND (x->>'amount')::numeric=value),
        'voucher in payment history');
    END IF;
    task:=pg_temp.calendar_row(row_data.item,row_data.due,CASE WHEN paid_now=row_data.bill THEN 'done' ELSE 'open' END);
    INSERT INTO pg_temp.proofs VALUES(row_data.item,stage,(receipt->>'journalId')::uuid,
      receipt->>'journalNumber',(receipt->>'workflowId')::uuid,dr,cr,value,paid_now,
      row_data.bill-paid_now,task->>'state',jsonb_array_length(task->'reminders'));
  END LOOP;
END $$;

-- Independently reconcile the exact journal IDs and account legs with the voucher receipts.
CREATE FUNCTION pg_temp.reconcile(expected_count int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.verify((SELECT count(*)=expected_count FROM pg_temp.proofs)
    AND (SELECT count(*)=expected_count FROM accounting.journal_entries)
    AND (SELECT count(*)=2*expected_count FROM accounting.journal_lines)
    AND (SELECT count(*)=expected_count FROM accounting.journal_workflows),'no missing or additional journals');
  PERFORM pg_temp.verify((SELECT count(*)=expected_count FROM pg_temp.proofs p
    JOIN accounting.journal_workflows w ON w.id=p.workflow AND w.status='posted' AND w.posted_journal_id=p.journal
    JOIN accounting.journal_entries j ON j.id=p.journal AND j.journal_number=p.voucher
    JOIN accounting.journal_lines d ON d.journal_id=j.id AND d.account_id=p.expected_debit
      AND d.base_debit=p.movement AND d.base_credit=0 AND d.transaction_currency=j.base_currency
    JOIN accounting.journal_lines c ON c.journal_id=j.id AND c.account_id=p.expected_credit
      AND c.base_credit=p.movement AND c.base_debit=0 AND c.transaction_currency=j.base_currency
    WHERE j.accounting_date=current_date AND j.business_date=current_date
      AND j.base_currency=current_setting('test.expense_currency')
      AND j.company_id=platform.current_company_id() AND j.tenant_id=platform.current_tenant_id()
      AND j.posted_by_id=platform.current_actor_id()),'journal account, date, scope, currency, amount and balance');
  PERFORM pg_temp.verify((SELECT count(*)=expected_count-1 FROM business.expense_payments e
    JOIN pg_temp.proofs p ON p.workflow=e.workflow_id AND p.item=e.item_id
    WHERE e.amount=p.movement AND e.funding_id=p.expected_credit AND e.state='paid')
    AND (SELECT count(*)=expected_count-1 FROM business.expense_payments),'linked settled payments only');
  PERFORM pg_temp.verify(NOT EXISTS(
    SELECT FROM pg_temp.cases k JOIN business.expense_items b ON b.id=k.item
    JOIN business.calendar_entries e ON e.id=b.id
    WHERE b.paid<>(SELECT coalesce(sum(movement),0) FROM pg_temp.proofs p WHERE p.item=k.item AND step<>'recognise')
      OR b.reserved<>0 OR b.amount<>k.bill OR e.due_date<>k.due
      OR e.state<>CASE WHEN b.paid=k.bill THEN 'done' ELSE 'open' END
      OR e.remind<>(b.paid<k.bill)),'register, payment and calendar agreement');
  PERFORM pg_temp.verify((SELECT count(*)=20 FROM business.expense_items)
      AND (SELECT count(*)=20 FROM business.calendar_entries)
      AND (SELECT count(*)=12 FROM business.expense_items b
        JOIN pg_temp.cases k ON k.plan=b.plan_id AND k.item<>b.id
        JOIN business.calendar_entries e ON e.id=b.id
        WHERE b.paid=0 AND b.reserved=0 AND e.state='open' AND e.remind AND b.due=e.due_date),
      'later cycles and reminders unaffected');
END $$;

-- A disposable run may commit between stages for durable read-back. Standalone use rolls back by default.
\if :{?retain}
\else
\set retain false
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.post_stage('recognise');
RESET ROLE;
SELECT pg_temp.reconcile(1);
\if :retain
COMMIT;
BEGIN;
SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
RESET ROLE;
SELECT pg_temp.reconcile(1);
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.post_stage('partial');
RESET ROLE;
SELECT pg_temp.reconcile(5);
\if :retain
COMMIT;
BEGIN;
SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
RESET ROLE;
SELECT pg_temp.reconcile(5);
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.post_stage('remainder');
RESET ROLE;
SELECT pg_temp.reconcile(9);
\if :retain
COMMIT;
BEGIN;
SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
RESET ROLE;
SELECT pg_temp.reconcile(9);
\endif
SET LOCAL ROLE erp_app_runtime;
SELECT pg_temp.post_stage('full');
RESET ROLE;
SELECT pg_temp.reconcile(13);
\if :retain
COMMIT;
BEGIN;
SET LOCAL TIME ZONE :'zone';
SET LOCAL test.expense_subject=:'sub';
SET LOCAL test.expense_currency=:'currency';
SET LOCAL app.current_tenant_id=:'t';
SET LOCAL app.current_company_id=:'c';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.current_scope_level='company';
RESET ROLE;
SELECT pg_temp.reconcile(13);
\endif

SELECT pg_temp.verify(
  (SELECT sum(base_debit)=3974.05 AND sum(base_credit)=3974.05 FROM accounting.journal_lines)
  AND (SELECT sum(base_debit-base_credit)=3760.30 FROM accounting.journal_lines WHERE account_id=(SELECT debit FROM cases LIMIT 1))
  AND (SELECT sum(base_credit-base_debit)=680.75 FROM accounting.journal_lines WHERE account_id=(SELECT cash FROM cases LIMIT 1))
  AND (SELECT sum(base_credit-base_debit)=3079.55 FROM accounting.journal_lines WHERE account_id=(SELECT bank FROM cases LIMIT 1))
  AND (SELECT sum(base_credit-base_debit)=0 FROM accounting.journal_lines WHERE account_id=(SELECT payable FROM cases LIMIT 1))
  AND (SELECT count(*)=8 FROM business.calendar_entries WHERE state='done' AND NOT remind)
  AND (SELECT count(*)=8 FROM business.expense_items WHERE paid=amount AND reserved=0),
  'final balances, liability cleared once and eight calendar tasks completed');

-- Exercise the rest of both instalment plans independently of the payment matrix.
-- The first finishes cycle by cycle, the other consolidates the remaining two bills.
SAVEPOINT extra_cycles;
SET LOCAL ROLE erp_app_runtime;
DO $cycles$
DECLARE
  s text:=current_setting('test.expense_subject');
  r record; b jsonb; target uuid; scheduled date; amount numeric; paid jsonb; final_item uuid;
  action text; cycle_version int;
BEGIN
  FOR r IN SELECT * FROM cases WHERE kind='instalment' ORDER BY scenario LOOP
    FOR n IN 2..3 LOOP
      SELECT x INTO STRICT b FROM jsonb_array_elements(business.expense_access(s,'{"action":"list"}')->'items') x
        WHERE x->>'planId'=r.plan::text AND (x->>'sequence')::int=n;
      target:=(b->>'id')::uuid;
      scheduled:=(b->>'due')::date;
      amount:=r.bill;
      IF r.scenario='full' AND n=3 THEN
        PERFORM pg_temp.verify(b->>'status'='settled' AND NOT EXISTS (
          SELECT FROM jsonb_array_elements(business.calendar_access(s,'list',
          jsonb_build_object('from',scheduled,'to',scheduled))->'items') x WHERE x->>'id'=target::text
        ),'merged instalment has no active task');
        CONTINUE;
      END IF;
      PERFORM pg_temp.calendar_row(target,scheduled,'open');
      IF r.scenario='full' THEN
        PERFORM business.expense_access(s,jsonb_build_object('action','settle','id',target,
          'operationId',gen_random_uuid(),'version',(b->>'version')::int,'due',current_date));
        b:=pg_temp.bill(target);
        amount:=2*r.bill;
        scheduled:=current_date;
        PERFORM pg_temp.verify((b->>'amount')::numeric=amount AND (b->>'paid')::numeric=0,
          'early payoff amount excludes paid instalment');
      END IF;
      paid:=accounting.submit_confirmed_voucher(s,'aal2',gen_random_uuid()::text,
        pg_temp.command_for(b,r.debit,r.bank,amount,false,false));
      PERFORM pg_temp.verify(paid#>>'{result,journalId}' IS NOT NULL AND
        (pg_temp.bill(target)->>'paid')::numeric=amount,'instalment cleared');
      PERFORM pg_temp.calendar_row(target,scheduled,'done');
    END LOOP;
  END LOOP;

  SELECT * INTO STRICT r FROM cases WHERE kind='fixed' AND scenario='split';
  SELECT x INTO STRICT b FROM jsonb_array_elements(business.expense_access(s,'{"action":"list"}')->'items') x
    WHERE x->>'planId'=r.plan::text AND x->>'sequence'='2';
  final_item:=(b->>'id')::uuid;
  scheduled:=(b->>'due')::date;
  FOREACH action IN ARRAY ARRAY['skip','restore','pause','resume','cancel'] LOOP
    IF action IN ('skip','restore') THEN
      target:=final_item;
      cycle_version:=(pg_temp.bill(target)->>'version')::int;
    ELSE
      target:=r.plan;
      SELECT (x->>'version')::int INTO STRICT cycle_version FROM jsonb_array_elements(
        business.expense_access(s,'{"action":"list"}')->'plans') x WHERE x->>'id'=r.plan::text;
    END IF;
    PERFORM business.expense_access(s,jsonb_build_object('action',action,'id',target,
      'operationId',gen_random_uuid(),'version',cycle_version));
    PERFORM pg_temp.calendar_row(r.item,r.due,'done');
    IF action IN ('resume','restore') THEN
      PERFORM pg_temp.calendar_row(final_item,scheduled,'open');
    ELSE
      PERFORM pg_temp.verify(NOT EXISTS(SELECT FROM jsonb_array_elements(business.calendar_access(
        s,'list',jsonb_build_object('from',scheduled,'to',scheduled))->'items') x WHERE x->>'id'=final_item::text),
        'inactive cycle removed from calendar');
    END IF;
  END LOOP;
END $cycles$;
RESET ROLE;
SELECT pg_temp.verify(
  (SELECT count(*)=16 FROM accounting.journal_entries)
  AND (SELECT count(*)=3 AND sum(p.amount)=1282.00 AND sum(l.base_debit)=1282.00
      AND sum(f.base_credit)=1282.00 AND count(*) FILTER(WHERE p.amount=641.00)=1
    FROM business.expense_payments p
    JOIN business.expense_items b ON b.id=p.item_id
    JOIN cases k ON k.plan=b.plan_id AND b.ordinal>1 AND k.kind='instalment'
    JOIN accounting.journal_workflows w ON w.id=p.workflow_id AND w.status='posted'
    JOIN accounting.journal_lines l ON l.journal_id=w.posted_journal_id AND l.account_id=k.debit
    JOIN accounting.journal_lines f ON f.journal_id=w.posted_journal_id AND f.account_id=k.bank
    WHERE p.state='paid' AND l.base_debit=p.amount AND f.base_credit=p.amount)
  AND (SELECT count(*)=0 FROM business.expense_items b JOIN cases k ON k.plan=b.plan_id
    WHERE k.kind='instalment' AND b.state='open' AND b.amount<>b.paid),
  'three supplemental vouchers clear both instalment plans');
ROLLBACK TO extra_cycles;
SELECT pg_temp.reconcile(13);

SELECT :'currency', c.kind, c.scenario, p.step, p.voucher, p.movement, p.paid, p.balance, p.task, p.reminder_count
FROM proofs p JOIN cases c USING(item)
ORDER BY c.kind,c.scenario,CASE p.step WHEN 'recognise' THEN 1 WHEN 'partial' THEN 2 ELSE 3 END;
ROLLBACK;
