import { z } from 'zod';
import { supportTicket } from '@erp/contracts';
const country = z.enum(['MY', 'BD']);
const note = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((s) => !s.includes('\0'));
export const deskRequest = z.strictObject({
  action: z.literal('countrySupport'),
  country,
  command: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('list') }),
    z.strictObject({
      mode: z.enum(['note', 'reply']),
      ticket: z.uuid(),
      requestId: z.uuid(),
      body: note,
    }),
    z.strictObject({
      mode: z.literal('status'),
      ticket: z.uuid(),
      requestId: z.uuid(),
      status: supportTicket.shape.status,
    }),
  ]),
});
export const deskResult = z.discriminatedUnion('connected', [
  z.strictObject({ connected: z.literal(false) }),
  z.strictObject({
    connected: z.literal(true),
    cases: z.array(
      supportTicket.extend({
        notes: z.array(z.strictObject({ at: z.iso.datetime({ offset: true }), body: note })),
      }),
    ),
  }),
]);
export type DeskRequest = z.infer<typeof deskRequest>;
export type DeskResult = z.infer<typeof deskResult>;
