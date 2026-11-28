-- =============================================================================
-- Local Development & Disposable Test PostgreSQL Bootstrap (Docker / Testcontainers ONLY)
-- =============================================================================
-- THREE-ROLE SEPARATION MODEL (Phase 02 Section 13, ADR-009, ADR-013, ADR-015):
--   1. `postgres` (Bootstrap Administrator):
--        Container POSTGRES_USER superuser used ONLY to run this bootstrap script.
--        NEVER used by application runtime or Prisma Migrate.
--   2. `erp_migrator` (Restricted Non-Superuser Migration Role):
--        LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS.
--        Sole owner of creating and migrating the 12 approved logical ERP schemas
--        and managing public._prisma_migrations via Prisma Migrate (DIRECT_DATABASE_URL).
--   3. `erp_app_runtime` (Restricted Application Runtime Role):
--        LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS.
--        Zero schema ownership, zero DDL privileges, zero access to _prisma_migrations,
--        subject to FORCE ROW LEVEL SECURITY on all protected tenant tables.
--
-- SECURITY NOTE:
--   * NEVER reuse these local development passwords in staging or production.
--   * This script does NOT create the 12 ERP schemas or business tables; Prisma
--     Migrate (running as `erp_migrator`) owns all ERP schema/table/RLS DDL.
-- =============================================================================

DO $$
DECLARE
  v_db_name text := current_database();
BEGIN
  -- 1. Provision restricted non-superuser migration role (`erp_migrator`)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_migrator') THEN
    CREATE ROLE erp_migrator
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      PASSWORD 'local_dev_migrator_only';
  END IF;

  -- 2. Provision restricted non-superuser, NOBYPASSRLS runtime role (`erp_app_runtime`)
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

  -- 3. Lock down implicit PUBLIC privileges on database and `public` schema
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', v_db_name);
  REVOKE ALL ON SCHEMA public FROM PUBLIC;

  -- 4. Grant migration privileges strictly to `erp_migrator` (database CREATE + public for _prisma_migrations)
  EXECUTE format('GRANT CONNECT, CREATE, TEMP ON DATABASE %I TO %I', v_db_name, 'erp_migrator');
  GRANT USAGE, CREATE ON SCHEMA public TO erp_migrator;

  -- 5. Grant minimal runtime database privileges to `erp_app_runtime` (zero DDL, zero public schema access)
  EXECUTE format('GRANT CONNECT, TEMP ON DATABASE %I TO %I', v_db_name, 'erp_app_runtime');

  -- 6. Prevent implicit PUBLIC grants on future objects created by `erp_migrator`
  ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON SEQUENCES FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON FUNCTIONS FROM PUBLIC;
END
$$;
