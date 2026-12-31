-- ADR-065. No implicit activation, including on shared installations.
BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';
CREATE TABLE config.split_payment_companies (
  tenant_id uuid NOT NULL, company_id uuid NOT NULL,
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  authority_ref text NOT NULL CHECK (btrim(authority_ref)<>''),
  PRIMARY KEY (tenant_id,company_id),
  CONSTRAINT split_payment_scope FOREIGN KEY (tenant_id,company_id)
    REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE config.split_payment_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.split_payment_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY split_payment_owner ON config.split_payment_companies TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY split_payment_view ON config.split_payment_companies FOR SELECT TO erp_app_runtime
  USING (accounting.journal_company_scope(tenant_id,company_id));
REVOKE ALL ON config.split_payment_companies FROM PUBLIC,erp_app_runtime;
GRANT SELECT ON config.split_payment_companies TO erp_app_runtime;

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
      AND NOT (CASE WHEN voucher_kind='receive' THEN EXISTS (
        SELECT FROM config.split_receipt_companies s
        WHERE (s.tenant_id,s.company_id)=(NEW.tenant_id,NEW.company_id)
      ) ELSE EXISTS (SELECT FROM config.split_payment_companies s
        WHERE (s.tenant_id,s.company_id)=(NEW.tenant_id,NEW.company_id)) END))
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

-- Preserve all prior branch, period, supplier control and approval checks. Fail on definition drift.
DO $change$
DECLARE f text:=replace(pg_get_functiondef('travel.ticket_prepare(travel.ticket_documents,jsonb)'::regprocedure),chr(13),'');
 single text:=$before$jsonb_array_length(draft->'payments') IS DISTINCT FROM 1$before$;
 lookup text:=$before$IF funding IS NULL THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;$before$;
 correction text:=$before$entries:=jsonb_build_array(travel.ticket_line('debit',w.currency,sale_total,'asset',jsonb_build_object('kind','account','accountId',funding)))||entries;$before$;
BEGIN
 IF strpos(f,single)=0 OR strpos(f,lookup)=0 OR strpos(f,correction)=0 THEN
   RAISE EXCEPTION 'Unexpected ticket preparation function';
 END IF;
 f:=replace(f,single,$after$
      (jsonb_array_length(draft->'payments') IS DISTINCT FROM 1 AND (
        NOT EXISTS (SELECT FROM config.split_payment_companies s WHERE (s.tenant_id,s.company_id)=(t,c))
        OR EXISTS (SELECT FROM jsonb_array_elements(draft->'payments') p
          WHERE coalesce(length(btrim(p->>'reference')),0) NOT BETWEEN 1 AND 120
            OR (p->>'valueDate')::date IS DISTINCT FROM (draft->>'businessDate')::date
            OR (p->>'amount')::numeric<>round((p->>'amount')::numeric,2))
        OR EXISTS (SELECT FROM jsonb_array_elements(draft->'payments') p GROUP BY (p->>'accountId')::uuid HAVING count(*)>1)
      ))$after$);
 f:=replace(f,lookup,$after$
    IF funding IS NULL AND (draft->>'mode' IS DISTINCT FROM 'full_remaining' OR NOT EXISTS (
      SELECT FROM accounting.journal_lines l JOIN config.ticketing_cash_accounts f
        ON (f.tenant_id,f.company_id,f.account_id)=(t,c,l.account_id)
        WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,original.journal_id)
        AND l.base_credit>0 AND l.account_classification='asset' AND f.effective_from<=record_day
        HAVING count(*)>1 AND count(*)=count(DISTINCT l.account_id) AND sum(l.base_credit)=original.amount
    )) THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;$after$);
 f:=replace(f,correction,$after$
    IF funding IS NULL THEN
      IF sale_total<>original.amount THEN RAISE EXCEPTION 'TICKET_CORRECTION_LIMIT' USING ERRCODE='23514'; END IF;
      SELECT jsonb_agg(travel.ticket_line('debit',w.currency,l.base_credit,'asset',
        jsonb_build_object('kind','account','accountId',l.account_id)) ORDER BY l.account_id)||entries
        INTO entries FROM accounting.journal_lines l
        WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,original.journal_id)
        AND l.base_credit>0 AND l.account_classification='asset';
    ELSE
      $after$||correction||' END IF;');
 EXECUTE f;
END $change$;

-- Reserve one expense exactly once. funding_id retains its primary account, all portions
-- are in the same revision. Allow a single expense marker, on the only debit.
DO $change$
DECLARE f text:=replace(pg_get_functiondef('business.expense_reserve()'::regprocedure),chr(13),'');
 marker text:=$before$jsonb_array_length(NEW.draft->'lines')<>2$before$;
 funding text:=$before$INTO STRICT funding FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='credit';$before$;
BEGIN
 IF strpos(f,marker)=0 OR strpos(f,funding)=0 THEN RAISE EXCEPTION 'Unexpected expense reservation function'; END IF;
 f:=replace(f,marker,$after$
 (SELECT count(*) FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='debit')<>1
 OR EXISTS(SELECT FROM jsonb_array_elements(NEW.draft->'lines') x
           WHERE x->>'direction'='credit' AND x->>'description' LIKE 'EXP/%')$after$);
 f:=replace(f,funding,$after$INTO STRICT funding FROM jsonb_array_elements(NEW.draft->'lines')
   WITH ORDINALITY AS parts(x,n) WHERE x->>'direction'='credit' ORDER BY n LIMIT 1;$after$);
 EXECUTE f;
END $change$;
COMMIT;
