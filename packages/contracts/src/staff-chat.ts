import { z } from 'zod';
import { supportRequest, supportList } from './staff-support';

const id = z.uuid();
const cursor = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
const target = z.strictObject({ peer: id, branchId: id.nullable() });
const graphic = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[^\\/:*?"<>|\p{Cc}]+\.(?:png|jpe?g|txt)$/iu),
    type: z.enum(['image/png', 'image/jpeg', 'text/plain']),
    data: z.base64().min(4).max(409600),
  })
  .refine((f) => {
    if (f.type === 'image/png') return /\.png$/i.test(f.name) && f.data.startsWith('iVBORw0KGgo');
    if (f.type === 'image/jpeg') return /\.jpe?g$/i.test(f.name) && f.data.startsWith('/9j/');
    return /\.txt$/i.test(f.name);
  });
const reaction = z.enum(['👍', '❤️', '✅', '👏']);
export type ChatAttachment = z.infer<typeof graphic>;
export const staffChatRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('help'),
    request: supportRequest,
  }),
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('room'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[^\p{Cc}]+$/u),
    branchId: id.nullable(),
    members: z.array(id).min(1).max(99),
    announcement: z.boolean(),
    clientId: id,
  }),
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('react'),
    target,
    sequence: cursor,
    emoji: reaction.nullable(),
  }),
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('download'),
    target,
    sequence: cursor,
  }),
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('sync'),
    target: target.optional(),
    seen: cursor.optional(),
    typing: z.boolean().optional(),
    before: cursor.optional(),
  }),
  z.strictObject({
    channel: z.literal('staff'),
    action: z.literal('send'),
    target,
    clientId: id,
    reply: cursor.optional(),
    file: graphic.optional(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .refine((s) => !s.includes('\0') && !/[\uD800-\uDFFF]/u.test(s)),
  }),
]);
const contact = target.extend({
  group: z
    .strictObject({ announcement: z.boolean(), owner: z.boolean(), members: z.array(z.string()) })
    .optional(),
  name: z.string(),
  branchName: z.string().nullable(),
  online: z.boolean(),
  typing: z.boolean(),
  unread: z.number().int().nonnegative(),
  last: cursor.nullable(),
});
const message = z.strictObject({
  sequence: cursor,
  sender: z.string().optional(),
  reply: z.string().nullable().optional(),
  attachment: z.string().nullable().optional(),
  reactions: z
    .array(
      z.strictObject({ emoji: reaction, count: z.number().int().positive(), mine: z.boolean() }),
    )
    .optional(),
  mine: z.boolean(),
  text: z.string(),
  sentAt: z.iso.datetime({ offset: true }),
  read: z.boolean(),
});
export const staffChatResponseSchema = z.strictObject({
  channel: z.literal('staff'),
  contacts: z.array(contact),
  messages: z.array(message),
  more: z.boolean(),
  file: graphic.nullish(),
  cases: supportList.optional(),
});
export type StaffChatRequest = z.infer<typeof staffChatRequestSchema>;
export type StaffChatResponse = z.infer<typeof staffChatResponseSchema>;
export type StaffContact = z.infer<typeof contact>;
export type StaffTarget = z.infer<typeof target>;
export type StaffMessage = z.infer<typeof message>;
