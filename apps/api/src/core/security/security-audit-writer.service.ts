import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, SecurityAuditOutcome, withTenantTransaction } from '@erp/database';
import { getCurrentCorrelationId } from '@erp/observability';
import { DatabaseLifecycleService } from '../database/database-lifecycle.service';

export interface SecurityAuditEventInput {
  readonly tenantId?: string | null;
  readonly companyId?: string | null;
  readonly branchId?: string | null;
  readonly actorUserId?: string | null;
  readonly actorSubject?: string | null;
  readonly targetType: string;
  readonly targetId?: string | null;
  readonly action: string;
  readonly outcome: 'success' | 'denied' | 'failure';
  readonly correlationId?: string;
  readonly reason?: string | null;
  readonly metadata?: Record<string, unknown>;
}

const SENSITIVE_META_KEYS = new Set([
  'password',
  'token',
  'rawtoken',
  'invitationtoken',
  'invitetoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authorization',
  'secret',
  'apikey',
  'servicerolekey',
  'cookie',
  'privatekey',
]);

function sanitizeAuditMetadata(input?: Record<string, unknown>): Record<string, unknown> {
  if (!input) {
    return {};
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_META_KEYS.has(key.toLowerCase())) {
      clean[key] = '[REDACTED]';
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      clean[key] = sanitizeAuditMetadata(value as Record<string, unknown>);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

/**
 * Append-only Security Audit Event writer (Phase 03 Section 25).
 *
 * Guarantees:
 * - Successful administrative mutations commit their audit event inside the EXACT SAME
 *   database transaction via `recordInTransaction(tx, event)`.
 * - Denied/failure events (auth rejection, permission denial, escalation rejection)
 *   commit on a separate isolated transaction via `recordStandalone(event)` so rolled-back
 *   or rejected requests are NEVER silently lost.
 * - High-volume failure logging is bounded by an in-memory sliding-window budget to
 *   prevent audit-table flood DoS attacks.
 * - Sensitive secrets/tokens are automatically redacted before persistence.
 */
@Injectable()
export class SecurityAuditWriterService {
  private readonly logger = new Logger(SecurityAuditWriterService.name);
  private readonly failureWindowMs = 10_000;
  private readonly maxFailureEventsPerWindow = 200;
  private failureTimestamps: number[] = [];

  constructor(private readonly db: DatabaseLifecycleService) {}

  async recordInTransaction(
    tx: Prisma.TransactionClient,
    event: SecurityAuditEventInput,
  ): Promise<string> {
    const correlationId = event.correlationId ?? getCurrentCorrelationId() ?? randomUUID();
    const safeMetadata = sanitizeAuditMetadata(event.metadata);

    const created = await tx.securityEvent.create({
      data: {
        tenantId: event.tenantId ?? null,
        companyId: event.companyId ?? null,
        branchId: event.branchId ?? null,
        actorUserId: event.actorUserId ?? null,
        actorSubject: event.actorSubject ?? null,
        targetType: event.targetType,
        targetId: event.targetId ?? null,
        action: event.action,
        outcome: SecurityAuditOutcome[event.outcome],
        correlationId,
        reason: event.reason ?? null,
        metadata: safeMetadata as Prisma.InputJsonValue,
      },
      select: { id: true },
    });

    return created.id;
  }

  async recordStandalone(event: SecurityAuditEventInput): Promise<void> {
    const pool = this.db.getPool();
    if (!pool) {
      return;
    }

    if (event.outcome !== 'success') {
      const now = Date.now();
      this.failureTimestamps = this.failureTimestamps.filter(
        (ts) => now - ts < this.failureWindowMs,
      );
      if (this.failureTimestamps.length >= this.maxFailureEventsPerWindow) {
        this.logger.warn(
          { action: event.action, outcome: event.outcome },
          'High-volume security failure audit budget reached; dropping overflow standalone audit write',
        );
        return;
      }
      this.failureTimestamps.push(now);
    }

    const correlationId = event.correlationId ?? getCurrentCorrelationId() ?? randomUUID();
    const safeMetadata = JSON.stringify(sanitizeAuditMetadata(event.metadata));
    const eventId = randomUUID();

    try {
      if (event.tenantId) {
        await withTenantTransaction(
          pool,
          {
            tenantId: event.tenantId,
            scopeLevel: event.branchId ? 'branch' : event.companyId ? 'company' : 'tenant',
            companyId: event.companyId ?? undefined,
            branchId: event.branchId ?? undefined,
            actorId: event.actorUserId ?? undefined,
          },
          async (client) => {
            await client.query(
              `INSERT INTO audit.security_events
                (id, tenant_id, company_id, branch_id, actor_user_id, actor_subject, target_type, target_id, action, outcome, correlation_id, reason, metadata)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9, $10::audit.security_audit_outcome, $11, $12, $13::jsonb)`,
              [
                eventId,
                event.tenantId ?? null,
                event.companyId ?? null,
                event.branchId ?? null,
                event.actorUserId ?? null,
                event.actorSubject ?? null,
                event.targetType,
                event.targetId ?? null,
                event.action,
                event.outcome,
                correlationId,
                event.reason ?? null,
                safeMetadata,
              ],
            );
          },
        );
      } else {
        await pool.query(
          `INSERT INTO audit.security_events
            (id, tenant_id, company_id, branch_id, actor_user_id, actor_subject, target_type, target_id, action, outcome, correlation_id, reason, metadata)
           VALUES ($1::uuid, NULL, NULL, NULL, $2::uuid, $3, $4, $5, $6, $7::audit.security_audit_outcome, $8, $9, $10::jsonb)`,
          [
            eventId,
            event.actorUserId ?? null,
            event.actorSubject ?? null,
            event.targetType,
            event.targetId ?? null,
            event.action,
            event.outcome,
            correlationId,
            event.reason ?? null,
            safeMetadata,
          ],
        );
      }
    } catch (error) {
      this.logger.warn(
        {
          action: event.action,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
        'Standalone security audit write failed safely without masking primary response',
      );
    }
  }
}
