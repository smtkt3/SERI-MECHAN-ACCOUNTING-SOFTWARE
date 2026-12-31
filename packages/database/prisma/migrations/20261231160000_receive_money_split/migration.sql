-- ADR-064. No implicit activation, including on shared installations.
BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';
CREATE TABLE config.split_receipt_companies (
  tenant_id uuid NOT NULL, company_id uuid NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  authority_ref text NOT NULL CHECK (btrim(authority_ref)<>''),
  PRIMARY KEY (tenant_id,company_id),
  CONSTRAINT split_receipt_scope FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE config.split_receipt_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.split_receipt_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY split_receipt_owner ON config.split_receipt_companies TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY split_receipt_view ON config.split_receipt_companies FOR SELECT TO erp_app_runtime
  USING (accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON config.split_receipt_companies FROM PUBLIC,erp_app_runtime;
GRANT SELECT ON config.split_receipt_companies TO erp_app_runtime;

CREATE OR REPLACE FUNCTION accounting.guard_cash_voucher_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  lines jsonb := coalesce(NEW.draft->'lines','[]'::jsonb);
  voucher_kind text := NEW.draft->>'voucherKind';
  cash_side text;
  party_field text;
  opposite_party_field text;
BEGIN
  IF voucher_kind IS NULL OR voucher_kind NOT IN ('payment','receive') THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lines) AS l(item) WHERE item ?| ARRAY['payer','payee'])
      THEN RAISE EXCEPTION 'INVALID_WORKFLOW_DRAFT' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  cash_side := CASE voucher_kind WHEN 'receive' THEN 'debit' ELSE 'credit' END;
  party_field := CASE voucher_kind WHEN 'receive' THEN 'payer' ELSE 'payee' END;
  opposite_party_field := CASE voucher_kind WHEN 'receive' THEN 'payee' ELSE 'payer' END;
  IF NEW.draft->>'accountingDate' IS NULL OR NEW.draft->>'businessDate' IS DISTINCT FROM NEW.draft->>'accountingDate'
    OR NEW.draft->>'description' IS NULL OR NEW.draft ? 'branchId'
    OR jsonb_array_length(lines)<2
    OR NOT EXISTS (SELECT FROM jsonb_array_elements(lines) AS l(item) WHERE item->>'direction'=cash_side)
    OR EXISTS (
      SELECT FROM jsonb_array_elements(lines) AS l(item) WHERE item->>'direction'=cash_side
      GROUP BY (item->>'accountId')::uuid HAVING count(*)>1
    )
    OR ((SELECT count(*) FROM jsonb_array_elements(lines) AS l(item) WHERE item->>'direction'=cash_side)>1
      AND (voucher_kind<>'receive' OR NOT EXISTS (
        SELECT FROM config.split_receipt_companies s
        WHERE (s.tenant_id,s.company_id)=(NEW.tenant_id,NEW.company_id)
      )))
    OR EXISTS (SELECT FROM jsonb_array_elements(lines) AS l(item)
      WHERE NOT coalesce((item->>'amount')::numeric>0,false))
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(lines) AS l(item)
      WHERE item - ARRAY['accountId','direction','currency','amount','classification','description',party_field] <> '{}'::jsonb
        OR item ? opposite_party_field
        OR (item->>'direction'<>cash_side) IS DISTINCT FROM (item ? party_field)
    )
    OR (SELECT sum(CASE WHEN item->>'direction'='debit' THEN (item->>'amount')::numeric ELSE -(item->>'amount')::numeric END)
        FROM jsonb_array_elements(lines) AS l(item))<>0
  THEN RAISE EXCEPTION '%', CASE voucher_kind WHEN 'receive' THEN 'INVALID_RECEIVE_VOUCHER'
    ELSE 'INVALID_PAYMENT_VOUCHER' END USING ERRCODE='23514'; END IF;
  PERFORM accounting.assert_cash_voucher_accounts(NEW.tenant_id,NEW.company_id,lines,cash_side);
  RETURN NEW;
END $$;
COMMIT;
