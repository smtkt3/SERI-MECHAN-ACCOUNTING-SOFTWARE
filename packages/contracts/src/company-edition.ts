import { z } from 'zod';

// A company binding is resolved by the API. Country defaults never grant
// subscriber access or enable a tax policy.
export const companyEditionSchema = z.enum(['MY', 'BD']);
export type CompanyEdition = z.output<typeof companyEditionSchema>;
export const companyLocaleSchema = z.discriminatedUnion('edition', [
  z.strictObject({
    edition: z.literal('MY'),
    baseCurrency: z.literal('MYR'),
    timezone: z.literal('Asia/Kuala_Lumpur'),
  }),
  z.strictObject({
    edition: z.literal('BD'),
    baseCurrency: z.literal('BDT'),
    timezone: z.literal('Asia/Dhaka'),
  }),
]);
export type CompanyLocale = z.output<typeof companyLocaleSchema>;

// Published editions are an independent allowlist. Adding an edition to
// the local API must never make it available for subscriptions implicitly.
export const subscriberEditionSchema = companyEditionSchema.extract(['MY']);

export {
  dhakaRecordOperation,
  dhakaStaffOperation,
  dhakaCustomRolePrefix,
  dhakaBspDefaults,
} from './workspace-operation';
