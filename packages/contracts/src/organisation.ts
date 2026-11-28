import { z } from 'zod';

const CODE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}[a-zA-Z0-9]$/;
const ISO4217_REGEX = /^[A-Z]{3}$/;

export const UuidParamSchema = z.uuid('Must be a valid UUID.');

// --- Tenants ---
export const TenantSummaryDtoSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(['active', 'suspended', 'inactive']),
  defaultTimezone: z.string(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type TenantSummaryDto = z.infer<typeof TenantSummaryDtoSchema>;

// --- Companies ---
export const CompanyDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  code: z.string(),
  legalName: z.string(),
  registrationNumber: z.string().nullable(),
  baseCurrency: z.string().length(3),
  timezone: z.string(),
  status: z.enum(['active', 'suspended', 'inactive']),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CompanyDto = z.infer<typeof CompanyDtoSchema>;

export const CreateCompanyRequestSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(CODE_REGEX, 'Company code must be alphanumeric with optional "-" or "_".'),
  legalName: z.string().trim().min(2).max(250),
  registrationNumber: z.string().trim().min(1).max(64).optional(),
  baseCurrency: z
    .string()
    .trim()
    .regex(ISO4217_REGEX, 'Base currency must be an ISO-4217 3-letter uppercase code.')
    .default('MYR'),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kuala_Lumpur'),
});
export type CreateCompanyRequest = z.infer<typeof CreateCompanyRequestSchema>;

export const UpdateCompanyRequestSchema = z
  .object({
    legalName: z.string().trim().min(2).max(250).optional(),
    registrationNumber: z.string().trim().min(1).max(64).nullable().optional(),
    timezone: z.string().trim().min(2).max(64).optional(),
    version: z.number().int().positive(),
  })
  .refine(
    (v) =>
      v.legalName !== undefined || v.registrationNumber !== undefined || v.timezone !== undefined,
    { error: 'At least one mutable company field must be supplied.' },
  );
export type UpdateCompanyRequest = z.infer<typeof UpdateCompanyRequestSchema>;

export const DeactivateEntityRequestSchema = z.object({
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});
export type DeactivateEntityRequest = z.infer<typeof DeactivateEntityRequestSchema>;

// --- Branches ---
export const BranchDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  companyId: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(['active', 'inactive']),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type BranchDto = z.infer<typeof BranchDtoSchema>;

export const CreateBranchRequestSchema = z.object({
  companyId: z.uuid().optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(CODE_REGEX, 'Branch code must be alphanumeric with optional "-" or "_".'),
  name: z.string().trim().min(2).max(200),
});
export type CreateBranchRequest = z.infer<typeof CreateBranchRequestSchema>;

export const UpdateBranchRequestSchema = z.object({
  name: z.string().trim().min(2).max(200),
  version: z.number().int().positive(),
});
export type UpdateBranchRequest = z.infer<typeof UpdateBranchRequestSchema>;

// --- Departments ---
export const DepartmentDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  companyId: z.uuid(),
  branchId: z.uuid().nullable(),
  code: z.string(),
  name: z.string(),
  status: z.enum(['active', 'inactive']),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DepartmentDto = z.infer<typeof DepartmentDtoSchema>;

export const CreateDepartmentRequestSchema = z.object({
  companyId: z.uuid().optional(),
  branchId: z.uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(CODE_REGEX, 'Department code must be alphanumeric with optional "-" or "_".'),
  name: z.string().trim().min(2).max(200),
});
export type CreateDepartmentRequest = z.infer<typeof CreateDepartmentRequestSchema>;

export const UpdateDepartmentRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(200).optional(),
    branchId: z.uuid().nullable().optional(),
    version: z.number().int().positive(),
  })
  .refine((v) => v.name !== undefined || v.branchId !== undefined, {
    error: 'At least one mutable department field must be supplied.',
  });
export type UpdateDepartmentRequest = z.infer<typeof UpdateDepartmentRequestSchema>;

export const OrganisationListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(['active', 'suspended', 'inactive']).optional(),
  companyId: z.uuid().optional(),
  branchId: z.uuid().optional(),
});
export type OrganisationListQuery = z.infer<typeof OrganisationListQuerySchema>;

export interface OffsetPaginatedResult<TItem> {
  readonly items: readonly TItem[];
  readonly pagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
}
