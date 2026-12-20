import { workspaceUsageSchema } from '@erp/contracts';
import { Injectable } from '@nestjs/common';
import type {
  BranchDto,
  CompanyDto,
  CreateBranchRequest,
  CreateCompanyRequest,
  CreateDepartmentRequest,
  DepartmentDto,
  OffsetPaginatedResult,
  OrganisationListQuery,
  TenantSummaryDto,
  UpdateBranchRequest,
  UpdateCompanyRequest,
  UpdateDepartmentRequest,
} from '@erp/contracts';
import {
  BranchStatus,
  CompanyStatus,
  DepartmentStatus,
  Prisma,
  type Branch,
  type Company,
  type Department,
  type Tenant,
} from '@erp/database';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type { PlatformRepositoryPort } from '../application/platform-repository.port';
import {
  assertExpectedVersion,
  canDeactivateBranch,
  canDeactivateCompany,
  canDeactivateDepartment,
} from '../domain/organisation-lifecycle.policy';

function mapTenant(row: Tenant): TenantSummaryDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    defaultTimezone: row.defaultTimezone,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapCompany(row: Company): CompanyDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    code: row.code,
    legalName: row.legalName,
    registrationNumber: row.registrationNumber,
    baseCurrency: row.baseCurrency.trim(),
    timezone: row.timezone,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapBranch(row: Branch): BranchDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    companyId: row.companyId,
    code: row.code,
    name: row.name,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapDepartment(row: Department): DepartmentDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    companyId: row.companyId,
    branchId: row.branchId,
    code: row.code,
    name: row.name,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapPrismaConstraintError(error: unknown, resourceLabel: string): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      throw new DomainRuleViolationError({
        statusCode: 409,
        slug: 'duplicate-code',
        code: 'DUPLICATE_RESOURCE_CODE',
        message: `A ${resourceLabel} with that unique code already exists in this scope.`,
      });
    }
    if (error.code === 'P2003') {
      throw new DomainRuleViolationError({
        statusCode: 422,
        slug: 'invalid-parent-reference',
        code: 'INVALID_PARENT_REFERENCE',
        message: `Referenced parent organisation entity does not belong to this ${resourceLabel} scope.`,
      });
    }
  }
  throw error;
}

@Injectable()
export class PrismaPlatformRepository implements PlatformRepositoryPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  async usage(ctx: AuthenticatedRequestContext) {
    return this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
      const [usage] = await tx.$queryRaw<unknown[]>(Prisma.sql`
        WITH scope AS (SELECT ${ctx.tenantId}::uuid AS tenant_id,${ctx.companyId}::uuid AS company_id),
        staff AS (SELECT count(*) FILTER (WHERE m.status='active') AS active,sum(pg_column_size(m)) AS bytes FROM platform.company_memberships m JOIN scope USING(tenant_id,company_id)),
        sites AS (SELECT count(*) FILTER (WHERE b.status='active') AS active,sum(pg_column_size(b)) AS bytes FROM platform.branches b JOIN scope USING(tenant_id,company_id)),
        journals AS (SELECT count(*) FILTER (WHERE j.source_module='travel_ticketing') AS ticket_count,count(*) AS entries,sum(pg_column_size(j)) AS bytes FROM accounting.journal_entries j JOIN scope USING(tenant_id,company_id)),
        lines AS (SELECT sum(pg_column_size(l)) AS bytes FROM accounting.journal_lines l JOIN scope USING(tenant_id,company_id)),
        objects AS (SELECT digest,size FROM integration.bsp_raw_objects JOIN scope USING(tenant_id,company_id)),
        pending AS (SELECT a.digest,max(a.size) AS bytes FROM integration.bsp_attempts a JOIN scope USING(tenant_id,company_id)
          WHERE a.status='storage-pending' AND NOT EXISTS (SELECT 1 FROM objects o WHERE o.digest=a.digest) GROUP BY a.digest)
        SELECT staff.active::int AS staff, sites.active::int AS branches,journals.ticket_count::int AS tickets,journals.entries::int AS journals,
        (coalesce(staff.bytes,0)+coalesce(sites.bytes,0)+coalesce(journals.bytes,0)+coalesce(lines.bytes,0))::float8 AS "rowBytes",
        (SELECT count(*)::int FROM objects) AS files,
        (SELECT coalesce(sum(size),0)::float8 FROM objects) AS "fileBytes",
        (SELECT coalesce(sum(bytes),0)::float8 FROM pending) AS "reservedBytes",
        statement_timestamp()::text AS "measuredAt"
        FROM staff,sites,journals,lines`);
      return workspaceUsageSchema.parse(usage);
    });
  }
  async getCurrentTenant(ctx: AuthenticatedRequestContext): Promise<TenantSummaryDto | null> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: scope.tenantId } });
      return tenant ? mapTenant(tenant) : null;
    });
  }

  async listCompanies(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<CompanyDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.CompanyWhereInput = {
      tenantId: scope.tenantId,
      ...(query.status ? { status: query.status } : {}),
    };

    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.company.findMany({
          where,
          orderBy: { code: 'asc' },
          skip,
          take: query.limit,
        }),
        tx.company.count({ where }),
      ]);

      return {
        items: rows.map(mapCompany),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async findCompanyById(
    ctx: AuthenticatedRequestContext,
    companyId: string,
  ): Promise<CompanyDto | null> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const row = await tx.company.findFirst({
        where: { id: companyId, tenantId: scope.tenantId },
      });
      return row ? mapCompany(row) : null;
    });
  }

  async createCompany(
    ctx: AuthenticatedRequestContext,
    input: CreateCompanyRequest,
  ): Promise<CompanyDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const created = await tx.company.create({
          data: {
            tenantId: scope.tenantId,
            code: input.code,
            legalName: input.legalName,
            registrationNumber: input.registrationNumber ?? null,
            baseCurrency: input.baseCurrency,
            timezone: input.timezone,
            status: CompanyStatus.active,
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId: created.id,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'company',
          targetId: created.id,
          action: 'company.created',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { code: created.code, baseCurrency: created.baseCurrency.trim() },
        });

        return mapCompany(created);
      });
    } catch (error) {
      mapPrismaConstraintError(error, 'legal company');
    }
  }

  async updateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: UpdateCompanyRequest,
  ): Promise<CompanyDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.company.findFirst({
        where: { id: companyId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'company-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested legal company was not found in your authorised scope.',
        });
      }

      const verCheck = assertExpectedVersion(input.version, existing.version);
      if (!verCheck.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
          message: verCheck.message ?? 'Version mismatch.',
        });
      }

      if (input.timezone !== undefined && input.timezone !== existing.timezone) {
        const financialProfile = await tx.companyFinancialProfile.findFirst({
          where: { tenantId: scope.tenantId, companyId: existing.id },
          select: { configurationStatus: true, firstPostingLockedAt: true },
        });
        if (
          financialProfile &&
          (financialProfile.configurationStatus === 'approved' ||
            financialProfile.firstPostingLockedAt !== null)
        ) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'company-timezone-locked',
            code: 'COMPANY_TIMEZONE_LOCKED_BY_FINANCIAL_PROFILE',
            message:
              'Company timezone cannot be changed while an approved or posting-locked financial profile is active; re-open financial configuration governance first.',
          });
        }
      }

      const updated = await tx.company.update({
        where: { id: existing.id },
        data: {
          ...(input.legalName !== undefined ? { legalName: input.legalName } : {}),
          ...(input.registrationNumber !== undefined
            ? { registrationNumber: input.registrationNumber }
            : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.id,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'company',
        targetId: updated.id,
        action: 'company.updated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: { versionBefore: existing.version, versionAfter: updated.version },
      });

      return mapCompany(updated);
    });
  }

  async deactivateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    version: number,
    reason: string,
  ): Promise<CompanyDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.company.findFirst({
        where: { id: companyId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'company-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested legal company was not found in your authorised scope.',
        });
      }

      const verCheck = assertExpectedVersion(version, existing.version);
      if (!verCheck.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
          message: verCheck.message ?? 'Version mismatch.',
        });
      }

      const lifecycle = canDeactivateCompany(existing.status);
      if (!lifecycle.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'company-already-inactive',
          code: lifecycle.code ?? 'COMPANY_ALREADY_INACTIVE',
          message: lifecycle.message ?? 'Company already inactive.',
        });
      }

      const updated = await tx.company.update({
        where: { id: existing.id },
        data: {
          status: CompanyStatus.inactive,
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.id,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'company',
        targetId: updated.id,
        action: 'company.deactivated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { previousStatus: existing.status, newStatus: updated.status },
      });

      return mapCompany(updated);
    });
  }

  async listBranches(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<BranchDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.BranchWhereInput = {
      tenantId: scope.tenantId,
      ...(query.companyId ? { companyId: query.companyId } : {}),
      ...(query.status && query.status !== 'suspended' ? { status: query.status } : {}),
    };

    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.branch.findMany({
          where,
          orderBy: { code: 'asc' },
          skip,
          take: query.limit,
        }),
        tx.branch.count({ where }),
      ]);

      return {
        items: rows.map(mapBranch),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async findBranchById(
    ctx: AuthenticatedRequestContext,
    branchId: string,
  ): Promise<BranchDto | null> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const row = await tx.branch.findFirst({
        where: { id: branchId, tenantId: scope.tenantId },
      });
      return row ? mapBranch(row) : null;
    });
  }

  async createBranch(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: CreateBranchRequest,
  ): Promise<BranchDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const company = await tx.company.findFirst({
          where: { id: companyId, tenantId: scope.tenantId, status: CompanyStatus.active },
          select: { id: true },
        });
        if (!company) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'company-not-found',
            code: 'RESOURCE_NOT_FOUND',
            message: 'Target active legal company was not found in your authorised scope.',
          });
        }

        const created = await tx.branch.create({
          data: {
            tenantId: scope.tenantId,
            companyId,
            code: input.code,
            name: input.name,
            status: BranchStatus.active,
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId,
          branchId: created.id,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'branch',
          targetId: created.id,
          action: 'branch.created',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { code: created.code },
        });

        return mapBranch(created);
      });
    } catch (error) {
      mapPrismaConstraintError(error, 'branch');
    }
  }

  async updateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    input: UpdateBranchRequest,
  ): Promise<BranchDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.branch.findFirst({
        where: { id: branchId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'branch-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested operational branch was not found in your authorised scope.',
        });
      }

      const verCheck = assertExpectedVersion(input.version, existing.version);
      if (!verCheck.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
          message: verCheck.message ?? 'Version mismatch.',
        });
      }

      const updated = await tx.branch.update({
        where: { id: existing.id },
        data: {
          name: input.name,
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.companyId,
        branchId: updated.id,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'branch',
        targetId: updated.id,
        action: 'branch.updated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        metadata: { versionBefore: existing.version, versionAfter: updated.version },
      });

      return mapBranch(updated);
    });
  }

  async deactivateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    version: number,
    reason: string,
  ): Promise<BranchDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.branch.findFirst({
        where: { id: branchId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'branch-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested operational branch was not found in your authorised scope.',
        });
      }

      const verCheck = assertExpectedVersion(version, existing.version);
      if (!verCheck.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
          message: verCheck.message ?? 'Version mismatch.',
        });
      }

      const lifecycle = canDeactivateBranch(existing.status);
      if (!lifecycle.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'branch-already-inactive',
          code: lifecycle.code ?? 'BRANCH_ALREADY_INACTIVE',
          message: lifecycle.message ?? 'Branch already inactive.',
        });
      }

      const updated = await tx.branch.update({
        where: { id: existing.id },
        data: {
          status: BranchStatus.inactive,
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.companyId,
        branchId: updated.id,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'branch',
        targetId: updated.id,
        action: 'branch.deactivated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
        metadata: { previousStatus: existing.status, newStatus: updated.status },
      });

      return mapBranch(updated);
    });
  }

  async listDepartments(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<DepartmentDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.DepartmentWhereInput = {
      tenantId: scope.tenantId,
      ...(query.companyId ? { companyId: query.companyId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.status && query.status !== 'suspended' ? { status: query.status } : {}),
    };

    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.department.findMany({
          where,
          orderBy: { code: 'asc' },
          skip,
          take: query.limit,
        }),
        tx.department.count({ where }),
      ]);

      return {
        items: rows.map(mapDepartment),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async createDepartment(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: CreateDepartmentRequest,
  ): Promise<DepartmentDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const created = await tx.department.create({
          data: {
            tenantId: scope.tenantId,
            companyId,
            branchId: input.branchId ?? null,
            code: input.code,
            name: input.name,
            status: DepartmentStatus.active,
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId,
          branchId: created.branchId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'department',
          targetId: created.id,
          action: 'department.created',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { code: created.code },
        });

        return mapDepartment(created);
      });
    } catch (error) {
      mapPrismaConstraintError(error, 'department');
    }
  }

  async updateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    input: UpdateDepartmentRequest,
  ): Promise<DepartmentDto> {
    const scope = toDatabaseTenantScope(ctx);
    try {
      return await this.db.runInTenantTransaction(scope, async (tx) => {
        const existing = await tx.department.findFirst({
          where: { id: departmentId, tenantId: scope.tenantId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'department-not-found',
            code: 'RESOURCE_NOT_FOUND',
            message: 'Requested department was not found in your authorised scope.',
          });
        }

        const verCheck = assertExpectedVersion(input.version, existing.version);
        if (!verCheck.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'optimistic-lock-conflict',
            code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
            message: verCheck.message ?? 'Version mismatch.',
          });
        }

        const updated = await tx.department.update({
          where: { id: existing.id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
            version: { increment: 1 },
          },
        });

        await this.securityAudit.recordInTransaction(tx, {
          tenantId: scope.tenantId,
          companyId: updated.companyId,
          branchId: updated.branchId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'department',
          targetId: updated.id,
          action: 'department.updated',
          outcome: 'success',
          correlationId: ctx.correlationId,
          metadata: { versionBefore: existing.version, versionAfter: updated.version },
        });

        return mapDepartment(updated);
      });
    } catch (error) {
      mapPrismaConstraintError(error, 'department');
    }
  }

  async deactivateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    version: number,
    reason: string,
  ): Promise<DepartmentDto> {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const existing = await tx.department.findFirst({
        where: { id: departmentId, tenantId: scope.tenantId },
      });
      if (!existing) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'department-not-found',
          code: 'RESOURCE_NOT_FOUND',
          message: 'Requested department was not found in your authorised scope.',
        });
      }

      const verCheck = assertExpectedVersion(version, existing.version);
      if (!verCheck.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'optimistic-lock-conflict',
          code: verCheck.code ?? 'OPTIMISTIC_LOCK_CONFLICT',
          message: verCheck.message ?? 'Version mismatch.',
        });
      }

      const lifecycle = canDeactivateDepartment(existing.status);
      if (!lifecycle.allowed) {
        throw new DomainRuleViolationError({
          statusCode: 409,
          slug: 'department-already-inactive',
          code: lifecycle.code ?? 'DEPARTMENT_ALREADY_INACTIVE',
          message: lifecycle.message ?? 'Department already inactive.',
        });
      }

      const updated = await tx.department.update({
        where: { id: existing.id },
        data: {
          status: DepartmentStatus.inactive,
          version: { increment: 1 },
        },
      });

      await this.securityAudit.recordInTransaction(tx, {
        tenantId: scope.tenantId,
        companyId: updated.companyId,
        branchId: updated.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'department',
        targetId: updated.id,
        action: 'department.deactivated',
        outcome: 'success',
        correlationId: ctx.correlationId,
        reason,
      });

      return mapDepartment(updated);
    });
  }
}
