import { z } from 'zod';
export const seriExchange = z.strictObject({
  question: z.string().trim().min(1).max(320),
  answer: z.string().min(1).max(12000),
  report: z.string().min(1).max(180).optional(),
});
const id = z.uuid();
const revision = z.int().positive();
export const seriShortcut = z.enum([
  '',
  'Tickets today',
  'Cash sales today',
  'Collections today',
  'Cash coverage',
  'Profit and expenses',
  'Daily priorities',
  'Top routes',
  'Sales this month',
  'Financial overview',
  'Subscription health',
  'Unpaid',
  'Risk review',
  'Top plans',
]);
export const seriCommand = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('shortcut'),
    change: z.strictObject({ revision: z.int().nonnegative(), name: seriShortcut }).optional(),
  }),
  z.strictObject({ op: z.literal('list'), after: id.optional() }),
  z.strictObject({
    op: z.literal('append'),
    id,
    revision: z.int().nonnegative(),
    turn: seriExchange,
  }),
  z.strictObject({ op: z.enum(['pin', 'archive', 'delete']), id, revision }),
  z.strictObject({
    op: z.literal('rename'),
    id,
    revision,
    title: z.string().trim().min(1).max(72),
  }),
]);
export const seriChat = z.strictObject({
  id,
  revision,
  title: z.string().min(1).max(150),
  updated: z.iso.datetime(),
  pinned: z.boolean(),
  archived: z.boolean(),
  turns: z.array(seriExchange).min(1).max(1000),
});
export const seriResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    chats: z.array(seriChat).max(16),
    next: id.optional(),
  }),
  z.strictObject({
    status: z.literal('shortcut'),
    name: seriShortcut,
    revision: z.int().nonnegative(),
  }),
  z.strictObject({ status: z.enum(['conflict', 'unavailable', 'private', 'full']) }),
]);
export type SeriCommand = z.infer<typeof seriCommand>;
export type SeriChat = z.infer<typeof seriChat>;
export type SeriResult = z.infer<typeof seriResult>;
