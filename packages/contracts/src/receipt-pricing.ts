import { z } from 'zod';
import { NonNegativeMonetaryAmountStringSchema as amount } from './money';

export const receiptRateSchema = z
  .string()
  .regex(/^(?:[0-9]|[1-9][0-9])(?:\.[0-9]{1,4})?$|^100(?:\.0{1,4})?$/);
export const receiptPricingSchema = z.strictObject({
  version: z.int().nonnegative(),
  mode: z.enum(['manual', 'calculator']),
  aitBasis: z.enum(['off', 'commission', 'eligible']),
  aitRate: receiptRateSchema,
});
export const saveReceiptPricingSchema = receiptPricingSchema.extend({ operationId: z.uuid() });
export type ReceiptPricing = z.infer<typeof receiptPricingSchema>;
export const manualPricing: ReceiptPricing = {
  version: 0,
  mode: 'manual',
  aitBasis: 'off',
  aitRate: '0',
};
export const ticketCalculationSchema = z.strictObject({
  mode: z.literal('calculator'),
  version: z.int().positive(),
  fare: amount,
  tax: amount,
  commissionRate: receiptRateSchema,
  commission: amount,
  aitBasis: receiptPricingSchema.shape.aitBasis,
  aitRate: receiptRateSchema,
  aitBase: amount,
  ait: amount,
});
export type TicketCalculation = z.infer<typeof ticketCalculationSchema>;
export const commissionQuerySchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date(), branch: z.uuid().optional() })
  .refine((q) => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) <= 365 * 86400000);
export const commissionReportSchema = z.strictObject({
  rows: z.array(
    z.strictObject({
      id: z.uuid(),
      receipt: z.string(),
      day: z.iso.date(),
      ticket: z.string(),
      source: z.string(),
      carrier: z.string(),
      staff: z.string(),
      branch: z.string(),
      sell: amount,
      cost: amount,
      ticketTax: amount,
      pricing: ticketCalculationSchema.nullable(),
      refund: amount,
      services: z.string().regex(/^-?\d+(?:\.\d+)?$/),
      serviceCost: z.string().regex(/^-?\d+(?:\.\d+)?$/),
      journal: z.uuid().nullable(),
    }),
  ),
});
export type CommissionReport = z.infer<typeof commissionReportSchema>;
