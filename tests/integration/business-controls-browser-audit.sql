-- Read-only postconditions for tests/browser/business-controls-submit.mjs.
-- Run on the isolated qa27 fixture after both browser reviews.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
BEGIN
 IF current_setting('test.expense_rehearsal',true) IS DISTINCT FROM 'isolated'
    OR NOT EXISTS (SELECT FROM platform.companies WHERE legal_name LIKE 'QA agency %')
    OR EXISTS (SELECT FROM platform.users WHERE primary_email NOT LIKE 'qa-%@example.invalid')
 THEN RAISE EXCEPTION 'QA fixtures only'; END IF;
 IF (SELECT count(*) FROM accounting.journal_entries) <> 7
    OR (SELECT count(DISTINCT journal_id) FROM accounting.journal_lines) <> 7
    OR EXISTS (SELECT FROM accounting.journal_lines GROUP BY journal_id HAVING sum(base_debit) <> sum(base_credit))
    OR (SELECT sum(base_debit) FROM accounting.journal_lines) IS DISTINCT FROM 5500
 THEN RAISE EXCEPTION 'Unbalanced or unexpected posting'; END IF;
 IF (SELECT count(*) FROM audit.control_events WHERE area='daily-cash')<>4
    OR (SELECT count(*) FROM audit.control_events WHERE area='daily-cash' AND command->>'action'='approve'
          AND actor::text <> snapshot->>'maker')<>2
    OR (SELECT (snapshot->>'counted')::numeric-(snapshot->>'expected')::numeric FROM audit.control_events WHERE area='daily-cash' AND version=2) IS DISTINCT FROM -5
    OR (SELECT (snapshot->>'counted')::numeric FROM audit.control_events WHERE area='daily-cash' AND version=4) IS DISTINCT FROM 460
 THEN RAISE EXCEPTION 'Cash review mismatch'; END IF;
 IF (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.account_subtype='cash_in_hand') IS DISTINCT FROM 460
    OR (SELECT sum(l.base_debit-l.base_credit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.account_subtype='bank_account') IS DISTINCT FROM 360
    OR (SELECT sum(l.base_debit) FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id WHERE j.description='Receipt voucher') IS DISTINCT FROM 1000
 THEN RAISE EXCEPTION 'Settlement mismatch'; END IF;
 IF (SELECT count(*) FROM business.calendar_entries)<>3
    OR (SELECT count(*) FROM business.calendar_entries WHERE state='done')<>2
    OR (SELECT count(*) FROM business.calendar_entries WHERE state='cancelled')<>1
    OR (SELECT count(*) FROM audit.control_events e JOIN business.calendar_entries c ON c.id=e.task WHERE (e.command->>'action',c.state::text) IN (('follow','done'),('assign','done'),('service','cancelled'))) <> 3
 THEN RAISE EXCEPTION 'Calendar did not reconcile'; END IF;
 IF (SELECT count(DISTINCT kind) FROM assets.register_journals WHERE state='posted')<>3
    OR (SELECT sum(l.base_credit-l.base_debit) FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.code='4111' AND l.journal_id IN (SELECT id FROM accounting.journal_entries WHERE description LIKE '%dispose')) IS DISTINCT FROM 60
    OR EXISTS (SELECT FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE a.code IN ('1190','1261') GROUP BY a.id HAVING sum(l.base_debit-l.base_credit)<>0)
 THEN RAISE EXCEPTION 'Asset disposal mismatch'; END IF;
 IF (SELECT count(*) FROM finance.receipt_margin_links WHERE removed IS NULL)<>1
    OR (SELECT count(*) FROM finance.receipt_margin_links WHERE removed IS NOT NULL)<>1
    OR (SELECT sum(l.base_credit-l.base_debit) FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id WHERE j.description IN ('Ticket sale','QA bank charge') AND l.account_classification IN ('expense','income')) IS DISTINCT FROM -30
 THEN RAISE EXCEPTION 'Margin mismatch'; END IF;
END $$;
SELECT j.base_currency,j.journal_number,j.description,sum(l.base_debit) AS debits,sum(l.base_credit) AS credits
FROM accounting.journal_lines l JOIN accounting.journal_entries j ON j.id=l.journal_id GROUP BY 1,2,3 ORDER BY 2;
ROLLBACK;
