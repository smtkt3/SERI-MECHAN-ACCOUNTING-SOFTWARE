import { z } from 'zod';
export const portals = ['MY', 'BD', 'Admin'] as const;
export const slots = ['09:00', '18:00'] as const;
const times = z.array(z.enum(slots)).max(2);
export const scheduleSchema = z.strictObject({ MY: times, BD: times, Admin: times });
export type MailSchedule = z.infer<typeof scheduleSchema>;
export const mailRequest = z.strictObject({
  action: z.literal('localBriefing'),
  schedule: scheduleSchema.optional(),
});
const result = z
  .object({
    slot: z.enum(['trial', ...slots]),
    status: z.enum([
      'Unavailable',
      'Unconfirmed',
      'Throttled',
      'Accepted',
      'Rejected',
      'delivered',
      'failed',
      'bounced',
      'suppressed',
    ]),
    at: z.iso.datetime(),
  })
  .nullable();
export const mailView = z.object({
  schedule: scheduleSchema,
  running: z.boolean(),
  last: z.object({ MY: result, BD: result, Admin: result }),
});
