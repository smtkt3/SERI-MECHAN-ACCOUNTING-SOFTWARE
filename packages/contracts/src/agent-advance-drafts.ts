import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';
import { NonNegativeMonetaryAmountStringSchema } from './money';

export const AgentAdvanceQuerySchema = z.strictObject({
  code: z.string().trim().min(1).max(40),
});
export const AgentAdvanceTermsSchema = z
  .strictObject({
    date: IsoDateStringSchema,
    cash: NonNegativeMonetaryAmountStringSchema,
    bank: NonNegativeMonetaryAmountStringSchema,
    reference: z.string().trim().min(1).max(120),
  })
  .refine((value) => /[1-9]/.test(value.cash + value.bank), {
    path: ['cash'],
    error: 'Enter a cash or bank amount greater than zero.',
  });
export const AgentAdvanceDraftSchema = AgentAdvanceQuerySchema.extend({
  operationId: z.uuid(),
  advance: AgentAdvanceTermsSchema,
});
export type AgentAdvanceTerms = z.infer<typeof AgentAdvanceTermsSchema>;
export type AgentAdvanceCommand = z.infer<typeof AgentAdvanceDraftSchema>;
export interface AgentAdvanceDraft {
  id: string;
  currency: string;
  amount: string;
  advance: AgentAdvanceTerms;
}
