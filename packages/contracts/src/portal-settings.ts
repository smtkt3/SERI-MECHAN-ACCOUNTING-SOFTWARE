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
