-- =============================================================================
-- Local Development & Disposable Test PostgreSQL Bootstrap (Docker ONLY)
-- =============================================================================
-- SECURITY & OWNERSHIP BOUNDARY (ADR-009, ADR-013, ADR-015):
--   * NEVER reuse these local development passwords in staging or production.
--   * This bootstrap script ONLY provisions the non-superuser runtime role
--     (`erp_app_runtime`) and locks down the `public` schema.
--   * Prisma Migrate (running as `erp_migrator` via DIRECT_DATABASE_URL) is the
--     SOLE owner of creating the 12 logical schemas (`platform`, `accounting`,
--     `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`,
--     `audit`, `integration`, `reporting`, `config`), tables, RLS policies, and
--     per-schema least-privilege table grants in Phase 02+ migrations.
--   * Avoids competing schema-creation mechanisms between local Docker bootstrap
--     and Prisma Migrate.
--   * Does NOT grant blanket INSERT/UPDATE/DELETE privileges across schemas:
--     ledger (`accounting`) and append-only `audit` tables receive strictly
--     scoped grants inside Phase 02 migrations.
-- =============================================================================

DO $$
DECLARE
  v_db_name text := current_database();
BEGIN
  -- 1. Create non-superuser, NOBYPASSRLS runtime role if not already present.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app_runtime') THEN
    CREATE ROLE erp_app_runtime
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      PASSWORD 'local_dev_runtime_only';
  END IF;

  -- 2. Revoke implicit PUBLIC database/schema creation privileges (least privilege).
  EXECUTE format('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', v_db_name);

  -- 3. Grant CONNECT to the runtime role using safely quoted identifier formatting.
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', v_db_name, 'erp_app_runtime');

  -- 4. Grant TEMP only if needed for complex reporting sorts; no DDL or blanket DML here.
  EXECUTE format('GRANT TEMP ON DATABASE %I TO %I', v_db_name, 'erp_app_runtime');
END
$$;
