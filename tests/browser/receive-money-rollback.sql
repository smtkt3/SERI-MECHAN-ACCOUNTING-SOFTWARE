-- Disposable PostgreSQL restores only, using local synthetic identities.
-- Provide tenant and company as psql variables. No changes survive the rollback.
\set ON_ERROR_STOP on
SELECT current_database() IN ('sm_qa_money30_my','sm_qa_money30_bd') AS disposable \gset
\if :disposable
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_scope_level='company';
SELECT ext.subject AS demo_subject,ra.user_id AS actor FROM platform.role_assignments ra JOIN platform.roles ro ON ro.id=ra.role_id JOIN platform.external_identities ext ON ext.user_id=ra.user_id
 WHERE ra.tenant_id=:'tenant' AND ra.scope_level='tenant' AND ro.code in ('bd_workspace_administrator','workspace_demo_administrator') AND ra.status='active' AND ext.status='active' LIMIT 1 \gset
SET LOCAL app.current_actor_id=:'actor';
SELECT set_config('qa.test_subject',:'demo_subject',true) as unused \gset
SELECT jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
 'accountingDate',current_date,'businessDate',current_date,'description','Synthetic split test','voucherKind','receive','lines',
 jsonb_agg(jsonb_build_object('accountId',a.id,'currency',c.base_currency,'classification',a.classification::text,
 'amount',case a.code when '1011' then '45.1200' when '1111' then '54.8800' else '100.0000' end,
 'direction',case when a.code='4111' then 'credit' else 'debit' end) ||
 (case when a.code='4111' then '{"payer":"Demo payer"}'::jsonb else '{"description":"Split evidence"}'::jsonb end)
 order by a.code)))::text as payload
FROM accounting.accounts a JOIN platform.companies c ON c.id=a.company_id AND c.tenant_id=a.tenant_id
WHERE a.company_id=:'company' AND a.code IN ('1011','1111','4111') \gset
SELECT set_config('qa.test_payload',:'payload',true) as unused \gset
SAVEPOINT disabled;
DELETE FROM config.split_receipt_companies WHERE company_id=platform.current_company_id();
SET LOCAL ROLE erp_app_runtime;
DO $$
BEGIN
  PERFORM accounting.submit_confirmed_voucher(current_setting('qa.test_subject'),'aal2','receive-rehearsal-disabled',current_setting('qa.test_payload')::jsonb);
  RAISE EXCEPTION 'unexpected split outside approved scope';
EXCEPTION WHEN check_violation THEN
 IF SQLERRM <> 'INVALID_RECEIVE_VOUCHER' THEN RAISE; END IF;
END $$;
ROLLBACK TO disabled;
SET LOCAL ROLE erp_app_runtime;
DO $$
DECLARE
 cmd jsonb:=current_setting('qa.test_payload')::jsonb;
 sub text:=current_setting('qa.test_subject');
 first_result jsonb; again jsonb; test jsonb; failed boolean;
BEGIN
 FOREACH test IN ARRAY ARRAY[
   jsonb_set(cmd,'{draft,lines,1,accountId}',cmd#>'{draft,lines,0,accountId}'),
   jsonb_set(cmd,'{draft,lines,1,amount}','"70.00"'),
   jsonb_set(cmd,'{draft,lines,1,accountId}',cmd#>'{draft,lines,2,accountId}')
 ] LOOP
   failed:=false;
   BEGIN
    PERFORM accounting.submit_confirmed_voucher(sub,'aal2','receive-rehearsal-negative',test);
   EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT IN ('INVALID_RECEIVE_VOUCHER','RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE') THEN RAISE; END IF;
    RAISE NOTICE 'Rejected %',SQLERRM; failed:=true;
   END;
   IF NOT failed THEN RAISE EXCEPTION 'invalid split accepted'; END IF;
 END LOOP;
 first_result:=accounting.submit_confirmed_voucher(sub,'aal2','receive-rehearsal',cmd)->'result';
 again:=accounting.submit_confirmed_voucher(sub,'aal2','receive-rehearsal-replay',cmd)->'result';
 IF first_result IS DISTINCT FROM again OR first_result->>'journalId' IS NULL THEN RAISE EXCEPTION 'one operation must produce one voucher'; END IF;
 PERFORM set_config('qa.test_journal',first_result->>'journalId',true);
END $$;
RESET ROLE;
DO $$
DECLARE j uuid:=current_setting('qa.test_journal')::uuid;
BEGIN
 IF NOT EXISTS (SELECT FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id
  WHERE l.journal_id=j AND l.company_id=platform.current_company_id()
  HAVING count(*)=3 AND sum(base_debit)=100 AND sum(base_credit)=100
  AND sum(base_debit) FILTER (WHERE a.code='1011')=45.120 AND sum(base_debit) FILTER (WHERE a.code='1111')=54.880
  AND sum(base_credit) FILTER (WHERE a.code='4111')=100)
 THEN RAISE EXCEPTION 'Ledger mismatch'; END IF;
 IF (SELECT count(*) FROM accounting.journal_workflows WHERE posted_journal_id=j)<>1 THEN RAISE EXCEPTION 'wrong voucher count'; END IF;
 IF NOT EXISTS (
    SELECT FROM accounting.journal_workflows w
    JOIN accounting.journal_workflow_revisions r ON r.workflow_id=w.id AND r.revision=w.revision
    CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') l(line)
    JOIN accounting.accounts a ON a.id=(line->>'accountId')::uuid
    WHERE w.posted_journal_id=j AND r.draft->'lines' @> jsonb_build_array(jsonb_build_object('direction','debit','accountId',
      (SELECT id FROM accounting.accounts WHERE company_id=w.company_id AND code='1111')))
    GROUP BY w.id
    HAVING sum((line->>'amount')::numeric(20,4)) FILTER (WHERE line->>'direction'='debit')=100
      AND string_agg(DISTINCT a.code, ', ' ORDER BY a.code) FILTER (WHERE line->>'direction'='debit')='1011, 1111'
 ) THEN RAISE EXCEPTION 'receipt register mismatch'; END IF;
END $$;
SELECT transaction_currency, count(*), sum(base_debit),sum(base_credit) FROM accounting.journal_lines WHERE journal_id=current_setting('qa.test_journal')::uuid group by transaction_currency;
ROLLBACK;
\else
\echo 'Refusing to test outside a disposable local copy'
\quit 1
\endif
