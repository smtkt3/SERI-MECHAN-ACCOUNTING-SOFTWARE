BEGIN;
SET LOCAL lock_timeout='5s';
-- A link is written only when the existing workflow posts successfully. The
-- immutable journal remains entirely under the existing posting gateway.
CREATE TABLE finance.bank_statement_vouchers (
  tenant_id uuid NOT NULL, company_id uuid NOT NULL, workflow_id uuid NOT NULL,
  review_id uuid NOT NULL, token varchar(108) NOT NULL, attempt integer NOT NULL CHECK(attempt>0),
  PRIMARY KEY(tenant_id,company_id,workflow_id),
  CONSTRAINT bank_statement_voucher_once UNIQUE(tenant_id,company_id,token,attempt),
  CONSTRAINT bank_voucher_workflow FOREIGN KEY(tenant_id,company_id,workflow_id)
    REFERENCES accounting.journal_workflows(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT bank_voucher_review FOREIGN KEY(tenant_id,company_id,review_id)
    REFERENCES finance.bank_review_controls(tenant_id,company_id,review_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE finance.bank_statement_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.bank_statement_vouchers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON finance.bank_statement_vouchers FROM PUBLIC,erp_app_runtime;
-- Existing journal commands run as erp_migrator with forced RLS. Allow only
-- trigger reads within scoped financial commands. The parent bank review
-- already has restrictive operating-branch RLS.
CREATE POLICY bank_voucher_review_read ON finance.bank_review_revisions FOR SELECT TO erp_migrator
  USING (pg_trigger_depth()>0 AND platform.current_scope_level()='company'
    AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL);
CREATE POLICY bank_voucher_control_read ON finance.bank_review_controls FOR SELECT TO erp_migrator
  USING (pg_trigger_depth()>0 AND EXISTS (SELECT FROM finance.bank_review_revisions r
    WHERE (r.tenant_id,r.company_id,r.id)=(bank_review_controls.tenant_id,bank_review_controls.company_id,review_id)));
CREATE POLICY bank_voucher_link_read ON finance.bank_statement_vouchers FOR SELECT TO erp_migrator
  USING (pg_trigger_depth()>0 AND EXISTS (SELECT FROM accounting.journal_workflows w
    WHERE (w.tenant_id,w.company_id,w.id)=(bank_statement_vouchers.tenant_id,bank_statement_vouchers.company_id,workflow_id)));
CREATE POLICY bank_voucher_link_write ON finance.bank_statement_vouchers FOR INSERT TO erp_migrator
  WITH CHECK (pg_trigger_depth()>0 AND platform.current_scope_level()='company'
    AND tenant_id=platform.current_tenant_id() AND company_id=platform.current_company_id()
    AND platform.current_actor_id() IS NOT NULL AND EXISTS (SELECT FROM finance.bank_review_controls b
      WHERE (b.tenant_id,b.company_id,b.review_id)=(bank_statement_vouchers.tenant_id,bank_statement_vouchers.company_id,bank_statement_vouchers.review_id)));

CREATE FUNCTION finance.check_statement_voucher() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
<<voucher>>
DECLARE
  t uuid:=NEW.tenant_id; c uuid:=NEW.company_id; wf uuid; d jsonb; token text; previous_token text;
  pattern constant text:='\[BANK:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{64}\]';
  bank_id uuid; row_key text; evidence_id uuid; fee boolean; day date; amount numeric;
  currency text; prev integer; posted uuid; offset_kind text; direction text;
BEGIN
  IF TG_OP='INSERT' THEN
    wf:=NEW.workflow_id;
    d:=NEW.draft;
    IF NEW.revision>1 THEN
      SELECT substring(r.draft->>'description' FROM pattern) INTO previous_token
        FROM accounting.journal_workflow_revisions r
        WHERE (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(t,c,wf,NEW.revision-1);
    END IF;
  ELSE
    wf:=NEW.id;
    SELECT r.draft INTO STRICT d FROM accounting.journal_workflow_revisions r
      WHERE (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(t,c,wf,NEW.revision);
  END IF;
  token:=substring(d->>'description' FROM pattern);
  IF previous_token IS NOT NULL AND previous_token IS DISTINCT FROM token THEN
    RAISE EXCEPTION 'BANK_VOUCHER_LINK_CHANGED' USING ERRCODE='23514';
  END IF;
  IF token IS NULL THEN RETURN NEW; END IF;
  IF regexp_count(d->>'description',pattern)<>1 OR jsonb_array_length(d->'lines') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'BANK_VOUCHER_INVALID' USING ERRCODE='23514';
  END IF;
  bank_id:=split_part(token,':',2)::uuid;
  row_key:=left(split_part(token,':',3),64);
  PERFORM pg_advisory_xact_lock(hashtextextended('bank-statement:'||t||':'||c||':'||token,0));

  SELECT v.attempt,w.posted_journal_id INTO prev,posted
    FROM finance.bank_statement_vouchers v JOIN accounting.journal_workflows w
      ON (w.tenant_id,w.company_id,w.id)=(v.tenant_id,v.company_id,v.workflow_id)
    WHERE (v.tenant_id,v.company_id,v.token)=(t,c,voucher.token) ORDER BY v.attempt DESC LIMIT 1;
  IF prev IS NOT NULL AND NOT EXISTS (SELECT FROM accounting.journal_entries j
    WHERE (j.tenant_id,j.company_id,j.reverses_id)=(t,c,posted)) THEN
    RAISE EXCEPTION 'BANK_VOUCHER_ALREADY_POSTED' USING ERRCODE='23514';
  END IF;

  WITH latest AS MATERIALIZED (
    SELECT DISTINCT ON (statement_hash) id,bank_review_revisions.currency,matches,recorded_at
      FROM finance.bank_review_revisions WHERE (tenant_id,company_id,account_id)=(t,c,bank_id)
      ORDER BY statement_hash,revision DESC
  )
  SELECT l.id,l.currency,(s->>'date')::date,(s->>'amount')::numeric
    INTO evidence_id,currency,day,amount
    FROM latest l JOIN finance.bank_review_controls b ON (b.tenant_id,b.company_id,b.review_id)=(t,c,l.id)
    CROSS JOIN LATERAL jsonb_array_elements(b.evidence->'rows') s
    WHERE s->>'rowHash'=row_key AND NOT EXISTS (
      SELECT FROM latest current_review,jsonb_array_elements(current_review.matches) m
      WHERE m->>'rowHash'=row_key)
    ORDER BY l.recorded_at DESC,l.id LIMIT 1;
  IF evidence_id IS NULL THEN RAISE EXCEPTION 'BANK_VOUCHER_ROW_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  fee:=amount<0;
  direction:=CASE WHEN fee THEN 'credit' ELSE 'debit' END;
  offset_kind:=CASE WHEN fee THEN 'expense' ELSE 'income' END;
  IF d->>'voucherKind' IS DISTINCT FROM (CASE WHEN fee THEN 'payment' ELSE 'receive' END)
    OR (d->>'accountingDate')::date IS DISTINCT FROM day
    OR (SELECT count(*) FROM jsonb_array_elements(d->'lines') x
      JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,(x->>'accountId')::uuid)
      WHERE x->>'currency'=currency AND (x->>'amount')::numeric=abs(amount)
        AND a.is_posting_account AND NOT a.is_control_account AND
        ((a.id=bank_id AND a.account_subtype='bank_account' AND x->>'direction'=direction)
          OR (a.id<>bank_id AND a.classification::text=offset_kind AND x->>'direction'<>direction)))<>2
  THEN RAISE EXCEPTION 'BANK_VOUCHER_DETAILS_MISMATCH' USING ERRCODE='23514'; END IF;

  IF TG_OP='UPDATE' THEN
    BEGIN
      INSERT INTO finance.bank_statement_vouchers(tenant_id,company_id,workflow_id,review_id,token,attempt)
        VALUES(t,c,wf,evidence_id,token,coalesce(prev,0)+1);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'BANK_VOUCHER_ALREADY_POSTED' USING ERRCODE='23514';
    END;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION finance.check_statement_voucher() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER bank_voucher_draft AFTER INSERT ON accounting.journal_workflow_revisions
  FOR EACH ROW EXECUTE FUNCTION finance.check_statement_voucher();
CREATE TRIGGER bank_voucher_post AFTER UPDATE OF status ON accounting.journal_workflows
  FOR EACH ROW WHEN (NEW.status='posted' AND OLD.status<>'posted' AND NEW.kind='post')
  EXECUTE FUNCTION finance.check_statement_voucher();
COMMIT;
