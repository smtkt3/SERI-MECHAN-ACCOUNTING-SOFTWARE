import { z } from 'zod';
import { companyEditionSchema, subscriberEditionSchema } from './company-edition';

const text = (max = 120) => z.string().trim().min(1).max(max);
const price = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/);
const id = z.uuid();
const version = z.int().positive();
const date = z.iso.date();
const cycle = z.enum(['Monthly', 'Yearly']);
const optionalEmail = z.union([z.email().max(254), z.literal('')]).optional();
const storageMiB = z.int().min(1).max(1048576).nullable().optional();
const count = z.int().nonnegative();
export const subscriberBrowseSchema = z.strictObject({
  page: z.int().min(1).max(1000000),
  search: z.string().trim().max(100),
  filter: z.enum([
    'All',
    'Active',
    'Trial',
    'Scheduled',
    'Expiring',
    'Expired',
    'Suspended',
    'Unpaid',
    'Unlinked',
    'Pending email',
    'Near capacity',
  ]),
  view: z.enum([
    'directory',
    'usage',
    'security',
    'billing',
    'activity',
    'support',
    'subscriptions',
    'reports',
    'overview',
  ]),
  target: z.uuid().optional(),
});
export type SubscriberBrowse = z.output<typeof subscriberBrowseSchema>;
export const subscriberPortalSchema = z.object({
  pendingEmail: optionalEmail,
  loginEmail: z.email().optional(),
  owner: z.boolean(),
  messages: z.array(z.object({ at: text(), detail: text(500), action: text() })),
});
export type SubscriberPortal = z.output<typeof subscriberPortalSchema>;
const contact = {
  contactEmail: optionalEmail,
  billingEmail: optionalEmail,
  name: text(180),
  registration: z.string().trim().max(64),
  owner: text(),
  email: z.email().max(254),
  phone: z.string().trim().max(40),
  address: z.string().trim().max(400),
};
const term = {
  storageMiB,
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
  edition: subscriberEditionSchema.optional(),
  branchName: text(80).optional(),
  pendingEmail: optionalEmail,
  usage: z
    .object({
      staff: count,
      branches: count,
      files: count,
      fileBytes: count,
      reservedBytes: count,
      rowBytes: count.nullable(),
    })
    .optional(),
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
  storageMiB,
});
const createBusiness = z.strictObject({
  action: z.literal('create'),
  edition: subscriberEditionSchema.optional(),
  branchName: text(80).optional(),
  ...contact,
  ...term,
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
});
export const subscriptionCommandSchema = z
  .discriminatedUnion('action', [
    createBusiness,
    z.strictObject({ action: z.literal('browse'), query: subscriberBrowseSchema }),
    z.strictObject({ action: z.literal('reset'), ...target, reason: text(200) }),
    z.strictObject({
      action: z.literal('changeEmail'),
      ...target,
      newEmail: z.email().max(254),
      reason: text(200),
    }),
    z.strictObject({ action: z.literal('syncEmail'), ...target }),
    z.strictObject({ action: z.literal('cancelEmail'), ...target }),
    z.strictObject({ action: z.literal('revoke'), ...target, reason: text(200) }),
    z.strictObject({
      action: z.literal('support'),
      ...target,
      subject: text(160),
      priority: z.enum(['Normal', 'High', 'Urgent']),
    }),
    z.strictObject({
      action: z.literal('resolve'),
      ...target,
      ticketId: id,
      resolution: text(240),
    }),
    z.strictObject({ action: z.literal('announce'), ...target, message: text(400) }),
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
// The hosted contract never accepts a BD command. Only the separately installed
// rehearsal selects this validator, after verifying its loopback environment.
export const editionRehearsalRequestSchema = subscriptionRequestSchema.extend({
  command: z
    .union([
      subscriptionCommandSchema,
      createBusiness
        .extend({ edition: z.literal('BD') })
        .refine((c) => c.end >= c.start, 'End date must follow start date.'),
    ])
    .superRefine((command, ctx) => {
      if (command.action !== 'create' && command.action !== 'profile') return;
      for (const key of ['email', 'contactEmail', 'billingEmail'] as const) {
        const email = command[key];
        if (email && !email.toLowerCase().endsWith('@example.invalid')) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Use a synthetic @example.invalid address.',
          });
        }
      }
    }),
});
export const subscriberDeliverySchema = z.union([
  z.object({
    mode: z.enum(['local', 'resend', 'pending']),
    signIn: z.url({ protocol: /^https$/ }),
  }),
  z.object({
    mode: z.literal('supabase'),
    signIn: z.literal('http://127.0.0.1:54877/sign-in'),
  }),
]);
export const subscriptionResultSchema = z.object({
  id: id.nullish(),
  replay: z.boolean().optional(),
  invitation: z
    .discriminatedUnion('status', [
      z.object({ status: z.literal('local'), token: z.string().min(20).max(512) }),
      z.object({ status: z.literal('accepted'), recipient: z.email() }),
      z.object({
        status: z.literal('failed'),
        reason: z.enum(['rate-limit', 'registered', 'team-only', 'unavailable']).optional(),
      }),
      z.object({ status: z.literal('unknown') }),
    ])
    .optional(),
});
export type SubscriptionResult = z.output<typeof subscriptionResultSchema>;
export type SubscriberDelivery = z.output<typeof subscriberDeliverySchema>;
export const subscriptionOverviewSchema = z.object({
  delivery: subscriberDeliverySchema.optional(),
  today: date,
  summary: z
    .object({
      total: count,
      active: count,
      trial: count,
      suspended: count,
      expiring: count,
      unlinked: count,
      expired: count,
      unpaid: count,
      matched: count,
      openTickets: count,
      staff: count,
      files: count,
      bytes: count,
      near: count,
      counts: z.array(z.object({ name: text(48), count })),
      months: z.array(
        z.object({
          month: text(),
          created: count,
          collected: z.string().regex(/^\d+(?:\.\d{1,2})?$/),
        }),
      ),
      forecast: z.string().regex(/^\d+(?:\.\d{1,2})?$/),
      events: count,
    })
    .optional(),
  plans: z.array(plan.extend({ version })),
  businesses: z.array(business),
  events: z.array(
    z.object({
      id,
      target: id.nullish(),
      action: text(),
      label: text(200),
      at: z.string(),
      detail: z.string(),
      actor: z.string().optional(),
      closed: z.boolean().optional(),
      priority: z.string().optional(),
    }),
  ),
  monthlyRevenue: z.string().regex(/^\d+(?:\.\d{1,2})?$/),
  outstanding: z.string(),
  collected: z.string(),
});
export const editionRehearsalOverviewSchema = subscriptionOverviewSchema.extend({
  dhakaToday: date,
  businesses: z.array(business.extend({ edition: companyEditionSchema })),
});
export type SubscriptionOverview = Omit<
  z.output<typeof subscriptionOverviewSchema>,
  'businesses'
> & {
  businesses: (Omit<z.output<typeof business>, 'edition'> & {
    edition?: z.output<typeof companyEditionSchema>;
  })[];
  rehearsal?: true;
  dhakaToday?: string;
};
export type Subscriber = SubscriptionOverview['businesses'][number];
export type SubscriptionRequest = z.output<typeof editionRehearsalRequestSchema>;
export type SubscriptionCommand = SubscriptionRequest['command'];
