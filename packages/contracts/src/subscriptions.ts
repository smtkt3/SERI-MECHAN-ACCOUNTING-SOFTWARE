import { z } from 'zod';

const text = (max = 120) => z.string().trim().min(1).max(max);
const price = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/);
const id = z.uuid();
const version = z.int().positive();
const date = z.iso.date();
const cycle = z.enum(['Monthly', 'Yearly']);
const contact = {
  name: text(180),
  registration: z.string().trim().max(64),
  owner: text(),
  email: z.email().max(254),
  phone: z.string().trim().max(40),
  address: z.string().trim().max(400),
};
const term = {
  plan: text(48),
  cycle,
  price,
  start: date,
  end: date,
  trial: z.boolean(),
  seats: z.int().min(1).max(100000),
  branches: z.int().min(1).max(10000),
};
const target = { id, version };
const business = z.strictObject({
  ...target,
  ...contact,
  ...term,
  code: text(40),
  companyId: id,
  suspended: z.boolean(),
  created: date,
  login: text(64),
  linked: z.boolean(),
  paid: price,
  due: price,
  status: z.enum(['Trial', 'Active', 'Scheduled', 'Expired', 'Suspended']),
});
const plan = z.strictObject({
  name: text(48),
  monthly: price,
  yearly: price,
  seats: term.seats,
  branches: term.branches,
});
export const subscriptionCommandSchema = z
  .discriminatedUnion('action', [
    z.strictObject({
      action: z.literal('create'),
      ...contact,
      ...term,
      code: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
    }),
    z.strictObject({ action: z.literal('profile'), ...target, ...contact }),
    z.strictObject({ action: z.literal('terms'), ...target, ...term }),
    z.strictObject({ action: z.literal('renew'), ...target, end: date }),
    z.strictObject({ action: z.literal('payment'), ...target, amount: price, reference: text(80) }),
    z.strictObject({ action: z.literal('suspend'), ...target, reason: text(200) }),
    z.strictObject({ action: z.literal('resume'), ...target }),
    z.strictObject({ action: z.literal('invite'), ...target }),
    z.strictObject({ action: z.literal('plan'), ...plan.shape, version: z.int().nonnegative() }),
  ])
  .refine((c) => !('start' in c) || c.end >= c.start, 'End date must follow start date.');
export const subscriptionRequestSchema = z.strictObject({
  requestId: id,
  command: subscriptionCommandSchema,
});
export const subscriberDeliverySchema = z.object({
  mode: z.enum(['local', 'resend', 'pending']),
  signIn: z.url({ protocol: /^https$/ }),
});
export const subscriptionResultSchema = z.object({
  id: id.nullish(),
  replay: z.boolean().optional(),
  invitation: z
    .discriminatedUnion('status', [
      z.object({ status: z.literal('local'), token: z.string().min(20).max(512) }),
      z.object({ status: z.literal('accepted'), recipient: z.email() }),
      z.object({ status: z.literal('failed') }),
      z.object({ status: z.literal('unknown') }),
    ])
    .optional(),
});
export type SubscriptionResult = z.output<typeof subscriptionResultSchema>;
export type SubscriberDelivery = z.output<typeof subscriberDeliverySchema>;
export const subscriptionOverviewSchema = z.object({
  delivery: subscriberDeliverySchema.optional(),
  today: date,
  plans: z.array(plan.extend({ version })),
  businesses: z.array(business),
  events: z.array(
    z.object({
      id,
      target: id.nullable(),
      action: text(),
      label: text(200),
      at: z.string(),
      detail: z.string(),
    }),
  ),
  monthlyRevenue: price,
  outstanding: z.string(),
  collected: z.string(),
});
export type SubscriptionOverview = z.output<typeof subscriptionOverviewSchema>;
export type Subscriber = SubscriptionOverview['businesses'][number];
export type SubscriptionCommand = z.output<typeof subscriptionCommandSchema>;
export type SubscriptionRequest = z.output<typeof subscriptionRequestSchema>;
