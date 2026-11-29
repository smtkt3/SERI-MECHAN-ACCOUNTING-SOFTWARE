-- =============================================================================
-- Hosted Supabase PostgreSQL Least-Privilege Role Provisioning Template
-- Target Project: `travel-accounting-erp-dev` (Development ONLY — Stage B)
-- =============================================================================
-- SECURITY GUARDRAILS (Phase 03A Sections 14 & 16):
--   1. Execute ONLY after explicit Stage B user approval AND confirmation that
--      the active Supabase project reference matches `travel-accounting-erp-dev`.
--   2. NEVER execute against Flyseri, Seri Mechan Smart School Management App
--      (`pkfvrkrfwrmtxeeaxzsg`), or any production/shared database.
--   3. Replace password placeholders locally — NEVER commit real passwords to Git,
--      docs, terminal output, screenshots, or chat logs.
--   4. PostgreSQL 17 Hosted Supabase Nuance (Verified on PG 17.12):
--      Supabase `postgres` is a non-superuser role (`rolsuper = false`). In PG 16/17,
--      `postgres` cannot execute `ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator ...`
--      without SET membership on `erp_migrator` (`ERROR 42501: permission denied to
--      change default privileges`). Therefore:
--        * Part A runs as Supabase `postgres` (creates roles + minimal DB/public grants).
--        * Part B runs as `erp_migrator` immediately after connecting (locks down
--          `erp_migrator`'s own default privileges cleanly with ZERO privilege expansion!).
--   5. NEVER execute `REVOKE ALL ON DATABASE postgres FROM PUBLIC` or `REVOKE ALL
--      ON SCHEMA public FROM PUBLIC` on hosted Supabase, and NEVER alter Supabase-managed
--      schemas (`auth`, `storage`, `realtime`, `extensions`) or system roles.
-- =============================================================================

-- =============================================================================
-- PART A — Execute ONCE as Supabase `postgres` (SQL Editor)
-- =============================================================================

SELECT current_database() AS active_db, current_user AS active_role, version() AS pg_version;

-- 1. Create restricted non-superuser migration role (`erp_migrator`)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_migrator') THEN
    CREATE ROLE erp_migrator
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      PASSWORD '__REPLACE_WITH_HIGH_ENTROPY_MIGRATOR_PASSWORD__';
  END IF;
END
$$;

-- 2. Create restricted application runtime role (`erp_app_runtime`)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app_runtime') THEN
    CREATE ROLE erp_app_runtime
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      PASSWORD '__REPLACE_WITH_HIGH_ENTROPY_RUNTIME_PASSWORD__';
  END IF;
END
$$;

-- 3. Minimal database & public schema grants
--    `erp_migrator`: CONNECT, CREATE, TEMP on `postgres` + USAGE, CREATE on `public` (`_prisma_migrations`).
--    `erp_app_runtime`: CONNECT, TEMP on `postgres` ONLY (zero DDL, zero `public` write).
GRANT CONNECT, CREATE, TEMP ON DATABASE postgres TO erp_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO erp_migrator;

GRANT CONNECT, TEMP ON DATABASE postgres TO erp_app_runtime;

-- 4. Post-provisioning role attribute & membership verification query
SELECT
  r.rolname,
  r.rolcanlogin,
  r.rolsuper,
  r.rolcreatedb,
  r.rolcreaterole,
  r.rolinherit,
  r.rolbypassrls,
  has_database_privilege(r.rolname, current_database(), 'CREATE') AS db_create,
  has_schema_privilege(r.rolname, 'public', 'CREATE') AS public_create,
  COALESCE(
    array_agg(m_role.rolname ORDER BY m_role.rolname) FILTER (WHERE m_role.rolname IS NOT NULL),
    ARRAY[]::text[]
  ) AS member_of_roles
FROM pg_roles r
LEFT JOIN pg_auth_members am ON am.member = r.oid
LEFT JOIN pg_roles m_role ON m_role.oid = am.roleid
WHERE r.rolname IN ('erp_migrator', 'erp_app_runtime')
GROUP BY r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolinherit, r.rolbypassrls
ORDER BY r.rolname;

-- =============================================================================
-- PART B — Execute ONCE connected directly as `erp_migrator` BEFORE `prisma migrate deploy`
-- (Locks down default privileges for all future objects created by `erp_migrator`)
-- =============================================================================
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES FROM PUBLIC;
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON SEQUENCES FROM PUBLIC;
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON FUNCTIONS FROM PUBLIC;
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES FROM anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON SEQUENCES FROM anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
