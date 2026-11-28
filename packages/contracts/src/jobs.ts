import { z } from 'zod';

/**
 * Background Queue & Transactional Outbox contracts (ADR-016, ADR-017, ADR-018).
 * Aligned with Master Blueprint V2 p. 60 event envelope requirements.
 */
export const ERP_QUEUE_NAMES = {
  OUTBOX_DISPATCH: 'outbox-dispatch',
  BSP_IMPORTS: 'bsp-imports',
  BANK_RECONCILIATION: 'bank-reconciliation',
  FINANCIAL_REPORTS: 'financial-reports',
  EINVOICE_SUBMISSIONS: 'einvoice-submissions',
  PAYROLL_RUNS: 'payroll-runs',
  NOTIFICATIONS: 'notifications',
} as const;

export type ErpQueueName = (typeof ERP_QUEUE_NAMES)[keyof typeof ERP_QUEUE_NAMES];

export const OutboxEventEnvelopeSchema = z.object({
  eventId: z.uuid(),
  tenantId: z.uuid(),
  companyId: z.uuid().optional(),
  eventType: z.string().min(3).max(128),
  schemaVersion: z.number().int().min(1),
  occurredAt: z.iso.datetime(),
  sourceModule: z.string().min(2).max(64),
  sourceId: z.string().min(1).max(128),
  correlationId: z.string().min(1).max(128),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/, 'Must be a lowercase SHA-256 hex digest'),
  payload: z.record(z.string(), z.unknown()),
});

export type OutboxEventEnvelope = z.infer<typeof OutboxEventEnvelopeSchema>;

export interface WorkerQueueDefinition {
  readonly name: ErpQueueName;
  readonly description: string;
  readonly defaultConcurrency: number;
  readonly maxAttempts: number;
  readonly backoffDelayMs: number;
  readonly usesWorkerThreads: boolean;
}
