import { z } from 'zod';

const id = z.uuid().transform((value) => value.toLowerCase());
const date = z.iso.date().refine((value) => !value.startsWith('0000-'));
const localDateTime = z.iso
  .datetime({ local: true, precision: -1 })
  .refine((value) => value.length === 16 && !value.startsWith('0000-'));
const text = (length: number) => z.string().trim().min(1).max(length);
const money = z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/);
const positive = money.refine((value) => /[1-9]/.test(value));
const count = z.string().regex(/^(?:0|[1-9]\d{0,5})$/);
const quantity = count.refine((value) => value !== '0');
const common = { entryDate: date, note: text(1000).optional() };
const line = { description: text(500), quantity, unitAmount: positive };
const travelFields = {
  agentId: id.optional(),
  sectorId: id.optional(),
  carrierId: id.optional(),
  passengerName: text(160),
  lines: z.array(z.strictObject(line)).min(1).max(150),
  discount: money,
  taxAmount: money,
};

export const commercialKindSchema = z.enum(['hotel', 'incentive', 'quotation', 'tax-invoice']);
export const commercialDraftSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...common,
      kind: z.literal('hotel'),
      clientName: text(160),
      clientList: text(1000).optional(),
      address: text(500).optional(),
      contact: text(80).optional(),
      email: z.email().max(254).optional(),
      nationality: text(80).optional(),
      hotelId: id,
      roomType: text(100).optional(),
      bookingRef: text(100).optional(),
      fileNo: text(100).optional(),
      rooms: quantity,
      beds: count.optional(),
      adults: count.optional(),
      children: count.optional(),
      checkIn: date,
      checkOut: date,
      costAmount: money,
      costAccountId: id.optional(),
      sellingAmount: positive,
      sellingAccountId: id.optional(),
    })
    .refine((value) => value.checkIn < value.checkOut, {
      path: ['checkOut'],
      error: 'Check-out must be after check-in.',
    }),
  z.strictObject({
    ...common,
    kind: z.literal('incentive'),
    name: text(160),
    term: text(120).optional(),
    taxId: text(80).optional(),
    address: text(500).optional(),
    paymentReported: z.boolean(),
    lines: z
      .array(z.strictObject({ ...line, taxAmount: money }))
      .min(1)
      .max(150),
  }),
  z
    .strictObject({
      ...common,
      ...travelFields,
      kind: z.literal('quotation'),
      departureDate: date,
      returnDate: date.optional(),
      status: z.enum(['draft', 'sent', 'accepted', 'declined', 'expired']),
      proposedAdvance: money,
    })
    .refine((value) => !value.returnDate || value.returnDate >= value.departureDate, {
      path: ['returnDate'],
      error: 'Return date must be on or after departure.',
    }),
  z
    .strictObject({
      ...common,
      ...travelFields,
      kind: z.literal('tax-invoice'),
      departureDateTime: localDateTime.optional(),
      returnDateTime: localDateTime.optional(),
      status: z.enum(['draft', 'ready_for_review']),
      advanceAmount: money,
    })
    .refine(
      ({ departureDateTime, returnDateTime }) =>
        !returnDateTime || Boolean(departureDateTime && departureDateTime <= returnDateTime),
      {
        path: ['returnDateTime'],
        error: 'Return date and time must be on or after departure.',
      },
    ),
]);

export const commercialSaveSchema = z
  .strictObject({
    operationId: id,
    documentId: id.optional(),
    expectedRevision: z.number().int().min(1).max(2147483646).optional(),
    draft: commercialDraftSchema,
  })
  .refine((value) => Boolean(value.documentId) === Boolean(value.expectedRevision));

export const commercialListSchema = z
  .strictObject({
    kind: commercialKindSchema,
    cursor: id.optional(),
    search: z.string().trim().max(100).optional(),
    from: date.optional(),
    to: date.optional(),
    sectorId: id.optional(),
    carrierId: id.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['to'],
    error: 'The end date must follow or equal the start date.',
  });
export const commercialPathSchema = z.strictObject({ id });
const totals = z.strictObject({
  gross: money,
  tax: money,
  net: money,
  balance: money,
  advance: money.optional(),
  nights: z.string().regex(/^\d+$/).optional(),
});
const summary = z.strictObject({
  id,
  approvalRequestId: id.optional(),
  approvalState: z.enum(['pending', 'awaiting_second', 'approved', 'posting_blocked']).optional(),
  workflowId: id.optional(),
  journalNumber: z.string().optional(),
  kind: commercialKindSchema,
  number: z.string(),
  revision: z.number().int().positive(),
  title: z.string(),
  date,
  status: z.string(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  sector: z.string().optional(),
  carrier: z.string().optional(),
  totals,
});
export const commercialRecordSchema = summary.extend({ draft: commercialDraftSchema });
export const commercialRegisterSchema = z.strictObject({
  items: z.array(summary),
  nextCursor: id.nullable(),
});
export type CommercialKind = z.output<typeof commercialKindSchema>;
export type CommercialDraft = z.output<typeof commercialDraftSchema>;
export type CommercialRecord = z.output<typeof commercialRecordSchema>;
export type CommercialRegister = z.output<typeof commercialRegisterSchema>;
