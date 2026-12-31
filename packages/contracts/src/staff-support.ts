import { z } from 'zod';

const id = z.uuid();
const content = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^[^\0]*$/u);
const severity = z.enum(['Normal', 'High', 'Urgent']);
const state = z.enum(['Open', 'In progress', 'Waiting for staff', 'Resolved', 'Closed']);
export const supportRequest = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('list') }),
  z.strictObject({
    mode: z.literal('open'),
    requestId: id,
    title: content.max(100),
    priority: severity,
    body: content,
  }),
  z.strictObject({ mode: z.literal('reply'), requestId: id, ticket: id, body: content }),
  z.strictObject({ mode: z.enum(['close', 'reopen']), requestId: id, ticket: id }),
]);
export const supportTicket = z.strictObject({
  id,
  code: z.string(),
  title: z.string(),
  status: state,
  priority: severity,
  updatedAt: z.iso.datetime({ offset: true }),
  posts: z.array(
    z.strictObject({
      from: z.enum(['Staff', 'Support']),
      at: z.iso.datetime({ offset: true }),
      body: content,
    }),
  ),
});
export const supportList = z.array(supportTicket);
export type SupportRequest = z.infer<typeof supportRequest>;
export type SupportTicket = z.infer<typeof supportTicket>;
