BEGIN;

-- A refund officer reviews refund terms only. Independently bind the approved version to
-- its prior financial basis, including unrecognised keys in the enterprise policy JSON.
CREATE FUNCTION config.check_refund_approval_basis() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  basis config.accounting_policy_versions%ROWTYPE;
  terms jsonb := NEW.policy_payload->'ticketRefundV1';
BEGIN
  IF NEW.status='approved' AND OLD.status='pending_approval'
      AND terms->>'settingsSubmissionVersion'=NEW.policy_version::text
      AND terms ? 'settingsBasePolicyId' THEN
    SELECT * INTO basis FROM config.accounting_policy_versions
      WHERE tenant_id=NEW.tenant_id AND company_id=NEW.company_id AND profile_id=NEW.profile_id
        AND id=(terms->>'settingsBasePolicyId')::uuid AND status IN ('approved','superseded')
        AND policy_version<NEW.policy_version;
    IF NOT FOUND OR
      ROW(NEW.accounting_framework, NEW.base_currency_code, NEW.reporting_currency_code,
          NEW.monetary_rounding_mode, NEW.fx_rate_policy, NEW.principal_vs_agent_policy, NEW.policy_payload-'ticketRefundV1')
      IS DISTINCT FROM
      ROW(basis.accounting_framework, basis.base_currency_code, basis.reporting_currency_code,
          basis.monetary_rounding_mode, basis.fx_rate_policy, basis.principal_vs_agent_policy, basis.policy_payload-'ticketRefundV1')
    THEN RAISE EXCEPTION 'Refund approval requires the existing approved financial basis' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION config.check_refund_approval_basis() FROM PUBLIC;
CREATE TRIGGER refund_approval_basis BEFORE UPDATE OF status ON config.accounting_policy_versions
  FOR EACH ROW EXECUTE FUNCTION config.check_refund_approval_basis();
COMMIT;
