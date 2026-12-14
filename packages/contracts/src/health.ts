import { z } from 'zod';

export const DEPENDENCY_HEALTH_STATUSES = [
  'up',
  'down',
  'configured',
  'unconfigured',
  'disabled',
] as const;

export const DependencyHealthStatusSchema = z.enum(DEPENDENCY_HEALTH_STATUSES);
export type DependencyHealthStatus = z.infer<typeof DependencyHealthStatusSchema>;

export interface DependencyCheckResult {
  readonly status: DependencyHealthStatus;
  readonly required: boolean;
  readonly latencyMs?: number;
  readonly detail?: string;
}

const runtimeEventSchema = z.strictObject({
  at: z.iso.datetime(),
  operation: z.string().max(180),
  status: z.number().int(),
  ms: z.number().nonnegative(),
  correlationId: z.uuid().optional(),
});
const distributionSchema = z.strictObject({
  count: z.number().int().nonnegative(),
  p95Ms: z.number().nonnegative().nullable(),
  slow: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});

export const runtimeDiagnosticsSchema = z.strictObject({
  asOf: z.iso.datetime(),
  ready: z.boolean(),
  database: DependencyHealthStatusSchema,
  redis: DependencyHealthStatusSchema,
  telemetry: DependencyHealthStatusSchema,
  databaseProbeMs: z.number().nonnegative().nullable(),
  capacity: z.enum(['available', 'waiting', 'unknown']),
  journalSample: z
    .strictObject({ checked: z.number().int(), inconsistent: z.number().int() })
    .nullable(),
  windowMinutes: z.number().int().positive(),
  sampleLimit: z.number().int().positive(),
  slowMs: z.number().int().positive(),
  requests: distributionSchema,
  transactions: distributionSchema,
  recentErrors: z.array(runtimeEventSchema).max(8),
  slowest: z.array(runtimeEventSchema).max(5),
  lastReminderPoll: z.iso.datetime().nullable(),
  lastReminderFailure: z.iso.datetime().nullable(),
});
export type RuntimeDiagnostics = z.output<typeof runtimeDiagnosticsSchema>;

export interface LivenessResponse {
  readonly status: 'ok';
  readonly service: string;
  readonly version: string;
  readonly environment: string;
  readonly httpAdapter: 'fastify';
  readonly timestamp: string;
  readonly uptimeSeconds: number;
}

export interface ReadinessResponse {
  readonly status: 'ready' | 'not_ready';
  readonly service: string;
  readonly version: string;
  readonly environment: string;
  readonly timestamp: string;
  readonly checks: {
    readonly database: DependencyCheckResult;
    readonly redis: DependencyCheckResult;
    readonly supabaseAuth: DependencyCheckResult;
    readonly supabaseStorage: DependencyCheckResult;
    readonly telemetry: DependencyCheckResult;
  };
}
