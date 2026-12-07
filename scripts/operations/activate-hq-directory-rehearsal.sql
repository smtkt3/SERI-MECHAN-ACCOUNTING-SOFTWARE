-- ADR-028. Run once as the installation migrator on the approved hosted HQ database.
-- Repeated runs preserve the original deadline.
BEGIN;
SET LOCAL app.journal_gateway='on';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id='019b0aaa-3000-7000-8000-000000000001';
SET LOCAL app.current_company_id='019b0aaa-3000-7000-8000-000000000002';
DO $$
BEGIN
  IF current_user <> 'erp_migrator' OR NOT EXISTS (
    SELECT 1 FROM platform.companies WHERE tenant_id=platform.current_tenant_id()
      AND id=platform.current_company_id() AND legal_name='Seri Mechan Travel'
  ) THEN RAISE EXCEPTION 'Expected the authorised Seri Mechan Travel HQ installation'; END IF;
END $$;
INSERT INTO config.hq_directory_rehearsal(tenant_id,company_id)
  VALUES(platform.current_tenant_id(),platform.current_company_id()) ON CONFLICT(company_id) DO NOTHING;
SELECT activated_at, activated_at + interval '168 hours' AS expires_at FROM config.hq_directory_rehearsal;
COMMIT;
