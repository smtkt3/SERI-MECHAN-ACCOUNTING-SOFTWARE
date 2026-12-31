-- Reconstruct each expected movement independently from the client and row numbers.
-- No statement in this file modifies the journal, workflow or outbox.
BEGIN;
SET LOCAL TIME ZONE :'zone';
CREATE TEMP TABLE expected ON COMMIT DROP AS
WITH plan(stage,workers,steps) AS (VALUES __PLAN__),
slots AS (
  SELECT p.stage, a, n, (a+n)%2=1 AS paying,
    ('019b4a00-2e34-7000-a002-'||lpad((p.stage*1000000+a*1000+n)::text,12,'0'))::uuid AS op
  FROM plan p CROSS JOIN LATERAL generate_series(0,p.workers-1) actor(a)
              CROSS JOIN LATERAL generate_series(1,p.steps) rounds(n)
)
SELECT op,stage,u.id AS actor,CASE WHEN paying THEN 'payment' ELSE 'receive' END AS kind,
   (CASE WHEN paying THEN 100 ELSE 110 END)+a+n::numeric/100 AS gross,
   45.12+a AS cash,(CASE WHEN paying THEN 54.88 ELSE 64.88 END)+n::numeric/100 AS bank
FROM slots LEFT JOIN platform.users u ON u.primary_email='money-load-'||a||'@example.invalid';

CREATE TEMP TABLE checked ON COMMIT DROP AS
WITH actual AS (
 SELECT a.voucher_operation_id AS op, a.voucher_kind AS kind, a.prepared_by_id AS actor,
   a.id AS auth, w.id AS workflow, w.status, w.posted_journal_id, j.id AS journal, j.journal_number,
   j.tenant_id, j.company_id, j.source_document_type, j.source_document_id, j.posted_by_id, j.base_currency,j.accounting_date,
   (SELECT count(*)=1 FROM integration.outbox_events o WHERE o.journal_id=j.id AND o.event_type='accounting.journal.posted.v1'
     AND o.company_id=j.company_id AND o.tenant_id=j.tenant_id) AS emitted,
   (SELECT count(*)=4 AND count(DISTINCT action)=4 FROM audit.journal_workflow_events h
    WHERE h.workflow_id=w.id AND h.actor_id=a.prepared_by_id AND h.company_id=j.company_id AND h.tenant_id=j.tenant_id
    AND h.action IN ('create','submit','policy_authorized','post')) AS audited,
   f.*
 FROM accounting.posting_authorizations a
 LEFT JOIN accounting.journal_workflows w ON w.authorization_id=a.id AND w.company_id=a.company_id AND w.tenant_id=a.tenant_id
 LEFT JOIN accounting.journal_entries j ON j.authorization_id=a.id AND j.company_id=a.company_id AND j.tenant_id=a.tenant_id
 LEFT JOIN LATERAL (
    SELECT count(*) AS lines,sum(base_debit) AS dr,sum(base_credit) AS cr,
      bool_and(l.transaction_currency=:'currency' AND l.transaction_amount=l.base_debit+l.base_credit) AS currency_ok,
      sum(base_debit-base_credit) FILTER(WHERE ac.code='1011') AS cash_delta,
      sum(base_debit-base_credit) FILTER(WHERE ac.code='1111') AS bank_delta,
      sum(base_debit) FILTER(WHERE ac.code='5111') AS expenses,
      sum(base_credit) FILTER(WHERE ac.code='4111') AS income
    FROM accounting.journal_lines l JOIN accounting.accounts ac ON ac.id=l.account_id AND ac.company_id=l.company_id
    WHERE l.journal_id=j.id AND l.tenant_id=j.tenant_id AND l.company_id=j.company_id
 ) f ON true
 WHERE a.voucher_operation_id::text LIKE '019b4a00-2e34-7000-a002-%'
)
SELECT coalesce(e.op,a.op) op,e.stage,a.actor,a.auth,a.kind,a.journal,a.journal_number,a.lines,a.dr,a.cr,a.cash_delta,a.bank_delta,
 (a.kind=e.kind AND a.status='posted' AND a.journal=a.posted_journal_id AND a.workflow::text=a.source_document_id
  AND a.actor=e.actor AND a.posted_by_id=e.actor AND a.tenant_id=:'tenant' AND a.company_id=:'company'
  AND a.source_document_type=e.kind||'_voucher' AND a.base_currency=:'currency' AND a.accounting_date=current_date
  AND a.lines=3 AND a.dr=e.gross AND a.cr=e.gross AND a.currency_ok AND a.audited AND a.emitted
  AND CASE WHEN e.kind='receive' THEN a.income=e.gross AND a.cash_delta=e.cash AND a.bank_delta=e.bank
      ELSE a.expenses=e.gross AND a.cash_delta=-e.cash AND a.bank_delta=-e.bank END) AS matched
FROM expected e FULL JOIN actual a USING(op);

SELECT json_build_object(
  'expected',(SELECT count(*) FROM expected),'missing',count(*) FILTER(WHERE auth IS NULL),
  'mismatch',count(*) FILTER(WHERE auth IS NOT NULL AND matched IS NOT TRUE),
  'actors',count(DISTINCT actor),'operations',count(DISTINCT op) FILTER(WHERE auth IS NOT NULL),
  'journals',count(DISTINCT journal),'uniqueNumbers',count(DISTINCT journal_number),
  'journalDelta',(SELECT count(*) FROM accounting.journal_entries)-:before_journals,
  'lineDelta',(SELECT count(*) FROM accounting.journal_lines)-:before_lines,
  'authorizationDelta',(SELECT count(*) FROM accounting.posting_authorizations)-:before_auth,
  'otherTickets',(SELECT count(*) FROM travel.ticket_documents)-:before_tickets,
  'balanced',coalesce(bool_and(dr=cr),false),'currency',:'currency',
  'payments',count(*) FILTER (WHERE kind='payment'),'receipts',count(*) FILTER (WHERE kind='receive'),
  'paymentValue',(sum(cr) FILTER(WHERE kind='payment'))::text,
  'receivedValue',(sum(dr) FILTER(WHERE kind='receive'))::text,
  'cashMovement',sum(cash_delta)::text,'bankMovement',sum(bank_delta)::text,
  'debits',sum(dr)::text,'credits',sum(cr)::text,
  'retryJournals',count(journal) FILTER(WHERE stage=3),
  'perStage',(select json_agg(summary order by stage) from (
    select stage,count(*) filter (where matched) as reconciled,
      count(*) filter(where auth is null) as missing,count(*) filter(where auth is not null and matched is not true) as wrong,
      count(*) filter(where matched and kind='payment') as payments,count(*) filter(where matched and kind='receive') as receipts,
      sum(cr)::text as credit,sum(dr)::text as debit from checked group by stage) summary),
  'absentOperations',(select coalesce(json_agg(right(op::text,7) order by op),'[]') from checked where auth is null)
) FROM checked;
COMMIT;
