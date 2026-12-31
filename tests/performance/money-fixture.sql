-- Disposable container only. Create synthetic staff using the authorized local
-- role and the same company as the installed split-voucher test fixture.
\set ON_ERROR_STOP on
SELECT current_setting('listen_addresses')='' AND inet_server_addr() IS NULL
  AND current_database() IN ('erp_phase07_browser','seri_bd_development')
  AND NOT EXISTS (SELECT 1 FROM platform.users WHERE primary_email LIKE 'money-load-%@example.invalid')
  AS disposable \gset
\if :disposable
BEGIN;
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_scope_level='company';
SELECT ra.role_id AS test_role,ra.user_id AS installer
FROM platform.role_assignments ra JOIN platform.roles r ON r.id=ra.role_id
WHERE ra.tenant_id=:'tenant' AND ra.status='active' AND r.code=:'role' AND ra.scope_level='tenant' LIMIT 1 \gset
CREATE TEMP TABLE actor_fixture ON COMMIT DROP AS
  SELECT i, accounting.journal_uuid_v7() AS actor,accounting.journal_uuid_v7() AS membership,
    'money-load-'||i||'@example.invalid' AS email,
    ('019b4a00-1234-7000-a001-'||lpad(i::text,12,'0'))::uuid AS subject
  FROM generate_series(0,:clients-1) AS s(i);
INSERT INTO platform.users(id,display_name,primary_email,status,locale,timezone,updated_at)
  SELECT actor,'Demo voucher operator '||i,email,'active','en',:'zone',now() FROM actor_fixture;
INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
  SELECT accounting.journal_uuid_v7(),actor,'supabase',subject::text,email,'active',now() FROM actor_fixture;
INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at)
  SELECT membership,:'tenant',actor,'active',now() FROM actor_fixture;
INSERT INTO platform.company_memberships(id,tenant_id,company_id,tenant_membership_id,user_id,status,updated_at)
  SELECT accounting.journal_uuid_v7(),:'tenant',:'company',membership,actor,'active',now() FROM actor_fixture;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,status,assigned_by_user_id,updated_at)
  SELECT accounting.journal_uuid_v7(),:'tenant',actor,:'test_role','tenant','active',:'installer',now() FROM actor_fixture;
COMMIT;
ANALYZE;
\else
  \echo 'Refused non-disposable target'
  \quit 1
\endif
