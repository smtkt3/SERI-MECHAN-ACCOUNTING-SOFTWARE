-- Executed by banking-overview.mjs --controls within its guarded rollback.
SELECT pg_temp.must(:'expected'::int=1,'fixture requires a single bank line on the chosen day');
SELECT coalesce(sum(CASE WHEN l.direction='debit' THEN l.transaction_amount ELSE -l.transaction_amount END),0)::text AS opening
FROM accounting.journal_lines l JOIN accounting.journal_entries j
  ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
WHERE (l.tenant_id,l.company_id,l.account_id)=(:'t',:'c',:'bank') AND j.accounting_date<:'day'::date
  AND l.transaction_currency=:'currency' \gset
SELECT (:'opening'::numeric+:'amount'::numeric)::text AS closing \gset
SELECT id AS rid, jsonb_build_object('opening',:'opening','closing',:'closing','note','',
  'rows',jsonb_build_array((matches->0)-'lineIds')) AS proof
FROM finance.bank_review_revisions WHERE statement_hash=repeat('a',64) AND revision=1 AND account_id=:'bank' \gset

CREATE FUNCTION pg_temp.invalid_evidence(rid uuid,proof jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO finance.bank_review_controls VALUES (platform.current_tenant_id(),platform.current_company_id(),rid,proof);
  RAISE EXCEPTION 'invalid match accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
SELECT pg_temp.invalid_evidence(:'rid',jsonb_set(:'proof'::jsonb,'{rows,0,amount}',to_jsonb((:'amount'::numeric+1)::text)));
SELECT pg_temp.invalid_evidence(:'rid',jsonb_set(:'proof'::jsonb,'{rows,0,date}',to_jsonb(:'tomorrow'::text)));
SELECT pg_temp.invalid_evidence(:'rid',jsonb_set(:'proof'::jsonb,'{rows,0,rowHash}',to_jsonb(repeat('c',64))));
SELECT pg_temp.invalid_evidence(:'rid',:'proof'::jsonb||'{"state":"reconciled"}'::jsonb);
INSERT INTO finance.bank_review_controls VALUES (:'t',:'c',:'rid',:'proof');
SELECT pg_temp.must((SELECT evidence->>'state'='reconciled'
  AND (evidence->>'ledgerOpening')::numeric=:'opening'::numeric
  AND (evidence->>'ledgerClosing')::numeric=:'closing'::numeric
  AND (evidence->>'statementDifference')::numeric=0
  AND (evidence->>'adjustedDifference')::numeric=0
  FROM finance.bank_review_controls WHERE review_id=:'rid'), 'exact match and opening balance');
SELECT pg_temp.must(NOT has_table_privilege(current_user,'finance.bank_review_controls','UPDATE,DELETE'),
 'no runtime changes');
SET LOCAL app.current_company_id='00000000-0000-4000-8000-000000000001';
SELECT pg_temp.must(NOT EXISTS(SELECT FROM finance.bank_review_controls WHERE review_id=:'rid'), 'company isolation');
SET LOCAL app.current_company_id=:'c';

-- A tie in arithmetic alone cannot sign off unconfirmed movements.
INSERT INTO finance.bank_review_revisions
  (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
VALUES (gen_random_uuid(),:'t',:'c',:'bank',repeat('a',64),:'day',:'day',:'currency',:'version',3,'[]',:'actor')
RETURNING id AS rid \gset
INSERT INTO finance.bank_review_controls VALUES (:'t',:'c',:'rid',:'proof');
SELECT pg_temp.must((SELECT evidence->>'state'='partial' AND (evidence->>'adjustedDifference')::numeric=0
  AND (evidence->>'statementDifference')::numeric=0 FROM finance.bank_review_controls WHERE review_id=:'rid'),
  'unmatched rows remain partial');
INSERT INTO finance.bank_review_revisions
  (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
VALUES (gen_random_uuid(),:'t',:'c',:'bank',repeat('a',64),:'day',:'day',:'currency',:'version',4,'[]',:'actor')
RETURNING id AS rid \gset
INSERT INTO finance.bank_review_controls VALUES (:'t',:'c',:'rid',
  jsonb_set(:'proof'::jsonb,'{closing}',to_jsonb((:'closing'::numeric+0.0001)::text)));
SELECT pg_temp.must((SELECT evidence->>'state'='partial' AND (evidence->>'adjustedDifference')::numeric=0.0001
  AND (evidence->>'statementDifference')::numeric=-0.0001 FROM finance.bank_review_controls WHERE review_id=:'rid'),
  'precise statement and adjusted differences');
