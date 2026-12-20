import type {
  WorkspaceUsage,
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
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const PLATFORM_REPOSITORY = Symbol('PLATFORM_REPOSITORY');

export interface PlatformRepositoryPort {
  usage(ctx: AuthenticatedRequestContext): Promise<WorkspaceUsage>;
  getCurrentTenant(ctx: AuthenticatedRequestContext): Promise<TenantSummaryDto | null>;

  listCompanies(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<CompanyDto>>;
  findCompanyById(ctx: AuthenticatedRequestContext, companyId: string): Promise<CompanyDto | null>;
  createCompany(ctx: AuthenticatedRequestContext, input: CreateCompanyRequest): Promise<CompanyDto>;
  updateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: UpdateCompanyRequest,
  ): Promise<CompanyDto>;
  deactivateCompany(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    version: number,
    reason: string,
  ): Promise<CompanyDto>;

  listBranches(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<BranchDto>>;
  findBranchById(ctx: AuthenticatedRequestContext, branchId: string): Promise<BranchDto | null>;
  createBranch(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: CreateBranchRequest,
  ): Promise<BranchDto>;
  updateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    input: UpdateBranchRequest,
  ): Promise<BranchDto>;
  deactivateBranch(
    ctx: AuthenticatedRequestContext,
    branchId: string,
    version: number,
    reason: string,
  ): Promise<BranchDto>;

  listDepartments(
    ctx: AuthenticatedRequestContext,
    query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<DepartmentDto>>;
  createDepartment(
    ctx: AuthenticatedRequestContext,
    companyId: string,
    input: CreateDepartmentRequest,
  ): Promise<DepartmentDto>;
  updateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    input: UpdateDepartmentRequest,
  ): Promise<DepartmentDto>;
  deactivateDepartment(
    ctx: AuthenticatedRequestContext,
    departmentId: string,
    version: number,
    reason: string,
  ): Promise<DepartmentDto>;
}
