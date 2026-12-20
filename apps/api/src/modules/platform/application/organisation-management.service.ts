import { Inject, Injectable } from '@nestjs/common';
import type {
  BranchDto,
  CompanyDto,
  CreateBranchRequest,
  CreateCompanyRequest,
  CreateDepartmentRequest,
  DeactivateEntityRequest,
  DepartmentDto,
  OffsetPaginatedResult,
  OrganisationListQuery,
  TenantSummaryDto,
  UpdateBranchRequest,
  UpdateCompanyRequest,
  UpdateDepartmentRequest,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { PLATFORM_REPOSITORY, type PlatformRepositoryPort } from './platform-repository.port';

@Injectable()
export class OrganisationManagementService {
  constructor(
    @Inject(PLATFORM_REPOSITORY)
    private readonly repo: PlatformRepositoryPort,
    private readonly authz: AuthorizationPolicyService,
  ) {}

  usage(ctx: AuthenticatedRequestContext) {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.company.update',
      minScope: 'company',
      isWrite: false,
    });
    if (
      ctx.scopeLevel !== 'company' ||
      !ctx.companyId ||
      !ctx.tenantId ||
      ctx.branchView?.id ||
      ctx.branchId ||
      ctx.sectionAccess?.branchIds !== undefined ||
      ctx.sectionAccess?.scope === 'branch'
    )
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'company-usage-denied',
        code: 'COMPANY_USAGE_DENIED',
        message: 'Company-wide access is required.',
      });
    return this.repo.usage(ctx);
  }
  listAuthorisedTenants(ctx: AuthenticatedRequestContext): readonly {
    id: string;
    code: string;
    name: string;
    status: string;
    membershipStatus: string;
  }[] {
    this.authz.assertAuthorized(ctx, { permission: 'platform.tenant.read' });
    return ctx.memberships.tenantMemberships
      .filter((tm) => tm.membershipStatus === 'active' && tm.tenantStatus === 'active')
      .map((tm) => ({
        id: tm.tenantId,
        code: tm.tenantCode,
        name: tm.tenantName,
        status: tm.tenantStatus,
        membershipStatus: tm.membershipStatus,
      }));
  }

  async getCurrentTenant(ctx: AuthenticatedRequestContext): Promise<TenantSummaryDto> {
    this.authz.assertAuthorized(ctx, { permission: 'platform.tenant.read' });
    const tenant = await this.repo.getCurrentTenant(ctx);
    if (!tenant) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'tenant-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested tenant was not found in your authorised scope.',
      });
    }
    return tenant;
  }

  async listCompanies(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<CompanyDto>> {
    this.authz.assertAuthorized(ctx, { permission: 'platform.company.read', minScope: 'company' });
    return this.repo.listCompanies(ctx, query);
  }

  async getCompanyById(ctx: AuthenticatedRequestContext, companyId: string): Promise<CompanyDto> {
    this.authz.assertAuthorized(ctx, { permission: 'platform.company.read', minScope: 'company' });
    const company = await this.repo.findCompanyById(ctx, companyId);
    if (!company) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'company-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested legal company was not found in your authorised scope.',
      });
    }
    return company;
  }

  async createCompany(
    ctx: AuthenticatedRequestContext,
    input: CreateCompanyRequest,
  ): Promise<CompanyDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.company.create',
      minScope: 'tenant',
      isWrite: true,
    });
    return this.repo.createCompany(ctx, input);
  }

  async updateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: UpdateCompanyRequest,
  ): Promise<CompanyDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.company.update',
      minScope: 'company',
      isWrite: true,
    });
    if (ctx.companyId && ctx.companyId !== companyId) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'company-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested legal company was not found in your authorised scope.',
      });
    }
    return this.repo.updateCompany(ctx, companyId, input);
  }

  async deactivateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: DeactivateEntityRequest,
  ): Promise<CompanyDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.company.deactivate',
      minScope: 'tenant',
      isWrite: true,
    });
    return this.repo.deactivateCompany(ctx, companyId, input.version, input.reason);
  }

  async listBranches(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<BranchDto>> {
    this.authz.assertAuthorized(ctx, { permission: 'platform.branch.read', minScope: 'branch' });
    return this.repo.listBranches(ctx, query);
  }

  async getBranchById(ctx: AuthenticatedRequestContext, branchId: string): Promise<BranchDto> {
    this.authz.assertAuthorized(ctx, { permission: 'platform.branch.read', minScope: 'branch' });
    const branch = await this.repo.findBranchById(ctx, branchId);
    if (!branch) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'branch-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested operational branch was not found in your authorised scope.',
      });
    }
    return branch;
  }

  async createBranch(
    ctx: AuthenticatedRequestContext,
    input: CreateBranchRequest,
  ): Promise<BranchDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.branch.create',
      minScope: 'company',
      isWrite: true,
    });
    const targetCompanyId = this.resolveTargetCompanyId(ctx, input.companyId);
    return this.repo.createBranch(ctx, targetCompanyId, input);
  }

  async updateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    input: UpdateBranchRequest,
  ): Promise<BranchDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.branch.update',
      minScope: 'branch',
      isWrite: true,
    });
    if (ctx.branchId && ctx.branchId !== branchId) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'branch-not-found',
        code: 'RESOURCE_NOT_FOUND',
        message: 'Requested operational branch was not found in your authorised scope.',
      });
    }
    return this.repo.updateBranch(ctx, branchId, input);
  }

  async deactivateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    input: DeactivateEntityRequest,
  ): Promise<BranchDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.branch.deactivate',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.deactivateBranch(ctx, branchId, input.version, input.reason);
  }

  async listDepartments(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<DepartmentDto>> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.department.read',
      minScope: 'branch',
    });
    return this.repo.listDepartments(ctx, query);
  }

  async createDepartment(
    ctx: AuthenticatedRequestContext,
    input: CreateDepartmentRequest,
  ): Promise<DepartmentDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.department.manage',
      minScope: 'company',
      isWrite: true,
    });
    const targetCompanyId = this.resolveTargetCompanyId(ctx, input.companyId);
    return this.repo.createDepartment(ctx, targetCompanyId, input);
  }

  async updateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    input: UpdateDepartmentRequest,
  ): Promise<DepartmentDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.department.manage',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.updateDepartment(ctx, departmentId, input);
  }

  async deactivateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    input: DeactivateEntityRequest,
  ): Promise<DepartmentDto> {
    this.authz.assertAuthorized(ctx, {
      permission: 'platform.department.manage',
      minScope: 'company',
      isWrite: true,
    });
    return this.repo.deactivateDepartment(ctx, departmentId, input.version, input.reason);
  }

  private resolveTargetCompanyId(
    ctx: AuthenticatedRequestContext,
    requestedCompanyId?: string,
  ): string {
    if (ctx.companyId) {
      if (requestedCompanyId && requestedCompanyId !== ctx.companyId) {
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'cross-company-operation-denied',
          code: 'CROSS_COMPANY_OPERATION_DENIED',
          message: 'Cannot manage resources outside your active legal company scope.',
        });
      }
      return ctx.companyId;
    }
    if (!requestedCompanyId) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        slug: 'company-id-required',
        code: 'COMPANY_ID_REQUIRED',
        message: 'A target companyId is required when operating at tenant scope.',
      });
    }
    return requestedCompanyId;
  }
}
