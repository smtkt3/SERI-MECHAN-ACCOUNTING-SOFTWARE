BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE finance.bank_review_revisions
  ADD CONSTRAINT uq_bank_review_owner UNIQUE (tenant_id, company_id, id);

-- The original immutable review holds the identity, actor, statement and ledger version.
-- Account and branch visibility are inherited from that exact parent revision.
CREATE TABLE finance.bank_review_controls (
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  review_id uuid NOT NULL,
  evidence jsonb NOT NULL,
  PRIMARY KEY (tenant_id, company_id, review_id),
  CONSTRAINT fk_bank_review_control FOREIGN KEY (tenant_id, company_id, review_id)
    REFERENCES finance.bank_review_revisions(tenant_id, company_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE finance.bank_review_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.bank_review_controls FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.bank_review_controls FROM PUBLIC, erp_app_runtime;
GRANT SELECT, INSERT ON finance.bank_review_controls TO erp_app_runtime;
CREATE POLICY bank_control_visibility ON finance.bank_review_controls FOR SELECT TO erp_app_runtime
  USING (EXISTS (SELECT FROM finance.bank_review_revisions r
    WHERE (r.tenant_id,r.company_id,r.id)=(bank_review_controls.tenant_id,bank_review_controls.company_id,review_id)));
CREATE POLICY bank_control_append ON finance.bank_review_controls FOR INSERT TO erp_app_runtime
  WITH CHECK (EXISTS (SELECT FROM finance.bank_review_revisions r
    WHERE (r.tenant_id,r.company_id,r.id)=(bank_review_controls.tenant_id,bank_review_controls.company_id,review_id)
      AND r.prepared_by=platform.current_actor_id() AND r.xmin=pg_current_xact_id()::text::xid));

-- Compute from scoped journal lines in the same posting-calendar lock as the review.
-- Never trust a client-supplied balance, difference or completion flag for the book.
CREATE FUNCTION finance.bank_review_control_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  r finance.bank_review_revisions%ROWTYPE;
  input jsonb;
  ledger_open numeric;
  ledger_close numeric;
  bank_delta numeric;
  bank_open_amount numeric;
  gl_open_amount numeric;
  bank_unmatched bigint;
  gl_unmatched bigint;
  statement_diff numeric;
  adjusted_diff numeric;
  valid boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Bank statement controls are immutable' USING ERRCODE='55000';
  END IF;
  SELECT * INTO STRICT r FROM finance.bank_review_revisions
    WHERE (tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,NEW.review_id)
      AND prepared_by=platform.current_actor_id() AND xmin=pg_current_xact_id()::text::xid;
  input := NEW.evidence;
  IF jsonb_typeof(input->'rows') IS DISTINCT FROM 'array'
    OR jsonb_array_length(input->'rows') NOT BETWEEN 1 AND 2000
    OR jsonb_typeof(input->'note') IS DISTINCT FROM 'string' OR length(input->>'note')>500
    OR jsonb_typeof(input->'opening') IS DISTINCT FROM 'string'
    OR jsonb_typeof(input->'closing') IS DISTINCT FROM 'string'
    OR (input - ARRAY['opening','closing','rows','note']) <> '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid bank control evidence' USING ERRCODE='23514'; END IF;

  WITH statement_rows AS (
    SELECT s->>'rowHash' AS hash,(s->>'date')::date AS day,(s->>'amount')::numeric AS amount,
      s - ARRAY['rowHash','date','amount'] AS extra FROM jsonb_array_elements(input->'rows') s
  ), matched AS (
    SELECT m->>'rowHash' AS hash,(m->>'date')::date AS day,(m->>'amount')::numeric AS amount
    FROM jsonb_array_elements(r.matches) m
  )
  SELECT count(DISTINCT s.hash)=jsonb_array_length(input->'rows')
      AND count(m.hash)=jsonb_array_length(r.matches)
      AND count(*)=jsonb_array_length(input->'rows')
      AND count(*) FILTER (WHERE s.amount<>0 AND s.day BETWEEN r.start_date AND r.end_date
        AND s.hash ~ '^[0-9a-f]{64}$' AND s.extra='{}'::jsonb)=count(*),
    sum(s.amount), coalesce(sum(s.amount) FILTER (WHERE m.hash IS NULL),0),
    count(*) FILTER (WHERE m.hash IS NULL)
    INTO valid,bank_delta,bank_open_amount,bank_unmatched
  FROM statement_rows s LEFT JOIN matched m USING (hash,day,amount);
  IF valid IS NOT TRUE THEN
    RAISE EXCEPTION 'Statement rows and match evidence disagree' USING ERRCODE='23514';
  END IF;

  WITH confirmed AS (
    SELECT line_id::uuid AS id FROM jsonb_array_elements(r.matches) m
      CROSS JOIN LATERAL jsonb_array_elements_text(m->'lineIds') line_id
  ), movements AS (
    SELECT l.id,j.accounting_date AS day,
      CASE WHEN l.direction='debit' THEN l.transaction_amount ELSE -l.transaction_amount END AS amount
    FROM accounting.journal_lines l JOIN accounting.journal_entries j
      ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
    WHERE (l.tenant_id,l.company_id,l.account_id)=(r.tenant_id,r.company_id,r.account_id)
      AND l.transaction_currency=r.currency AND j.accounting_date<=r.end_date
  )
  SELECT coalesce(sum(x.amount) FILTER (WHERE x.day<r.start_date),0),coalesce(sum(x.amount),0),
    coalesce(sum(x.amount) FILTER (WHERE x.day>=r.start_date AND c.id IS NULL),0),
    count(*) FILTER (WHERE x.day>=r.start_date AND c.id IS NULL),
    count(c.id) FILTER (WHERE x.day>=r.start_date)=(SELECT count(*) FROM confirmed)
    INTO ledger_open,ledger_close,gl_open_amount,gl_unmatched,valid
  FROM movements x LEFT JOIN confirmed c ON x.id=c.id;
  IF valid IS NOT TRUE THEN
    RAISE EXCEPTION 'Matched ledger entries unavailable' USING ERRCODE='23514';
  END IF;

  statement_diff := (input->>'opening')::numeric + bank_delta - (input->>'closing')::numeric;
  adjusted_diff := (input->>'closing')::numeric + gl_open_amount - bank_open_amount - ledger_close;
  NEW.evidence := input || jsonb_build_object(
    'ledgerOpening',ledger_open::text,'ledgerClosing',ledger_close::text,
    'statementDifference',statement_diff::text,'adjustedDifference',adjusted_diff::text,
    'state',CASE WHEN statement_diff=0 AND adjusted_diff=0 AND gl_unmatched=0 AND bank_unmatched=0
      THEN 'reconciled' ELSE 'partial' END);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION finance.bank_review_control_evidence() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER bank_review_evidence BEFORE INSERT OR UPDATE OR DELETE ON finance.bank_review_controls
  FOR EACH ROW EXECUTE FUNCTION finance.bank_review_control_evidence();
COMMIT;
