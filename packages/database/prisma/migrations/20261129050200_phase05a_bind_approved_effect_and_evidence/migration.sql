BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE accounting.posting_authorizations
  ADD COLUMN effect_hash varchar(64),
  ADD CONSTRAINT ck_journal_approval_effect_hash CHECK (effect_hash ~ '^[a-f0-9]{64}$');

-- Pre-05A receipts may remain as historical evidence. Only a bound receipt can
-- authorise a new journal. The digest omits generated identities and numbering.
CREATE FUNCTION accounting.journal_effect_hash(t uuid, c uuid, journal uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'branchId', j.branch_id, 'reversesId', j.reverses_id,
    'accountingDate', to_char(j.accounting_date, 'YYYY-MM-DD'),
    'financialYearId', j.financial_year_id, 'periodId', j.period_id, 'policyVersionId', j.policy_version_id,
    'baseCurrency', j.base_currency, 'baseMinorUnits', j.base_minor_units, 'roundingMode', j.rounding_mode,
    'lines', (
      SELECT jsonb_agg((to_jsonb(l) - ARRAY['id','tenant_id','company_id','journal_id','rate_date'])
        || jsonb_build_object('rate_date', to_char(l.rate_date, 'YYYY-MM-DD')) ORDER BY l.line_number)
      FROM accounting.journal_lines l
      WHERE (l.tenant_id, l.company_id, l.journal_id) = (t,c,journal)
    )
  )::text, 'UTF8')), 'hex')
  FROM accounting.journal_entries j WHERE (j.tenant_id, j.company_id, j.id) = (t,c,journal)
$$;
REVOKE ALL ON FUNCTION accounting.journal_effect_hash(uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION accounting.check_committed_journal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  n integer;
  max_sequence integer;
  debits numeric;
  credits numeric;
  expected_event text := CASE WHEN NEW.reverses_id IS NULL THEN 'accounting.journal.posted.v1'
    ELSE 'accounting.journal.reversed.v1' END;
  expected_payload jsonb := jsonb_strip_nulls(jsonb_build_object(
    'journalId', NEW.id, 'reversesId', NEW.reverses_id));
  approved_effect text;
BEGIN
  SELECT count(*), max(line_number), sum(base_debit), sum(base_credit)
    INTO n, max_sequence, debits, credits
    FROM accounting.journal_lines
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id);
  IF n < 2 OR max_sequence <> n OR debits <> credits OR debits <= 0 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit.financial_posting_events
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id))
    OR NOT EXISTS (SELECT 1 FROM integration.outbox_events
    WHERE (tenant_id, company_id, journal_id) = (NEW.tenant_id, NEW.company_id, NEW.id)) THEN
    RAISE EXCEPTION 'JOURNAL_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM audit.financial_posting_events e
    WHERE (e.tenant_id,e.company_id,e.journal_id) = (NEW.tenant_id,NEW.company_id,NEW.id)
      AND (e.event_type,e.occurred_at,e.correlation_id,e.causation_id,e.actor_id,e.request_hash,e.authorization_id,e.reason)
          IS NOT DISTINCT FROM (expected_event,NEW.posted_at,NEW.correlation_id,NEW.causation_id,NEW.posted_by_id,
                                NEW.request_hash,NEW.authorization_id,NEW.reversal_reason)
  ) OR NOT EXISTS (
    SELECT 1 FROM integration.outbox_events e
    WHERE (e.tenant_id,e.company_id,e.journal_id) = (NEW.tenant_id,NEW.company_id,NEW.id)
      AND (e.event_type,e.schema_version,e.occurred_at,e.correlation_id,e.causation_id,e.payload,e.payload_hash)
          IS NOT DISTINCT FROM (expected_event,1,NEW.posted_at,NEW.correlation_id,NEW.causation_id,expected_payload,
                                encode(sha256(convert_to(expected_payload::text,'UTF8')),'hex'))
  ) THEN
    RAISE EXCEPTION 'JOURNAL_EVIDENCE_MISMATCH' USING ERRCODE = '23514';
  END IF;

  SELECT a.effect_hash INTO approved_effect
  FROM accounting.posting_authorizations a
  WHERE (a.tenant_id,a.company_id,a.id) = (NEW.tenant_id,NEW.company_id,NEW.authorization_id)
    AND a.request_hash=NEW.request_hash AND a.prepared_by_id=NEW.posted_by_id
    AND a.approved_at<=NEW.posted_at AND (a.expires_at IS NULL OR a.expires_at>NEW.posted_at);
  IF approved_effect IS NULL
    OR approved_effect IS DISTINCT FROM accounting.journal_effect_hash(NEW.tenant_id, NEW.company_id, NEW.id) THEN
    RAISE EXCEPTION 'POSTING_APPROVAL_EFFECT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION accounting.check_committed_journal() FROM PUBLIC;

COMMIT;
