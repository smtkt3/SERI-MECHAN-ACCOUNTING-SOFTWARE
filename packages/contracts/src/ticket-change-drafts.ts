import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';
import { MonetaryAmountStringSchema, NonNegativeMonetaryAmountStringSchema } from './money';

const ticketNumber = z.string().regex(/^\d{8,18}$/);
const newTicket = z.string().regex(/^\d{8,13}$/);
const ticketChangeShape = {
  originalTicket: ticketNumber,
  reference: z.string().trim().min(1).max(120),
  changeDate: IsoDateStringSchema,
  fareDifference: MonetaryAmountStringSchema,
  taxDifference: MonetaryAmountStringSchema,
  airlinePenalty: NonNegativeMonetaryAmountStringSchema,
  penaltyBearer: z.enum(['customer', 'agency']),
  agencyFee: NonNegativeMonetaryAmountStringSchema,
};

export const TicketChangeInputSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...ticketChangeShape,
      kind: z.literal('reissue'),
      linkedTicket: newTicket,
    }),
    z.strictObject({ ...ticketChangeShape, kind: z.literal('void'), linkedTicket: z.literal('') }),
    z.strictObject({ ...ticketChangeShape, kind: z.literal('emd'), linkedTicket: newTicket }),
  ])
  .superRefine((value, context) => {
    if (value.linkedTicket === value.originalTicket) {
      context.addIssue({
        code: 'custom',
        path: ['linkedTicket'],
        message: 'Enter a different document number.',
      });
    }
    if (
      value.kind === 'void' &&
      [value.fareDifference, value.taxDifference].some(
        (part) => !part.startsWith('-') && /[1-9]/.test(part),
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['fareDifference'],
        message: 'Enter void credits as negative fare and tax differences.',
      });
    }
    if (
      value.kind === 'emd' &&
      [value.fareDifference, value.taxDifference].some((part) => part.startsWith('-'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['fareDifference'],
        message: 'Enter positive charges for a new EMD.',
      });
    }
  });

export const TicketChangeRequestSchema = z.strictObject({
  operationId: z.uuid(),
  change: TicketChangeInputSchema,
});
export type TicketChangeRequest = z.infer<typeof TicketChangeRequestSchema>;
export type TicketChangeInput = z.infer<typeof TicketChangeInputSchema>;
export interface TicketChangeDraft {
  id: string;
  recordedAt: string;
  currency: string;
  customerChange: string;
  details: TicketChangeInput;
}
