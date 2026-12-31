import { z } from 'zod';

export const flightCommand = z.strictObject({
  action: z.literal('flight'),
  asOf: z.iso.date(),
  confirm: z
    .strictObject({
      operation: z.uuid(),
      state: z.enum(['flown', 'unverified', 'no-show', 'cancelled']),
      reason: z
        .string()
        .trim()
        .min(3)
        .max(240)
        .regex(/^[^\r\n\0]*$/),
      selected: z
        .array(
          z.strictObject({
            sale: z.uuid(),
            line: z.int().positive(),
            ticket: z.string().regex(/^\d{8,13}$/),
            travel: z.iso.date(),
            version: z.int().nonnegative(),
          }),
        )
        .min(1)
        .max(100),
    })
    .optional(),
});
export type FlightCommand = z.infer<typeof flightCommand>;
export type FlightChange = NonNullable<FlightCommand['confirm']>;
export type FlightStatus =
  Exclude<FlightChange['state'], 'unverified'> | 'floating' | 'review' | 'refunded' | 'credit';
export interface FlightEvent {
  state: FlightChange['state'];
  reason: string;
  by: string;
  at: string;
  ticket: string;
  travel: string;
}
export interface FlightRow {
  sale: string;
  line: number;
  number: string;
  branch: string;
  issue: string;
  due: string;
  travel: string;
  source: string;
  sector: string;
  airline: string;
  party: string;
  name: string;
  kind: string;
  phone: string;
  staff: string;
  booking: string;
  groupName?: string;
  refundCredit?: string | null;
  margin?: string | null;
  ticket: string;
  pnr: string;
  passenger: string;
  gross: string;
  paid: string;
  applied: string;
  balance: string;
  funded?: string;
  status: FlightStatus;
  version: number;
  history: FlightEvent[];
}
export interface FlightStatement {
  asOf: string;
  currency: string;
  canVerify: boolean;
  rows: FlightRow[];
  ledger?: string;
  outstanding: string;
}
