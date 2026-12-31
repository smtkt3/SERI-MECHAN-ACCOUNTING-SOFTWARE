import { receiptRateSchema } from './receipt-pricing';
import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';
import { NonNegativeMonetaryAmountStringSchema } from './money';

const text = (max: number) => z.string().trim().min(1).max(max);
const website = z.url({ protocol: /^https?$/ }).max(200);
const percentage = z.string().regex(/^(?:(?:[0-9]|[1-9][0-9])(?:\.[0-9]{1,6})?|100(?:\.0{1,6})?)$/);
const contact = {
  email: z.email().max(200).optional(),
  fax: text(35).optional(),
  website: website.optional(),
  address: text(500).optional(),
};

export const routeFeeSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('auto') }),
  z.strictObject({ mode: z.literal('fixed'), amount: NonNegativeMonetaryAmountStringSchema }),
  z.strictObject({ mode: z.literal('percentage'), rate: receiptRateSchema }),
]);
export type RouteFee = z.infer<typeof routeFeeSchema>;

export const masterDetailsSchema = z.strictObject({
  fullName: text(140).optional(),
  ...contact,
  phone: text(35).optional(),
  sectorId: z.uuid().optional(),
  carrierId: z.uuid().optional(),
  costPrice: NonNegativeMonetaryAmountStringSchema.optional(),
  sellPrice: NonNegativeMonetaryAmountStringSchema.optional(),
  routeFee: routeFeeSchema.optional(),
  commissionRate: receiptRateSchema.optional(),
  sourceCommissions: z.record(z.uuid(), receiptRateSchema).optional(),
  referenceFare: NonNegativeMonetaryAmountStringSchema.optional(),
  taxAmount: NonNegativeMonetaryAmountStringSchema.optional(),
  taxPercent: percentage.optional(),
  flightType: z.enum(['domestic', 'international']).optional(),
  accountId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
});
export type MasterDetails = z.output<typeof masterDetailsSchema>;

const identityDocument = z
  .strictObject({
    number: text(40),
    issued: IsoDateStringSchema.optional(),
    expires: IsoDateStringSchema.optional(),
  })
  .refine(({ issued, expires }) => !issued || !expires || issued <= expires, {
    path: ['expires'],
    error: 'The expiry date must follow the issue date.',
  });
export const partyProfileSchema = z.strictObject({
  ...contact,
  margin: NonNegativeMonetaryAmountStringSchema.optional(),
  specialAgent: z.boolean().optional(),
  registrationDate: IsoDateStringSchema.optional(),
  birthDate: IsoDateStringSchema.optional(),
  sectorId: z.uuid().optional(),
  relation: z.enum(['father', 'spouse', 'guardian']).optional(),
  relativeName: text(140).optional(),
  motherName: text(140).optional(),
  gender: z.enum(['female', 'male', 'other', 'prefer_not_to_say']).optional(),
  profession: text(100).optional(),
  permanentAddress: text(500).optional(),
  note: text(500).optional(),
  nationalId: text(40).optional(),
  passport: identityDocument.optional(),
  visa: identityDocument.optional(),
});
export type PartyProfile = z.output<typeof partyProfileSchema>;
export interface PartyProfileRecord {
  profile: PartyProfile;
  version: number;
}

export const assetEntrySchema = z
  .strictObject({
    operationId: z.uuid(),
    name: text(140),
    purchaseDate: IsoDateStringSchema,
    cost: NonNegativeMonetaryAmountStringSchema.refine((value) => /[1-9]/.test(value)),
    depreciationPercent: percentage,
    debitAccountId: z.uuid(),
    creditAccountId: z.uuid(),
    status: z.enum(['draft', 'archived']).default('draft'),
  })
  .refine(({ debitAccountId, creditAccountId }) => debitAccountId !== creditAccountId, {
    path: ['creditAccountId'],
    error: 'Choose different debit and credit accounts.',
  });
export const assetRevisionSchema = assetEntrySchema
  .safeExtend({
    id: z.uuid().optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .refine(({ id, expectedVersion, status }) =>
    id ? Boolean(expectedVersion) : !expectedVersion && status === 'draft',
  );
export type AssetRevision = z.output<typeof assetRevisionSchema>;
export const assetRegisterQuerySchema = z
  .strictObject({
    from: IsoDateStringSchema.optional(),
    to: IsoDateStringSchema.optional(),
    status: z.enum(['draft', 'archived']).optional(),
    search: z.string().trim().max(100).optional(),
    assetId: z.string().trim().max(36).optional(),
    name: z.string().trim().max(140).optional(),
    purchaseDate: IsoDateStringSchema.optional(),
    cost: NonNegativeMonetaryAmountStringSchema.optional(),
    depreciationPercent: percentage.optional(),
    presentValue: NonNegativeMonetaryAmountStringSchema.optional(),
    sort: z
      .enum(['id', 'purchaseDate', 'name', 'cost', 'depreciationPercent', 'presentValue', 'status'])
      .optional(),
    direction: z.enum(['asc', 'desc']).optional(),
    cursor: z.uuid().optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to);
export type AssetRegisterQuery = z.output<typeof assetRegisterQuerySchema>;
const assetRecordSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  name: z.string(),
  purchaseDate: IsoDateStringSchema,
  cost: NonNegativeMonetaryAmountStringSchema,
  currency: z.string().length(3),
  depreciationPercent: percentage,
  debitAccountId: z.uuid(),
  creditAccountId: z.uuid(),
  debitAccountName: z.string(),
  creditAccountName: z.string(),
  enteredBy: z.string().nullable(),
  status: z.enum(['draft', 'archived']),
});
export const assetRegisterSchema = z.object({
  items: z.array(assetRecordSchema),
  nextCursor: z.uuid().nullable(),
});
export type AssetEntry = z.output<typeof assetRecordSchema>;
export type AssetRegister = z.output<typeof assetRegisterSchema>;
