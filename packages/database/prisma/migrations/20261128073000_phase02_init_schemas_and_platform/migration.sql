-- =============================================================================
-- Migration 01: Create 12 Approved Logical PostgreSQL Schemas & Initial Platform Tables
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Creates all 12 approved logical schemas owned by `erp_migrator`, revokes all
-- PUBLIC schema privileges (protecting against accidental PostgREST exposure),
-- and creates initial multi-tenant platform hierarchy tables:
--   * platform.tenants
--   * platform.companies (with composite (tenant_id, id) ownership anchor)
--   * platform.branches  (with composite FK (tenant_id, company_id) -> companies(tenant_id, id))
-- =============================================================================

-- 1. Create all 12 approved logical schemas within the single authoritative database
CREATE SCHEMA IF NOT EXISTS "platform";
CREATE SCHEMA IF NOT EXISTS "accounting";
CREATE SCHEMA IF NOT EXISTS "travel";
CREATE SCHEMA IF NOT EXISTS "airlines";
CREATE SCHEMA IF NOT EXISTS "finance";
CREATE SCHEMA IF NOT EXISTS "business";
CREATE SCHEMA IF NOT EXISTS "assets";
CREATE SCHEMA IF NOT EXISTS "compliance";
CREATE SCHEMA IF NOT EXISTS "audit";
CREATE SCHEMA IF NOT EXISTS "integration";
CREATE SCHEMA IF NOT EXISTS "reporting";
CREATE SCHEMA IF NOT EXISTS "config";

-- 2. Revoke all implicit PUBLIC privileges on every ERP-owned schema (default deny)
REVOKE ALL ON SCHEMA "platform" FROM PUBLIC;
REVOKE ALL ON SCHEMA "accounting" FROM PUBLIC;
REVOKE ALL ON SCHEMA "travel" FROM PUBLIC;
REVOKE ALL ON SCHEMA "airlines" FROM PUBLIC;
REVOKE ALL ON SCHEMA "finance" FROM PUBLIC;
REVOKE ALL ON SCHEMA "business" FROM PUBLIC;
REVOKE ALL ON SCHEMA "assets" FROM PUBLIC;
REVOKE ALL ON SCHEMA "compliance" FROM PUBLIC;
REVOKE ALL ON SCHEMA "audit" FROM PUBLIC;
REVOKE ALL ON SCHEMA "integration" FROM PUBLIC;
REVOKE ALL ON SCHEMA "reporting" FROM PUBLIC;
REVOKE ALL ON SCHEMA "config" FROM PUBLIC;

-- 3. Create platform lifecycle enum types
CREATE TYPE "platform"."tenant_status" AS ENUM ('active', 'suspended', 'inactive');
CREATE TYPE "platform"."company_status" AS ENUM ('active', 'suspended', 'inactive');
CREATE TYPE "platform"."branch_status" AS ENUM ('active', 'inactive');

-- 4. Create platform.tenants
CREATE TABLE "platform"."tenants" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" "platform"."tenant_status" NOT NULL DEFAULT 'active',
    "default_timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_tenants_code_format" CHECK ("code" ~ '^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$'),
    CONSTRAINT "ck_tenants_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_tenants_timezone_nonempty" CHECK (char_length(btrim("default_timezone")) > 0),
    CONSTRAINT "ck_tenants_version_positive" CHECK ("version" >= 1)
);

-- 5. Create platform.companies
CREATE TABLE "platform"."companies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "legal_name" VARCHAR(250) NOT NULL,
    "registration_number" VARCHAR(64),
    "base_currency" CHAR(3) NOT NULL DEFAULT 'MYR',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
    "status" "platform"."company_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_companies_code_format" CHECK ("code" ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}[a-zA-Z0-9]$'),
    CONSTRAINT "ck_companies_legal_name_nonempty" CHECK (char_length(btrim("legal_name")) > 0),
    CONSTRAINT "ck_companies_base_currency_iso4217" CHECK ("base_currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "ck_companies_timezone_nonempty" CHECK (char_length(btrim("timezone")) > 0),
    CONSTRAINT "ck_companies_version_positive" CHECK ("version" >= 1)
);

-- 6. Create platform.branches
CREATE TABLE "platform"."branches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" "platform"."branch_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_branches_code_format" CHECK ("code" ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}[a-zA-Z0-9]$'),
    CONSTRAINT "ck_branches_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_branches_version_positive" CHECK ("version" >= 1)
);

-- 7. Unique constraints & justified B-tree indexes
CREATE UNIQUE INDEX "uq_tenants_code" ON "platform"."tenants"("code");
CREATE INDEX "idx_tenants_status" ON "platform"."tenants"("status");

CREATE UNIQUE INDEX "uq_companies_tenant_id_id" ON "platform"."companies"("tenant_id", "id");
CREATE UNIQUE INDEX "uq_companies_tenant_code" ON "platform"."companies"("tenant_id", "code");
CREATE INDEX "idx_companies_tenant_status" ON "platform"."companies"("tenant_id", "status");

CREATE UNIQUE INDEX "uq_branches_tenant_company_id" ON "platform"."branches"("tenant_id", "company_id", "id");
CREATE UNIQUE INDEX "uq_branches_tenant_company_code" ON "platform"."branches"("tenant_id", "company_id", "code");
CREATE INDEX "idx_branches_tenant_company_status" ON "platform"."branches"("tenant_id", "company_id", "status");

-- 8. Tenant-aware & company-aware composite foreign keys (RESTRICT — never cascade delete)
ALTER TABLE "platform"."companies"
    ADD CONSTRAINT "fk_companies_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."branches"
    ADD CONSTRAINT "fk_branches_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."branches"
    ADD CONSTRAINT "fk_branches_tenant_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;
