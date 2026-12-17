import { z } from 'zod';

export const myInvoisEnvironmentSchema = z.enum(['sandbox', 'production']);
export type MyInvoisEnvironment = z.output<typeof myInvoisEnvironmentSchema>;

export const companyPortalSettingsSchema = z.strictObject({
  myInvoisEnvironment: myInvoisEnvironmentSchema,
  version: z.number().int().min(0).max(2147483647),
});
export type CompanyPortalSettings = z.output<typeof companyPortalSettingsSchema>;

export const updateCompanyPortalSettingsSchema = companyPortalSettingsSchema.extend({
  version: z.number().int().min(0).max(2147483646),
});
export type UpdateCompanyPortalSettings = z.output<typeof updateCompanyPortalSettingsSchema>;

const providerUid = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{8,100}$/);
export const MyInvoisSandboxStatusQuerySchema = z.strictObject({
  submissionUid: providerUid,
  documentUid: providerUid,
  revision: z.coerce.number().int().positive().max(2_147_483_647),
});
export interface MyInvoisSandboxStatus {
  submissionUid: string;
  documentUid: string;
  status: 'Submitted' | 'Valid' | 'Invalid' | 'Cancelled';
  checkedAt: string;
}
