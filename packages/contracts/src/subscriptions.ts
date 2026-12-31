import { z } from 'zod';
import { companyEditionSchema, subscriberEditionSchema } from './company-edition';

const text = (max = 120) => z.string().trim().min(1).max(max);
const price = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/);
const id = z.uuid();
const version = z.int().positive();
const date = z.iso.date();
const cycle = z.enum(['Monthly', 'Yearly']);
const method = z.enum(['Bank transfer', 'Cash', 'Card', 'Cheque', 'Other']);
const opt = (max: number) => z.string().trim().max(max);
const plannedHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'Enter a hostname without a protocol, port or path.',
  );
export const operatorRoles = [
  'Administrator',
  'Billing manager',
  'Support executive',
  'Technical administrator',
  'Auditor',
] as const;
const teamRole = z.enum(operatorRoles);
const evidence = z.strictObject({
  kind: z.enum(['Database', 'Files', 'Restore drill']),
  outcome: z.enum(['Succeeded', 'Failed']),
  completed: z.iso.datetime(),
  reference: text(96).regex(
    /^[a-zA-Z0-9][a-zA-Z0-9 ._/-]*$/,
    'Use a job or ticket reference only.',
  ),
  retainedUntil: date.optional(),
});
export const operatorDefaults = {
  domains: {
    admin: 'admin.smaccounting.com',
    my: 'my.smaccounting.com',
    bd: 'bd.smaccounting.com',
  },
  security: { idleMinutes: 30 },
  backups: { intervalHours: 24, retentionDays: 7, drillDays: 90 },
};
export const operatorPanelSchema = z.object({
  role: z.enum(['Owner', ...operatorRoles]),
  name: text(180),
  idleMinutes: z.int().min(5).max(120),
  checkedAt: z.iso.datetime({ offset: true }),
  dbMs: z.int().nonnegative().optional(),
  team: z.array(
    z.object({
      userId: id,
      name: text(),
      email: z.email(),
      role: teamRole,
      paused: z.boolean(),
      version,
    }),
  ),
  records: z.array(evidence.extend({ actor: text(180), at: z.iso.datetime({ offset: true }) })),
  history: z.array(
    z.object({
      at: z.iso.datetime({ offset: true }),
      actor: text(180),
      action: text(),
      label: text(250),
      detail: z.string(),
    }),
  ),
  clients: z.array(
    z.object({
      id,
      version,
      name: text(200),
      end: date,
      suspended: z.boolean(),
      due: price.optional(),
      trial: z.boolean(),
    }),
  ),
  tickets: z.array(z.object({ id, target: id, subject: z.string() })),
  methods: z.array(method),
  more: z.boolean(),
});
export type OperatorPanel = z.infer<typeof operatorPanelSchema>;
export const platformPreferencesSchema = z.strictObject({
  domains: z
    .strictObject({ admin: plannedHost, my: plannedHost, bd: plannedHost })
    .refine((x) => new Set(Object.values(x)).size === 3, 'Use a different hostname for each app.')
    .optional(),
  security: z.strictObject({ idleMinutes: z.int().min(5).max(120) }).optional(),
  backups: z
    .strictObject({
      intervalHours: z.int().min(1).max(168),
      retentionDays: z.int().min(1).max(3650),
      drillDays: z.int().min(1).max(365),
    })
    .optional(),
  general: z.strictObject({
    name: text(48),
    legalName: text(120),
    registration: opt(48),
    address: opt(250),
    supportEmail: z.union([z.email().max(160), z.literal('')]),
    phone: opt(40),
    zone: z.enum(['Asia/Kuala_Lumpur', 'Asia/Dhaka', 'UTC']),
    logo: z.union([
      z.literal(''),
      z
        .string()
        .max(8000)
        .regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/),
    ]),
  }),
  subscriptions: z.strictObject({
    cycle,
    trial: z.boolean(),
    trialDays: z.int().min(1).max(90),
    graceDays: z.int().min(0).max(30),
    reminderDays: z.int().min(1).max(90),
  }),
  notifications: z
    .strictObject({
      renewals: z.boolean(),
      capacity: z.boolean(),
      unpaid: z.boolean(),
      newBusinesses: z.boolean(),
      mailIssues: z.boolean(),
      support: z.boolean(),
      warning: z.int().min(1).max(99),
      critical: z.int().min(2).max(100),
    })
    .refine((v) => v.critical > v.warning, {
      error: 'Critical capacity must exceed the warning threshold.',
      path: ['critical'],
    }),
  email: z.strictObject({
    autoInvite: z.boolean(),
    recovery: z.boolean(),
    welcome: text(420),
    resetNote: text(420),
  }),
  billing: z
    .strictObject({
      methods: z
        .array(method)
        .min(1)
        .max(5)
        .refine((v) => new Set(v).size === v.length),
      prefix: z
        .string()
        .trim()
        .regex(/^[A-Z0-9-]{1,12}$/),
      bank: opt(80),
      holder: opt(100),
      account: opt(40),
      instructions: opt(350),
    })
    .refine((v) => !(v.bank || v.holder || v.account) || !!(v.bank && v.holder && v.account), {
      error: 'Complete the bank, account holder and account number together.',
      path: ['bank'],
    }),
});
export type PlatformPreferences = z.output<typeof platformPreferencesSchema>;
export const platformDefaults: PlatformPreferences = {
  general: {
    name: 'Seri Mechan',
    legalName: 'Seri Mechan',
    registration: '',
    address: '',
    supportEmail: '',
    phone: '',
    zone: 'Asia/Kuala_Lumpur',
    logo: '',
  },
  subscriptions: { cycle: 'Monthly', trial: true, trialDays: 14, graceDays: 0, reminderDays: 30 },
  notifications: {
    renewals: true,
    capacity: true,
    unpaid: true,
    newBusinesses: true,
    mailIssues: true,
    support: true,
    warning: 80,
    critical: 95,
  },
  email: {
    autoInvite: true,
    recovery: true,
    welcome:
      'Welcome to {platform}. Open your invitation on the computer running the subscriber app to set your password. Your sign-in page is {signIn}.',
    resetNote:
      'Use the latest password reset email from {platform}. Open it on the computer running the subscriber app. Never share your reset link.',
  },
  billing: {
    methods: ['Bank transfer', 'Cash', 'Card', 'Cheque', 'Other'],
    prefix: 'SUB',
    bank: '',
    holder: '',
    account: '',
    instructions: '',
  },
};

const optionalEmail = z.union([z.email().max(254), z.literal('')]).optional();
const storageMiB = z.int().min(1).max(1048576).nullable().optional();
const count = z.int().nonnegative();
export const workspaceUsageSchema = z.strictObject({
  staff: count,
  branches: count,
  files: count,
  fileBytes: count,
  reservedBytes: count,
  rowBytes: count,
  tickets: count,
  journals: count,
  measuredAt: z.string().min(1),
});
export type WorkspaceUsage = z.output<typeof workspaceUsageSchema>;
export const subscriberBrowseSchema = z.strictObject({
  page: z.int().min(1).max(1000000),
  search: z.string().trim().max(100),
  filter: z.enum([
    'All',
    'Active',
    'Trial',
    'Scheduled',
    'Expiring',
    'New today',
    'Mail issues',
    'Expired',
    'Suspended',
    'Unpaid',
    'Unlinked',
    'Pending email',
    'Near capacity',
    'Capacity alerts',
    'Paused controls',
  ]),
  view: z.enum([
    'directory',
    'usage',
    'capacityHistory',
    'capacityStaff',
    'security',
    'billing',
    'activity',
    'support',
    'subscriptions',
    'reports',
    'overview',
    'settings',
    'delivery',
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
  performance: z
    .strictObject({
      users: count,
      requests: count,
      p95Ms: count.nullable(),
      errors: count,
      postingFailures: count,
      databaseMs: count,
      queued: count,
      posting: count,
    })
    .optional(),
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
      uploadsPaused: z.boolean().optional(),
      staffPaused: z.boolean().optional(),
      pausedMembers: count.optional(),
      reservedSeats: count.optional(),
    })
    .optional(),
  companyId: id,
  graceDays: count.optional(),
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
    z.strictObject({
      action: z.literal('operatorPanel'),
      page: version.max(100000),
      search: opt(80),
    }),
    z.strictObject({
      action: z.literal('teamInvite'),
      name: text(),
      email: z
        .email()
        .max(254)
        .toLowerCase()
        .refine((e) => !/(?:@|\.)localhost$/i.test(e)),
      role: teamRole,
    }),
    z.strictObject({
      action: z.literal('teamChange'),
      userId: id,
      version,
      role: teamRole,
      paused: z.boolean(),
      reason: text(180),
    }),
    z
      .strictObject({ action: z.literal('backupEvidence'), ...evidence.shape })
      .refine(
        (e) =>
          e.kind === 'Restore drill' || e.outcome === 'Failed'
            ? !e.retainedUntil
            : !!e.retainedUntil && e.retainedUntil >= e.completed.slice(0, 10),
        'Enter the retention end date for a successful backup only.',
      ),
    z.strictObject({
      action: z.literal('settings'),
      version: count,
      preferences: platformPreferencesSchema,
      reason: text(200),
    }),
    z.strictObject({ action: z.literal('checkDelivery') }),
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
    z.strictObject({
      action: z.literal('capacity'),
      ...target,
      seats: term.seats,
      branches: term.branches,
      storageMiB: storageMiB.unwrap(),
      uploadsPaused: z.boolean(),
      staffPaused: z.boolean(),
      reason: text(200),
    }),
    z.strictObject({
      action: z.literal('staffAccess'),
      ...target,
      staffId: id,
      paused: z.boolean(),
      reason: text(200),
    }),
    z.strictObject({ action: z.literal('renew'), ...target, end: date }),
    z.strictObject({
      action: z.literal('payment'),
      ...target,
      amount: price,
      method: method.optional(),
      reference: text(80),
    }),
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
// ADR-073. This is a synthetic installation, separate from the production
// platform tenant, the desktop password test and the local edition rehearsal.
export const privateOperator = {
  tenant: '019b4a00-0faa-7000-8000-000000000073',
  email: 'super-admin@platform.serimechan.localhost',
  origin: 'https://admin-private.seritrip.com',
  signIn: 'https://my-private.seritrip.com/sign-in',
  api: 'http://127.0.0.1:3001',
} as const;

export const privateOperatorCommand = z.enum([
  'browse',
  'support',
  'resolve',
  'profile',
  'terms',
  'capacity',
  'staffAccess',
  'renew',
  'suspend',
  'resume',
  'plan',
]);

export const privateOperatorProject = z
  .string()
  .regex(/^[a-z]{20}$/)
  .refine(
    (ref) =>
      !['pnipvspmywinnbnwzhkf', 'pkfvrkrfwrmtxeeaxzsg', 'puwoukgphqxbwalfsseq'].includes(ref),
  );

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
  providerReady: z.boolean().optional(),
  manualInvite: z.boolean().optional(),
  deliveryLogFailed: z.boolean().optional(),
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
  preferences: platformPreferencesSchema.optional(),
  settingsVersion: count.optional(),
  revisions: z
    .array(
      z.object({
        version,
        at: z.string(),
        actor: z.string().nullable(),
        reason: z.string(),
        preferences: platformPreferencesSchema,
      }),
    )
    .max(5)
    .optional(),
  staffPage: z
    .object({
      total: count,
      members: z.array(z.object({ id, name: z.string(), paused: z.boolean() })).max(20),
    })
    .optional(),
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
      todayCount: count.optional(),
      mailIssues: count.optional(),
      alerts: count.optional(),
      paused: count.optional(),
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
