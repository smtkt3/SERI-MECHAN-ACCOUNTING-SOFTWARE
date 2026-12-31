BEGIN;
SET LOCAL lock_timeout='5s';
-- The all-branches view is intentionally broader for reading. A revision
-- or statement voucher must keep the original operating scope for writes.
-- Return only the same-view decision, never a branch ID or bank details.
CREATE FUNCTION finance.bank_review_in_view(review_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT platform.current_scope_level()='company' AND platform.current_actor_id() IS NOT NULL
    AND platform.current_tenant_id() IS NOT NULL AND platform.current_company_id() IS NOT NULL
    AND (SELECT b.branch_id FROM platform.record_branches b
      WHERE (b.tenant_id,b.company_id,b.family,b.record_id)=
        (platform.current_tenant_id(),platform.current_company_id(),'bank',review_key))
      IS NOT DISTINCT FROM platform.operating_branch()
$fn$;
REVOKE ALL ON FUNCTION finance.bank_review_in_view(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.bank_review_in_view(uuid) TO erp_app_runtime;

CREATE FUNCTION finance.check_bank_review_branch() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  -- This runs as the writer, so the previous revision must also pass RLS.
  IF NOT EXISTS (
    SELECT FROM finance.bank_review_revisions r
    WHERE (r.tenant_id,r.company_id,r.account_id,r.statement_hash,r.revision)=
      (NEW.tenant_id,NEW.company_id,NEW.account_id,NEW.statement_hash,NEW.revision-1)
      AND finance.bank_review_in_view(r.id)
  ) THEN RAISE EXCEPTION 'BANK_REVIEW_BRANCH_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION finance.check_bank_review_branch() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER bank_review_branch BEFORE INSERT ON finance.bank_review_revisions
  FOR EACH ROW WHEN (NEW.revision>1) EXECUTE FUNCTION finance.check_bank_review_branch();

-- The same guard checks voucher creation, edited drafts and final posting.
-- Fail closed if the expected financial gateway definition has changed.
DO $migration$
DECLARE
  definition text:=pg_get_functiondef('finance.check_statement_voucher()'::regprocedure);
  anchor text:=$old$WHERE s->>'rowHash'=row_key AND NOT EXISTS ($old$;
BEGIN
  IF array_length(string_to_array(definition,anchor),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected bank voucher guard definition';
  END IF;
  EXECUTE replace(definition,anchor,$new$WHERE s->>'rowHash'=row_key
      AND finance.bank_review_in_view(l.id)
      AND (SELECT b.branch_id FROM platform.record_branches b
        WHERE (b.tenant_id,b.company_id,b.family,b.record_id)=(t,c,'workflow',wf))
        IS NOT DISTINCT FROM platform.operating_branch()
      AND NOT EXISTS ($new$);
END
$migration$;
COMMIT;
