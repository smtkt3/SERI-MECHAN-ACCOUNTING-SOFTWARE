import { Injectable } from '@nestjs/common';
import type { CalendarFinish } from '@erp/contracts';

type SenderMode = 'capture' | 'resend';

/** Process-local probe data only. Delivery state and retry limits live in PostgreSQL. */
@Injectable()
export class CalendarHealth {
  private mode: SenderMode | 'disabled' | 'incomplete' = 'disabled';
  private staleAfterMs = 0;
  private startedAt = 0;
  private lastSuccess: number | null = null;
  private lastFailure: number | null = null;
  private consecutiveFailures = 0;
  private deliveryFailures = 0;
  private lastDeliveryFailure: number | null = null;
  private readonly totals = { sent: 0, captured: 0, retry: 0, failed: 0, cycleErrors: 0 };

  incomplete() {
    this.mode = 'incomplete';
  }

  start(mode: SenderMode, intervalSeconds: number) {
    this.mode = mode;
    this.startedAt = Date.now();
    this.staleAfterMs = intervalSeconds * 2_000 + 30_000;
  }

  /** Called per confirmed lease and on empty polls, so draining a backlog stays healthy. */
  success(outcome?: CalendarFinish['outcome']) {
    this.lastSuccess = Date.now();
    this.consecutiveFailures = 0;
    if (!outcome) return;
    this.totals[outcome]++;
    if (outcome === 'failed' || outcome === 'retry') {
      this.deliveryFailures++;
      this.lastDeliveryFailure = Date.now();
    } else {
      this.deliveryFailures = 0;
    }
  }

  failure() {
    this.lastFailure = Date.now();
    this.consecutiveFailures++;
    this.totals.cycleErrors++;
    return this.consecutiveFailures;
  }

  summary() {
    const stale = Date.now() - (this.lastSuccess ?? this.startedAt) > this.staleAfterMs;
    // Empty polls prove connectivity, not successful mail delivery. Avoid permanently
    // blocking readiness for an isolated bad address on an otherwise idle system.
    const deliveryOutage =
      this.deliveryFailures >= 3 &&
      this.lastDeliveryFailure !== null &&
      Date.now() - this.lastDeliveryFailure < Math.max(this.staleAfterMs, 5 * 60_000);
    const status =
      this.mode === 'disabled' || this.mode === 'incomplete'
        ? this.mode
        : stale
          ? 'stale'
          : this.consecutiveFailures > 0 || deliveryOutage
            ? 'unavailable'
            : this.lastSuccess === null
              ? 'starting'
              : 'ready';
    return {
      mode: this.mode,
      status,
      lastSuccessAt: this.lastSuccess === null ? null : new Date(this.lastSuccess).toISOString(),
      lastFailureAt: this.lastFailure === null ? null : new Date(this.lastFailure).toISOString(),
      consecutiveFailures: this.consecutiveFailures,
      consecutiveDeliveryFailures: this.deliveryFailures,
      lastDeliveryFailureAt:
        this.lastDeliveryFailure === null ? null : new Date(this.lastDeliveryFailure).toISOString(),
      totals: { ...this.totals },
    };
  }
}
