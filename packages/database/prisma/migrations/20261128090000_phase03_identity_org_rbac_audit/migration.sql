-- =============================================================================
-- Migration 03: Phase 03 Identity, Departments, Memberships, RBAC, Invitations & Security Audit
-- =============================================================================
-- Executed strictly by restricted non-superuser migration role (`erp_migrator`).
-- Preserves all Phase 02 migrations untouched.
-- Adds:
--   * platform.departments
--   * platform.users & platform.external_identities (zero password/refresh-token columns)
--   * platform.tenant_memberships, company_memberships, branch_memberships (composite FKs)
--   * platform.permissions (global version-controlled registry, seeded immutably)
--   * platform.roles (15 protected system templates + tenant-custom roles)
--   * platform.role_permissions & platform.role_assignments (scoped + composite FKs)
--   * platform.user_invitations (single-use SHA-256 token hash)
--   * audit.security_events (append-only security audit stream)
-- =============================================================================

-- 1. Create Phase 03 enums
CREATE TYPE "platform"."department_status" AS ENUM ('active', 'inactive');
CREATE TYPE "platform"."user_status" AS ENUM ('invited', 'active', 'suspended', 'deactivated');
CREATE TYPE "platform"."external_identity_status" AS ENUM ('active', 'revoked');
CREATE TYPE "platform"."membership_status" AS ENUM ('invited', 'active', 'suspended', 'revoked');
CREATE TYPE "platform"."access_scope_level" AS ENUM ('platform', 'tenant', 'company', 'branch');
CREATE TYPE "platform"."role_status" AS ENUM ('active', 'inactive');
CREATE TYPE "platform"."role_assignment_status" AS ENUM ('active', 'revoked');
CREATE TYPE "platform"."invitation_status" AS ENUM ('pending', 'accepted', 'cancelled', 'expired');
CREATE TYPE "platform"."permission_sensitivity" AS ENUM ('low', 'medium', 'high', 'critical');
CREATE TYPE "audit"."security_audit_outcome" AS ENUM ('success', 'denied', 'failure');

-- 2. Create platform.departments
CREATE TABLE "platform"."departments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" "platform"."department_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_departments_code_format" CHECK ("code" ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}[a-zA-Z0-9]$'),
    CONSTRAINT "ck_departments_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_departments_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_departments_tenant_company_id" ON "platform"."departments"("tenant_id", "company_id", "id");
CREATE UNIQUE INDEX "uq_departments_tenant_company_code" ON "platform"."departments"("tenant_id", "company_id", "code");
CREATE INDEX "idx_departments_tenant_company_status" ON "platform"."departments"("tenant_id", "company_id", "status");
CREATE INDEX "idx_departments_tenant_company_branch" ON "platform"."departments"("tenant_id", "company_id", "branch_id");

ALTER TABLE "platform"."departments"
    ADD CONSTRAINT "fk_departments_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."departments"
    ADD CONSTRAINT "fk_departments_tenant_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."departments"
    ADD CONSTRAINT "fk_departments_tenant_company_branch"
    FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 3. Create platform.users (global internal identity — ZERO passwords or refresh tokens)
CREATE TABLE "platform"."users" (
    "id" UUID NOT NULL,
    "display_name" VARCHAR(200) NOT NULL,
    "primary_email" VARCHAR(320),
    "phone" VARCHAR(32),
    "locale" VARCHAR(16) NOT NULL DEFAULT 'en-MY',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
    "status" "platform"."user_status" NOT NULL DEFAULT 'invited',
    "is_platform_admin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_users_display_name_nonempty" CHECK (char_length(btrim("display_name")) > 0),
    CONSTRAINT "ck_users_locale_nonempty" CHECK (char_length(btrim("locale")) > 0),
    CONSTRAINT "ck_users_timezone_nonempty" CHECK (char_length(btrim("timezone")) > 0),
    CONSTRAINT "ck_users_version_positive" CHECK ("version" >= 1)
);

CREATE INDEX "idx_users_status" ON "platform"."users"("status");

-- 4. Create platform.external_identities (authoritative provider + verified subject mapping)
CREATE TABLE "platform"."external_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(32) NOT NULL DEFAULT 'supabase',
    "subject" VARCHAR(255) NOT NULL,
    "email_at_link" VARCHAR(320),
    "status" "platform"."external_identity_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "external_identities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_external_identities_provider_nonempty" CHECK (char_length(btrim("provider")) > 0),
    CONSTRAINT "ck_external_identities_subject_nonempty" CHECK (char_length(btrim("subject")) > 0)
);

CREATE UNIQUE INDEX "uq_external_identities_provider_subject" ON "platform"."external_identities"("provider", "subject");
CREATE INDEX "idx_external_identities_user" ON "platform"."external_identities"("user_id");

ALTER TABLE "platform"."external_identities"
    ADD CONSTRAINT "fk_external_identities_user"
    FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 5. Create platform.tenant_memberships
CREATE TABLE "platform"."tenant_memberships" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "platform"."membership_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_tenant_memberships_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_tenant_memberships_tenant_user" ON "platform"."tenant_memberships"("tenant_id", "user_id");
CREATE UNIQUE INDEX "uq_tenant_memberships_tenant_user_id" ON "platform"."tenant_memberships"("tenant_id", "user_id", "id");
CREATE INDEX "idx_tenant_memberships_user_status" ON "platform"."tenant_memberships"("user_id", "status");
CREATE INDEX "idx_tenant_memberships_tenant_status" ON "platform"."tenant_memberships"("tenant_id", "status");

ALTER TABLE "platform"."tenant_memberships"
    ADD CONSTRAINT "fk_tenant_memberships_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."tenant_memberships"
    ADD CONSTRAINT "fk_tenant_memberships_user"
    FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 6. Create platform.company_memberships (composite FKs prevent cross-tenant or cross-user mismatches)
CREATE TABLE "platform"."company_memberships" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "tenant_membership_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "platform"."membership_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "company_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_company_memberships_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_company_memberships_tenant_company_user" ON "platform"."company_memberships"("tenant_id", "company_id", "user_id");
CREATE UNIQUE INDEX "uq_company_memberships_tenant_company_user_id" ON "platform"."company_memberships"("tenant_id", "company_id", "user_id", "id");
CREATE INDEX "idx_company_memberships_user_status" ON "platform"."company_memberships"("user_id", "status");
CREATE INDEX "idx_company_memberships_tenant_company_status" ON "platform"."company_memberships"("tenant_id", "company_id", "status");

ALTER TABLE "platform"."company_memberships"
    ADD CONSTRAINT "fk_company_memberships_tenant_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."company_memberships"
    ADD CONSTRAINT "fk_company_memberships_tenant_membership"
    FOREIGN KEY ("tenant_id", "user_id", "tenant_membership_id") REFERENCES "platform"."tenant_memberships"("tenant_id", "user_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."company_memberships"
    ADD CONSTRAINT "fk_company_memberships_user"
    FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 7. Create platform.branch_memberships (composite FKs prevent cross-company or cross-user mismatches)
CREATE TABLE "platform"."branch_memberships" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "company_membership_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "platform"."membership_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "branch_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_branch_memberships_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_branch_memberships_tenant_company_branch_user" ON "platform"."branch_memberships"("tenant_id", "company_id", "branch_id", "user_id");
CREATE INDEX "idx_branch_memberships_user_status" ON "platform"."branch_memberships"("user_id", "status");
CREATE INDEX "idx_branch_memberships_scope_status" ON "platform"."branch_memberships"("tenant_id", "company_id", "branch_id", "status");

ALTER TABLE "platform"."branch_memberships"
    ADD CONSTRAINT "fk_branch_memberships_tenant_company_branch"
    FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."branch_memberships"
    ADD CONSTRAINT "fk_branch_memberships_company_membership"
    FOREIGN KEY ("tenant_id", "company_id", "user_id", "company_membership_id") REFERENCES "platform"."company_memberships"("tenant_id", "company_id", "user_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."branch_memberships"
    ADD CONSTRAINT "fk_branch_memberships_user"
    FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 8. Create platform.permissions (global read-only reference registry)
CREATE TABLE "platform"."permissions" (
    "id" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "module" VARCHAR(64) NOT NULL,
    "scope_level" "platform"."access_scope_level" NOT NULL,
    "sensitivity" "platform"."permission_sensitivity" NOT NULL,
    "requires_mfa" BOOLEAN NOT NULL DEFAULT false,
    "requires_sod" BOOLEAN NOT NULL DEFAULT false,
    "is_implemented" BOOLEAN NOT NULL DEFAULT false,
    "description" VARCHAR(400) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_permissions_code_format" CHECK ("code" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$')
);

CREATE UNIQUE INDEX "uq_permissions_code" ON "platform"."permissions"("code");
CREATE INDEX "idx_permissions_module" ON "platform"."permissions"("module");

-- 9. Create platform.roles (protected system templates + tenant-custom roles)
CREATE TABLE "platform"."roles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(400),
    "scope_level" "platform"."access_scope_level" NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "status" "platform"."role_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_roles_system_tenant_invariant" CHECK (
      ("is_system" = true AND "tenant_id" IS NULL)
      OR ("is_system" = false AND "tenant_id" IS NOT NULL AND "scope_level" <> 'platform')
    ),
    CONSTRAINT "ck_roles_code_format" CHECK ("code" ~ '^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$'),
    CONSTRAINT "ck_roles_name_nonempty" CHECK (char_length(btrim("name")) > 0),
    CONSTRAINT "ck_roles_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_roles_tenant_code" ON "platform"."roles"("tenant_id", "code");
CREATE INDEX "idx_roles_tenant_status" ON "platform"."roles"("tenant_id", "status");
CREATE INDEX "idx_roles_system_scope" ON "platform"."roles"("is_system", "scope_level");

ALTER TABLE "platform"."roles"
    ADD CONSTRAINT "fk_roles_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 10. Create platform.role_permissions
CREATE TABLE "platform"."role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id", "permission_id")
);

CREATE INDEX "idx_role_permissions_permission" ON "platform"."role_permissions"("permission_id");

ALTER TABLE "platform"."role_permissions"
    ADD CONSTRAINT "fk_role_permissions_role"
    FOREIGN KEY ("role_id") REFERENCES "platform"."roles"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_permissions"
    ADD CONSTRAINT "fk_role_permissions_permission"
    FOREIGN KEY ("permission_id") REFERENCES "platform"."permissions"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 11. Create platform.role_assignments
CREATE TABLE "platform"."role_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "scope_level" "platform"."access_scope_level" NOT NULL,
    "company_id" UUID,
    "branch_id" UUID,
    "status" "platform"."role_assignment_status" NOT NULL DEFAULT 'active',
    "assigned_by_user_id" UUID,
    "revoked_by_user_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "role_assignments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_role_assignments_scope_consistency" CHECK (
      ("scope_level" IN ('platform', 'tenant') AND "company_id" IS NULL AND "branch_id" IS NULL)
      OR ("scope_level" = 'company' AND "company_id" IS NOT NULL AND "branch_id" IS NULL)
      OR ("scope_level" = 'branch' AND "company_id" IS NOT NULL AND "branch_id" IS NOT NULL)
    )
);

CREATE INDEX "idx_role_assignments_tenant_user_status" ON "platform"."role_assignments"("tenant_id", "user_id", "status");
CREATE INDEX "idx_role_assignments_tenant_company_status" ON "platform"."role_assignments"("tenant_id", "company_id", "status");
CREATE INDEX "idx_role_assignments_tenant_branch_status" ON "platform"."role_assignments"("tenant_id", "company_id", "branch_id", "status");
CREATE INDEX "idx_role_assignments_role" ON "platform"."role_assignments"("role_id");

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_tenant_membership"
    FOREIGN KEY ("tenant_id", "user_id") REFERENCES "platform"."tenant_memberships"("tenant_id", "user_id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_user"
    FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_role"
    FOREIGN KEY ("role_id") REFERENCES "platform"."roles"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_tenant_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_tenant_company_branch"
    FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_assigned_by"
    FOREIGN KEY ("assigned_by_user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."role_assignments"
    ADD CONSTRAINT "fk_role_assignments_revoked_by"
    FOREIGN KEY ("revoked_by_user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 12. Create platform.user_invitations
CREATE TABLE "platform"."user_invitations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID,
    "branch_id" UUID,
    "role_id" UUID NOT NULL,
    "scope_level" "platform"."access_scope_level" NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "status" "platform"."invitation_status" NOT NULL DEFAULT 'pending',
    "provider_sync_status" VARCHAR(32) NOT NULL DEFAULT 'local_captured',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "invited_by_user_id" UUID NOT NULL,
    "accepted_by_user_id" UUID,
    "accepted_at" TIMESTAMPTZ(6),
    "cancelled_by_user_id" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "user_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_user_invitations_scope_consistency" CHECK (
      ("scope_level" = 'tenant' AND "company_id" IS NULL AND "branch_id" IS NULL)
      OR ("scope_level" = 'company' AND "company_id" IS NOT NULL AND "branch_id" IS NULL)
      OR ("scope_level" = 'branch' AND "company_id" IS NOT NULL AND "branch_id" IS NOT NULL)
    ),
    CONSTRAINT "ck_user_invitations_email_nonempty" CHECK (char_length(btrim("email")) > 3),
    CONSTRAINT "ck_user_invitations_token_hash_sha256" CHECK ("token_hash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "ck_user_invitations_version_positive" CHECK ("version" >= 1)
);

CREATE UNIQUE INDEX "uq_user_invitations_token_hash" ON "platform"."user_invitations"("token_hash");
CREATE INDEX "idx_user_invitations_tenant_status" ON "platform"."user_invitations"("tenant_id", "status");
CREATE INDEX "idx_user_invitations_tenant_email_status" ON "platform"."user_invitations"("tenant_id", "email", "status");

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_tenant"
    FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_tenant_company"
    FOREIGN KEY ("tenant_id", "company_id") REFERENCES "platform"."companies"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_tenant_company_branch"
    FOREIGN KEY ("tenant_id", "company_id", "branch_id") REFERENCES "platform"."branches"("tenant_id", "company_id", "id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_role"
    FOREIGN KEY ("role_id") REFERENCES "platform"."roles"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_invited_by"
    FOREIGN KEY ("invited_by_user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_accepted_by"
    FOREIGN KEY ("accepted_by_user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "platform"."user_invitations"
    ADD CONSTRAINT "fk_user_invitations_cancelled_by"
    FOREIGN KEY ("cancelled_by_user_id") REFERENCES "platform"."users"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 13. Create audit.security_events (append-only security audit stream)
CREATE TABLE "audit"."security_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "company_id" UUID,
    "branch_id" UUID,
    "actor_user_id" UUID,
    "actor_subject" VARCHAR(255),
    "target_type" VARCHAR(64) NOT NULL,
    "target_id" VARCHAR(128),
    "action" VARCHAR(100) NOT NULL,
    "outcome" "audit"."security_audit_outcome" NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "reason" VARCHAR(500),
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ck_security_events_target_type_nonempty" CHECK (char_length(btrim("target_type")) > 0),
    CONSTRAINT "ck_security_events_action_nonempty" CHECK (char_length(btrim("action")) > 0),
    CONSTRAINT "ck_security_events_correlation_nonempty" CHECK (char_length(btrim("correlation_id")) > 0)
);

CREATE INDEX "idx_security_events_tenant_occurred" ON "audit"."security_events"("tenant_id", "occurred_at" DESC);
CREATE INDEX "idx_security_events_tenant_company_occurred" ON "audit"."security_events"("tenant_id", "company_id", "occurred_at" DESC);
CREATE INDEX "idx_security_events_action_occurred" ON "audit"."security_events"("action", "occurred_at" DESC);
CREATE INDEX "idx_security_events_correlation" ON "audit"."security_events"("correlation_id");

-- 14. Seed authoritative version-controlled Permission Registry (25 implemented + 19 reserved)
INSERT INTO "platform"."permissions"
  ("id", "code", "module", "scope_level", "sensitivity", "requires_mfa", "requires_sod", "is_implemented", "description")
VALUES
  -- Phase 03 Implemented Permissions (25)
  ('01937000-0000-7100-8000-000000000001', 'platform.tenant.read',         'tenants',     'tenant',   'low',      false, false, true,  'View authorised tenant details and configuration'),
  ('01937000-0000-7100-8000-000000000002', 'platform.tenant.manage',       'tenants',     'platform', 'critical', true,  false, true,  'Provision and govern SaaS tenant lifecycle'),
  ('01937000-0000-7100-8000-000000000003', 'platform.company.read',        'companies',   'company',  'low',      false, false, true,  'View authorised legal company records'),
  ('01937000-0000-7100-8000-000000000004', 'platform.company.create',      'companies',   'tenant',   'high',     true,  false, true,  'Create a new legal company within the tenant'),
  ('01937000-0000-7100-8000-000000000005', 'platform.company.update',      'companies',   'company',  'medium',   false, false, true,  'Update legal company metadata within authorised scope'),
  ('01937000-0000-7100-8000-000000000006', 'platform.company.deactivate',  'companies',   'tenant',   'critical', true,  false, true,  'Deactivate a legal company through controlled lifecycle'),
  ('01937000-0000-7100-8000-000000000007', 'platform.branch.read',         'branches',    'branch',   'low',      false, false, true,  'View authorised operational branch records'),
  ('01937000-0000-7100-8000-000000000008', 'platform.branch.create',       'branches',    'company',  'medium',   false, false, true,  'Create operational branches within a legal company'),
  ('01937000-0000-7100-8000-000000000009', 'platform.branch.update',       'branches',    'branch',   'medium',   false, false, true,  'Update operational branch details within scope'),
  ('01937000-0000-7100-8000-000000000010', 'platform.branch.deactivate',   'branches',    'company',  'high',     true,  false, true,  'Deactivate an operational branch through controlled lifecycle'),
  ('01937000-0000-7100-8000-000000000011', 'platform.department.read',     'departments', 'branch',   'low',      false, false, true,  'View organisational departments within authorised scope'),
  ('01937000-0000-7100-8000-000000000012', 'platform.department.manage',   'departments', 'company',  'medium',   false, false, true,  'Create, update and deactivate company departments'),
  ('01937000-0000-7100-8000-000000000013', 'identity.user.read',           'iam',         'company',  'medium',   false, false, true,  'View application user profiles within authorised tenant scope'),
  ('01937000-0000-7100-8000-000000000014', 'identity.user.invite',         'iam',         'company',  'high',     false, false, true,  'Create scoped user onboarding invitations'),
  ('01937000-0000-7100-8000-000000000015', 'identity.user.suspend',        'iam',         'tenant',   'critical', true,  false, true,  'Suspend or reactivate application users within tenant'),
  ('01937000-0000-7100-8000-000000000016', 'identity.membership.read',     'iam',         'company',  'medium',   false, false, true,  'View tenant, company and branch memberships'),
  ('01937000-0000-7100-8000-000000000017', 'identity.membership.manage',   'iam',         'company',  'critical', true,  false, true,  'Grant, suspend or revoke company and branch memberships'),
  ('01937000-0000-7100-8000-000000000018', 'identity.role.read',           'iam',         'company',  'low',      false, false, true,  'View system role templates and tenant custom roles'),
  ('01937000-0000-7100-8000-000000000019', 'identity.role.create',         'iam',         'tenant',   'high',     true,  false, true,  'Create custom tenant-scoped RBAC roles'),
  ('01937000-0000-7100-8000-000000000020', 'identity.role.update',         'iam',         'tenant',   'critical', true,  false, true,  'Update custom tenant roles and their permission sets'),
  ('01937000-0000-7100-8000-000000000021', 'identity.role.assign',         'iam',         'company',  'critical', true,  false, true,  'Assign or revoke scoped RBAC roles subject to delegation rules'),
  ('01937000-0000-7100-8000-000000000022', 'identity.permission.read',     'iam',         'company',  'low',      false, false, true,  'View the version-controlled permission registry'),
  ('01937000-0000-7100-8000-000000000023', 'identity.invitation.read',     'iam',         'company',  'medium',   false, false, true,  'List pending and historical user invitations within scope'),
  ('01937000-0000-7100-8000-000000000024', 'identity.invitation.cancel',   'iam',         'company',  'high',     false, false, true,  'Cancel pending user invitations within scope'),
  ('01937000-0000-7100-8000-000000000025', 'security.audit.read',          'audit',       'company',  'high',     false, false, true,  'Read scoped append-only security audit events'),

  -- Reserved Future Financial, Travel, Payroll & Compliance Permissions (19 — NOT implemented in Phase 03)
  ('01937000-0000-7100-8000-000000000026', 'accounting.coa.manage',        'accounting',  'company',  'high',     true,  false, false, 'Reserved (Phase 04): Manage Chart of Accounts'),
  ('01937000-0000-7100-8000-000000000027', 'accounting.journal.create',    'accounting',  'company',  'medium',   false, true,  false, 'Reserved (Phase 05): Draft manual or operational journals'),
  ('01937000-0000-7100-8000-000000000028', 'accounting.journal.approve',   'accounting',  'company',  'high',     false, true,  false, 'Reserved (Phase 05): Approve journals prepared by another user (SoD)'),
  ('01937000-0000-7100-8000-000000000029', 'accounting.journal.post',      'accounting',  'company',  'high',     false, true,  false, 'Reserved (Phase 05): Post approved journals to General Ledger'),
  ('01937000-0000-7100-8000-000000000030', 'accounting.journal.reverse',   'accounting',  'company',  'critical', true,  true,  false, 'Reserved (Phase 06): Create linked reversal for posted journals'),
  ('01937000-0000-7100-8000-000000000031', 'accounting.period.lock',       'accounting',  'company',  'high',     false, false, false, 'Reserved (Phase 04): Soft-lock or hard-lock financial periods'),
  ('01937000-0000-7100-8000-000000000032', 'accounting.period.reopen',     'accounting',  'company',  'critical', true,  true,  false, 'Reserved (Phase 04): Reopen locked financial period with independent approval'),
  ('01937000-0000-7100-8000-000000000033', 'finance.payment.create',       'finance',     'company',  'medium',   false, true,  false, 'Reserved (Phase 10): Prepare payment vouchers and batches'),
  ('01937000-0000-7100-8000-000000000034', 'finance.payment.approve',      'finance',     'company',  'critical', true,  true,  false, 'Reserved (Phase 10): Approve payment vouchers prepared by another user (SoD)'),
  ('01937000-0000-7100-8000-000000000035', 'finance.payment.release',      'finance',     'company',  'critical', true,  true,  false, 'Reserved (Phase 10): Release approved bank payments (separated from preparer)'),
  ('01937000-0000-7100-8000-000000000036', 'finance.bank_account.manage',  'finance',     'company',  'critical', true,  true,  false, 'Reserved (Phase 10): Configure company or supplier bank accounts (dual control)'),
  ('01937000-0000-7100-8000-000000000037', 'airlines.bsp.reconcile',       'airlines',    'company',  'high',     false, true,  false, 'Reserved (Phase 09): Import and 3-way reconcile IATA BSP cycles'),
  ('01937000-0000-7100-8000-000000000038', 'airlines.bsp.approve',         'airlines',    'company',  'critical', true,  true,  false, 'Reserved (Phase 09): Approve IATA BSP remittance schedules (SoD)'),
  ('01937000-0000-7100-8000-000000000039', 'travel.order.manage',          'travel',      'branch',   'medium',   false, false, false, 'Reserved (Phase 08): Manage travel bookings, tickets and walk-in receipts'),
  ('01937000-0000-7100-8000-000000000040', 'payroll.run.prepare',          'payroll',     'company',  'high',     false, true,  false, 'Reserved (Phase 11): Prepare Malaysian statutory payroll runs'),
  ('01937000-0000-7100-8000-000000000041', 'payroll.run.approve',          'payroll',     'company',  'critical', true,  true,  false, 'Reserved (Phase 11): Independently approve payroll runs (SoD)'),
  ('01937000-0000-7100-8000-000000000042', 'payroll.run.release',          'payroll',     'company',  'critical', true,  true,  false, 'Reserved (Phase 11): Release approved payroll bank disbursement (SoD)'),
  ('01937000-0000-7100-8000-000000000043', 'audit.evidence.read',          'audit',       'company',  'high',     false, false, false, 'Reserved (Phase 12): Read-only access to financial audit evidence and PBC packs'),
  ('01937000-0000-7100-8000-000000000044', 'reporting.financial.export',   'reporting',   'company',  'high',     true,  false, false, 'Reserved (Phase 06/13): Export sensitive financial statements and subledgers')
ON CONFLICT ("code") DO NOTHING;

-- 15. Seed 15 Reconciled Protected System Role Templates (is_system = true, tenant_id = NULL)
INSERT INTO "platform"."roles"
  ("id", "tenant_id", "code", "name", "description", "scope_level", "is_system", "status", "updated_at")
VALUES
  ('01937000-0000-7200-8000-000000000001', NULL, 'platform_super_admin', 'Platform Super Administrator', 'Platform SaaS governance and tenant onboarding only; zero default access to subscriber financial records.', 'platform', true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000002', NULL, 'tenant_admin',         'Tenant Administrator',         'Full tenant organisation, company, branch, department, user, role and security audit administration.', 'tenant',   true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000003', NULL, 'company_admin',        'Company Administrator',        'Company-scoped branch, department, user invitation, membership and role assignment administration.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000004', NULL, 'finance_controller',   'Finance Controller',           'Financial oversight, COA, period controls, reconciliation and journal/BSP approvals (SoD enforced).', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000005', NULL, 'senior_accountant',    'Senior Accountant',            'Journal preparation, review, reversals and BSP reconciliation subject to maker-checker SoD.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000006', NULL, 'accountant',           'Accountant',                   'General accounting journal drafting, AR/AP processing and reconciliation preparation.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000007', NULL, 'accounts_assistant',   'Accounts Assistant',           'Operational AR/AP voucher drafting and routine clerical support without approval authority.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000008', NULL, 'treasury_officer',     'Treasury Officer',             'Payment release and bank account management strictly separated from payment preparation.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000009', NULL, 'cashier',              'Cashier',                      'Branch-scoped walk-in receipt collection and shift closing without self-variance approval.', 'branch',   true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000010', NULL, 'travel_ops_officer',   'Travel Operations Officer',    'Branch-scoped travel order and ticketing operations without GL journal posting authority.', 'branch',   true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000011', NULL, 'hr_payroll_officer',   'HR and Payroll Officer',       'Company-scoped Malaysian payroll run preparation separated from payroll approval and release.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000012', NULL, 'branch_manager',       'Branch Manager',               'Branch-scoped operational oversight and branch metadata management.', 'branch',   true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000013', NULL, 'approving_officer',    'Approving Officer',            'Independent approval authority for payments, journals, BSP and payroll runs (maker != approver).', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000014', NULL, 'external_auditor',     'External Auditor',             'Strictly read-only scoped access for external financial and security audit review.', 'company',  true, 'active', CURRENT_TIMESTAMP),
  ('01937000-0000-7200-8000-000000000015', NULL, 'management_viewer',    'Management Viewer',            'Strictly read-only executive visibility across authorised company structures and reports.', 'company',  true, 'active', CURRENT_TIMESTAMP);

-- 16. Bind initial system role-permission assignments
INSERT INTO "platform"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM (
  VALUES
    -- 1. platform_super_admin (platform governance ONLY — NO subscriber financial permissions)
    ('platform_super_admin', 'platform.tenant.read'),
    ('platform_super_admin', 'platform.tenant.manage'),
    ('platform_super_admin', 'identity.role.read'),
    ('platform_super_admin', 'identity.permission.read'),

    -- 2. tenant_admin (full tenant organisation + IAM + security audit — NO platform.tenant.manage or GL posting)
    ('tenant_admin', 'platform.tenant.read'),
    ('tenant_admin', 'platform.company.read'),
    ('tenant_admin', 'platform.company.create'),
    ('tenant_admin', 'platform.company.update'),
    ('tenant_admin', 'platform.company.deactivate'),
    ('tenant_admin', 'platform.branch.read'),
    ('tenant_admin', 'platform.branch.create'),
    ('tenant_admin', 'platform.branch.update'),
    ('tenant_admin', 'platform.branch.deactivate'),
    ('tenant_admin', 'platform.department.read'),
    ('tenant_admin', 'platform.department.manage'),
    ('tenant_admin', 'identity.user.read'),
    ('tenant_admin', 'identity.user.invite'),
    ('tenant_admin', 'identity.user.suspend'),
    ('tenant_admin', 'identity.membership.read'),
    ('tenant_admin', 'identity.membership.manage'),
    ('tenant_admin', 'identity.role.read'),
    ('tenant_admin', 'identity.role.create'),
    ('tenant_admin', 'identity.role.update'),
    ('tenant_admin', 'identity.role.assign'),
    ('tenant_admin', 'identity.permission.read'),
    ('tenant_admin', 'identity.invitation.read'),
    ('tenant_admin', 'identity.invitation.cancel'),
    ('tenant_admin', 'security.audit.read'),

    -- 3. company_admin (strictly company-scoped)
    ('company_admin', 'platform.tenant.read'),
    ('company_admin', 'platform.company.read'),
    ('company_admin', 'platform.company.update'),
    ('company_admin', 'platform.branch.read'),
    ('company_admin', 'platform.branch.create'),
    ('company_admin', 'platform.branch.update'),
    ('company_admin', 'platform.branch.deactivate'),
    ('company_admin', 'platform.department.read'),
    ('company_admin', 'platform.department.manage'),
    ('company_admin', 'identity.user.read'),
    ('company_admin', 'identity.user.invite'),
    ('company_admin', 'identity.membership.read'),
    ('company_admin', 'identity.membership.manage'),
    ('company_admin', 'identity.role.read'),
    ('company_admin', 'identity.role.assign'),
    ('company_admin', 'identity.permission.read'),
    ('company_admin', 'identity.invitation.read'),
    ('company_admin', 'identity.invitation.cancel'),
    ('company_admin', 'security.audit.read'),

    -- 4. finance_controller
    ('finance_controller', 'platform.tenant.read'),
    ('finance_controller', 'platform.company.read'),
    ('finance_controller', 'platform.branch.read'),
    ('finance_controller', 'platform.department.read'),
    ('finance_controller', 'platform.department.manage'),
    ('finance_controller', 'security.audit.read'),
    ('finance_controller', 'accounting.coa.manage'),
    ('finance_controller', 'accounting.journal.approve'),
    ('finance_controller', 'accounting.journal.post'),
    ('finance_controller', 'accounting.journal.reverse'),
    ('finance_controller', 'accounting.period.lock'),
    ('finance_controller', 'accounting.period.reopen'),
    ('finance_controller', 'airlines.bsp.reconcile'),
    ('finance_controller', 'airlines.bsp.approve'),
    ('finance_controller', 'reporting.financial.export'),

    -- 5. senior_accountant
    ('senior_accountant', 'platform.company.read'),
    ('senior_accountant', 'platform.branch.read'),
    ('senior_accountant', 'platform.department.read'),
    ('senior_accountant', 'accounting.journal.create'),
    ('senior_accountant', 'accounting.journal.post'),
    ('senior_accountant', 'accounting.journal.reverse'),
    ('senior_accountant', 'airlines.bsp.reconcile'),
    ('senior_accountant', 'reporting.financial.export'),

    -- 6. accountant
    ('accountant', 'platform.company.read'),
    ('accountant', 'platform.branch.read'),
    ('accountant', 'platform.department.read'),
    ('accountant', 'accounting.journal.create'),
    ('accountant', 'finance.payment.create'),
    ('accountant', 'airlines.bsp.reconcile'),

    -- 7. accounts_assistant
    ('accounts_assistant', 'platform.company.read'),
    ('accounts_assistant', 'platform.branch.read'),
    ('accounts_assistant', 'platform.department.read'),
    ('accounts_assistant', 'finance.payment.create'),

    -- 8. treasury_officer (separated from payment.create)
    ('treasury_officer', 'platform.company.read'),
    ('treasury_officer', 'platform.branch.read'),
    ('treasury_officer', 'finance.payment.release'),
    ('treasury_officer', 'finance.bank_account.manage'),
    ('treasury_officer', 'payroll.run.release'),

    -- 9. cashier (strictly branch-scoped)
    ('cashier', 'platform.branch.read'),
    ('cashier', 'platform.department.read'),
    ('cashier', 'travel.order.manage'),

    -- 10. travel_ops_officer (strictly branch-scoped)
    ('travel_ops_officer', 'platform.branch.read'),
    ('travel_ops_officer', 'platform.department.read'),
    ('travel_ops_officer', 'travel.order.manage'),

    -- 11. hr_payroll_officer (separated from payroll.run.approve & payroll.run.release)
    ('hr_payroll_officer', 'platform.company.read'),
    ('hr_payroll_officer', 'platform.branch.read'),
    ('hr_payroll_officer', 'platform.department.read'),
    ('hr_payroll_officer', 'payroll.run.prepare'),

    -- 12. branch_manager (strictly branch-scoped)
    ('branch_manager', 'platform.branch.read'),
    ('branch_manager', 'platform.branch.update'),
    ('branch_manager', 'platform.department.read'),
    ('branch_manager', 'travel.order.manage'),

    -- 13. approving_officer (independent approval authority — separated from preparation)
    ('approving_officer', 'platform.company.read'),
    ('approving_officer', 'platform.branch.read'),
    ('approving_officer', 'platform.department.read'),
    ('approving_officer', 'accounting.journal.approve'),
    ('approving_officer', 'finance.payment.approve'),
    ('approving_officer', 'airlines.bsp.approve'),
    ('approving_officer', 'payroll.run.approve'),

    -- 14. external_auditor (strictly read-only — ZERO write permissions)
    ('external_auditor', 'platform.tenant.read'),
    ('external_auditor', 'platform.company.read'),
    ('external_auditor', 'platform.branch.read'),
    ('external_auditor', 'platform.department.read'),
    ('external_auditor', 'identity.role.read'),
    ('external_auditor', 'identity.permission.read'),
    ('external_auditor', 'security.audit.read'),
    ('external_auditor', 'audit.evidence.read'),

    -- 15. management_viewer (strictly read-only — ZERO write permissions)
    ('management_viewer', 'platform.tenant.read'),
    ('management_viewer', 'platform.company.read'),
    ('management_viewer', 'platform.branch.read'),
    ('management_viewer', 'platform.department.read'),
    ('management_viewer', 'reporting.financial.export')
) AS mapping(role_code, perm_code)
JOIN "platform"."roles" r ON r."code" = mapping.role_code AND r."is_system" = true
JOIN "platform"."permissions" p ON p."code" = mapping.perm_code
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
