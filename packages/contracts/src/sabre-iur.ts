import { z } from 'zod';
import { ticketSaleDraftSchema } from './ticketing';

const pcc = z.string().regex(/^[A-Z0-9]{4}$/);
const customerCode = z.string().regex(/^[A-Z0-9][A-Z0-9.*_-]{0,39}$/);
export const iurFeedSchema = z.strictObject({
  tenantId: z.uuid(),
  companyId: z.uuid(),
  pcc,
  environment: z.enum(['CERT', 'PROD']),
  actorSubject: z.uuid(),
});
export type IurFeed = z.output<typeof iurFeedSchema>;
export const iurDeliverySchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  pcc: pcc.nullable(),
  reference: z
    .string()
    .regex(/^[A-Z0-9]{6}$/)
    .nullable(),
  transaction: z
    .string()
    .regex(/^[A-Z0-9]$/)
    .nullable(),
  customerCodes: z.array(customerCode).max(8),
  warnings: z
    .array(
      z.enum([
        'layout',
        'counts',
        'ticket',
        'customer',
        'mixed-documents',
        'conjunction',
        'exchange',
        'reprint',
      ]),
    )
    .max(8),
  tickets: z
    .array(
      z.strictObject({
        serial: z.string().regex(/^\d{10}$/),
        carrier: z.string().regex(/^[A-Z0-9]{2}$/),
        passenger: z.string().min(1).max(64),
        category: z.enum(['adult', 'child', 'infant']),
      }),
    )
    .max(60),
});
export type IurDelivery = z.output<typeof iurDeliverySchema>;
export const iurItemSchema = z.object({
  id: z.uuid(),
  receivedAt: z.iso.datetime({ offset: true }),
  record: iurDeliverySchema,
  environment: z.enum(['CERT', 'PROD']),
  saleId: z.uuid().nullable(),
  customer: z
    .object({ id: z.uuid(), code: z.string(), name: z.string(), kind: z.enum(['direct', 'agent']) })
    .nullable(),
});
export type IurItem = z.output<typeof iurItemSchema>;
export const iurPageSchema = z.object({
  enabled: z.boolean(),
  items: z.array(iurItemSchema).max(30),
  nextCursor: z.uuid().nullable(),
});
export type IurPage = z.output<typeof iurPageSchema>;
export const iurPageQuerySchema = z.strictObject({ cursor: z.uuid().optional() });
export const iurDraftSchema = z.strictObject({
  operationId: z.uuid(),
  originalIssueConfirmed: z.literal(true),
  draft: ticketSaleDraftSchema,
});
export type IurDraft = z.output<typeof iurDraftSchema>;
export function iurCanPrepare(item: IurItem) {
  return (
    item.environment === 'PROD' &&
    !item.saleId &&
    item.record.transaction === '1' &&
    Boolean(item.record.pcc && item.record.reference && item.record.tickets.length) &&
    item.record.warnings.every((warning) => warning === 'customer')
  );
}
