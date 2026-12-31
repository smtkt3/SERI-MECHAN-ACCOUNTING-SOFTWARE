import { z } from 'zod';
import { sabreEnsRelaySchema } from './sabre-import';

export const exceptionViewSchema = z.enum([
  'my',
  'all',
  'unassigned',
  'verification',
  'snoozed',
  'resolved',
]);
export const exceptionSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export const exceptionStatusSchema = z.enum([
  'open',
  'assigned',
  'in_progress',
  'awaiting_verification',
  'resolved',
  'cancelled',
]);
export const exceptionSourceConditionSchema = z.enum(['active', 'cleared', 'unavailable']);
export const exceptionDispositionSchema = z.enum(['verified', 'accepted_risk', 'cancelled']);
export const exceptionDetectorStateSchema = z.enum([
  'not_scanned',
  'incomplete',
  'current',
  'partial',
  'unavailable',
  'failed',
  'stale',
]);
export const exceptionActionNameSchema = z.enum([
  'assign',
  'claim',
  'start',
  'comment',
  'snooze',
  'request_verification',
  'resolve',
  'accept_risk',
  'reopen',
  'cancel',
]);

const key = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const instant = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const version = z.number().int().positive().max(2147483647);
const id = z.uuid();
const decimal = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/);
const internalPath = z
  .string()
  .max(300)
  .regex(/^\/(?!\/)[a-zA-Z0-9][a-zA-Z0-9\-_/?.=&%]*$/);
const pageNumber = (max: number, fallback: number) =>
  z
    .string()
    .regex(/^[1-9]\d{0,7}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(max))
    .optional()
    .transform((value) => value ?? fallback);

const activeFilter = z
  .literal('true')
  .transform(() => true)
  .optional();

export const exceptionListQuerySchema = z.strictObject({
  view: exceptionViewSchema.default('all'),
  search: z.string().trim().min(1).max(100).optional(),
  grouped: activeFilter,
  cluster: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  rule: key.optional(),
  repeating: activeFilter,
  waiting: activeFilter,
  category: key.optional(),
  severity: exceptionSeveritySchema.optional(),
  overdue: activeFilter,
  openOnly: activeFilter,
  resolvedToday: activeFilter,
  closedToday: activeFilter,
  disposition: exceptionDispositionSchema.optional(),
  sort: z.enum(['detected', 'priority', 'deadline']).default('detected'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  page: pageNumber(1000000, 1),
  pageSize: pageNumber(100, 25),
});

export const exceptionActionSchema = z
  .strictObject({
    action: exceptionActionNameSchema,
    expectedVersion: version,
    note: z.string().trim().min(1).max(2000).optional(),
    assigneeId: id.optional(),
    deadline: instant.nullable().optional(),
    snoozedUntil: instant.optional(),
  })
  .superRefine((input, context) => {
    if (input.action === 'assign' && !input.assigneeId) {
      context.addIssue({
        code: 'custom',
        path: ['assigneeId'],
        message: 'Choose an eligible employee.',
      });
    }
    if (input.action === 'snooze' && !input.snoozedUntil) {
      context.addIssue({
        code: 'custom',
        path: ['snoozedUntil'],
        message: 'Choose when work should resume.',
      });
    }
    if (
      ['comment', 'snooze', 'accept_risk', 'reopen', 'cancel'].includes(input.action) &&
      !input.note
    ) {
      context.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Enter the reason or investigation note.',
      });
    }
    if (input.action === 'accept_risk' && input.note && input.note.length < 12) {
      context.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Explain the risk and your reason for accepting it in at least 12 characters.',
      });
    }
    if (input.assigneeId !== undefined && input.action !== 'assign') {
      context.addIssue({
        code: 'custom',
        path: ['assigneeId'],
        message: 'Use the assignment action to change the employee.',
      });
    }
    if (input.deadline !== undefined && input.action !== 'assign' && input.action !== 'claim') {
      context.addIssue({
        code: 'custom',
        path: ['deadline'],
        message: 'Set a deadline when assigning or claiming a case.',
      });
    }
    if (input.snoozedUntil !== undefined && input.action !== 'snooze') {
      context.addIssue({
        code: 'custom',
        path: ['snoozedUntil'],
        message: 'Use the snooze action to reschedule a case.',
      });
    }
  });

export const exceptionRowSchema = z.strictObject({
  id,
  reference: z.string(),
  title: z.string(),
  category: key,
  sourceType: key,
  sourceId: z.string(),
  sourceRevision: z.string().nullable(),
  sourcePath: internalPath.nullable(),
  sourceReference: z.string().nullable(),
  sourceLinkKind: z.enum(['record', 'workspace']).nullable(),
  department: z.string(),
  severity: exceptionSeveritySchema,
  status: exceptionStatusSchema,
  disposition: exceptionDispositionSchema.nullable(),
  sourceCondition: exceptionSourceConditionSchema,
  assigneeId: id.nullable(),
  assigneeName: z.string().nullable(),
  reassignmentRequired: z.boolean(),
  detectedAt: instant,
  lastObservedAt: instant,
  sourceDueDate: z.iso.date().nullable(),
  deadline: instant.nullable(),
  snoozedUntil: instant.nullable(),
  amount: decimal.nullable(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  recommendedAction: z.string(),
  rule: key.optional(),
  recurrence: z.number().int().positive().optional(),
  groupId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  groupCount: z.number().int().positive().optional(),
  groupAmount: decimal.nullable().optional(),
  groupShared: z.boolean().optional(),
  version,
});

export const exceptionPageSchema = z.strictObject({
  items: z.array(exceptionRowSchema),
  caseTotal: count.optional(),
  total: count,
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
});

export const exceptionSummarySchema = z.strictObject({
  open: count,
  briefing: z
    .object({
      day: z.iso.date(),
      unassigned: count,
      recurred: count,
      topics: z.array(
        z.object({
          rule: key,
          category: key,
          label: z.string(),
          currency: z.string().nullable(),
          amount: decimal.nullable(),
          count,
          urgent: count,
          overdue: count,
          recurring: count,
        }),
      ),
      email: z.string().nullable().optional(),
    })
    .optional(),
  critical: count,
  assignedToMe: count,
  overdue: count,
  awaitingVerification: count,
  resolvedToday: count,
  acceptedRiskToday: count,
  cancelledToday: count,
  reminders: z.array(z.strictObject({ type: key, count })),
  detectors: z.array(
    z.strictObject({
      key,
      label: z.string(),
      state: exceptionDetectorStateSchema,
      lastSuccessAt: instant.nullable(),
      observedAt: instant.nullable(),
    }),
  ),
});

export const exceptionDetailSchema = exceptionRowSchema.extend({
  description: z.string(),
  allowedActions: z.array(exceptionActionNameSchema),
  activity: z.array(
    z.strictObject({
      id,
      action: key,
      at: instant,
      actorName: z.string().nullable(),
      note: z.string().nullable(),
    }),
  ),
  assignees: z.array(z.strictObject({ id, name: z.string() })),
  evidenceKind: z.enum(['customer_debt', 'supplier_debt', 'bsp_sale']).nullable(),
  expected: decimal.nullable().optional(),
  observed: decimal.nullable().optional(),
  difference: decimal.nullable().optional(),
});

export const exceptionExportSchema = z.strictObject({ csv: z.string(), count });
export const exceptionScanSchema = z.strictObject({});

export type ExceptionView = z.output<typeof exceptionViewSchema>;
export type ExceptionSeverity = z.output<typeof exceptionSeveritySchema>;
export type ExceptionStatus = z.output<typeof exceptionStatusSchema>;
export type ExceptionDisposition = z.output<typeof exceptionDispositionSchema>;
export type ExceptionDetectorState = z.output<typeof exceptionDetectorStateSchema>;
export type ExceptionListQuery = z.output<typeof exceptionListQuerySchema>;
export type ExceptionActionName = z.output<typeof exceptionActionNameSchema>;
export type ExceptionAction = z.output<typeof exceptionActionSchema>;
export type ExceptionRow = z.output<typeof exceptionRowSchema>;
export type ExceptionDetail = z.output<typeof exceptionDetailSchema>;
export type ExceptionPage = z.output<typeof exceptionPageSchema>;
export type ExceptionSummary = z.output<typeof exceptionSummarySchema>;
export type ExceptionExport = z.output<typeof exceptionExportSchema>;

const intervalDays = z.number().int().min(1).max(365);
export const actionRulesSchema = z.strictObject({
  routes: z
    .array(
      z.strictObject({
        category: z.enum([
          'ticketing',
          'receivables',
          'payables',
          'approvals',
          'recovery',
          'reconciliations',
          'cheques',
          'integrations',
        ]),
        staff: id.nullable(),
        priority: z.enum(['critical', 'high']).nullable(),
      }),
    )
    .max(8)
    .refine((r) => new Set(r.map((x) => x.category)).size === r.length),
  escalateAfter: intervalDays.nullable(),
  dailyEmail: z.boolean(),
  hour: z.number().int().min(0).max(23),
});
export type ActionRules = z.output<typeof actionRulesSchema>;
const policyValues = {
  actionRules: actionRulesSchema.optional(),
  followUpDays: intervalDays.nullable(),
  upcomingDays: intervalDays,
  longRunningDays: intervalDays,
  remindersEnabled: z.boolean(),
};
export const exceptionPolicySchema = z.strictObject({
  staff: z.array(z.strictObject({ id, name: z.string() })).optional(),
  owner: z.boolean().optional(),
  version: z.number().int().nonnegative(),
  ...policyValues,
});
export const exceptionPolicyUpdateSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  ...policyValues,
});
export const exceptionScanResultSchema = z.strictObject({
  processed: count,
  state: z.enum(['busy', 'incomplete', 'complete', 'partial', 'failed']),
  more: z.boolean(),
  unavailable: z.boolean(),
});
export type ExceptionPolicy = z.output<typeof exceptionPolicySchema>;
export type ExceptionPolicyUpdate = z.output<typeof exceptionPolicyUpdateSchema>;
export type ExceptionScanResult = z.output<typeof exceptionScanResultSchema>;
export const exceptionScanRelaySchema = sabreEnsRelaySchema.extend({
  intervalSeconds: z.number().int().min(30).max(900).default(60),
});
export const exceptionScanRelaySessionSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});
