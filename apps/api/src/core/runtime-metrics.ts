import { Injectable } from '@nestjs/common';
import type { RuntimeDiagnostics } from '@erp/contracts';

interface Scope {
  userId?: string;
  tenantId?: string | null;
  companyId?: string | null;
  scopeLevel?: string | null;
  branchId?: string | null;
}

type Event = RuntimeDiagnostics['recentErrors'][number];
interface Bucket {
  actors: Map<string, string>;
  requests: Event[];
  transactions: Event[];
  lastReminderPoll: string | null;
  lastReminderFailure: string | null;
}

const sampleLimit = 512;
const windowMinutes = 15;
const slowMs = 750;
const maxCompanies = 1024;

function summarize(events: Event[]) {
  const durations = events.map((event) => event.ms).sort((a, b) => a - b);
  return {
    count: durations.length,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    slow: durations.filter((ms) => ms >= slowMs).length,
    failed: events.filter((event) => event.status >= 400).length,
  };
}

// No raw URLs, headers, users, payloads or SQL. A bounded window per company and process.
@Injectable()
export class RuntimeMetrics {
  tenantLoad: (tenant: string) => { queued: number; posting: number } = () => ({
    queued: 0,
    posting: 0,
  });
  private readonly samples = new Map<string, Bucket>();

  private key(scope: Scope) {
    if (!scope.tenantId || !scope.companyId || scope.scopeLevel !== 'company' || scope.branchId)
      return;
    return scope.tenantId + '/' + scope.companyId;
  }

  private record(scope: Scope, kind: 'requests' | 'transactions', sample: Event) {
    const key = this.key(scope);
    if (!key) return;
    const bucket: Bucket = this.samples.get(key) ?? {
      actors: new Map<string, string>(),
      requests: [],
      transactions: [],
      lastReminderPoll: null,
      lastReminderFailure: null,
    };
    if (!this.samples.has(key) && this.samples.size >= maxCompanies) {
      const oldest = this.samples.keys().next().value;
      if (oldest) this.samples.delete(oldest);
    }
    this.samples.delete(key);
    this.samples.set(key, bucket);
    if (kind === 'requests' && scope.userId && sample.status < 400) {
      bucket.actors.delete(scope.userId);
      if (bucket.actors.size >= sampleLimit) {
        const oldest = bucket.actors.keys().next().value;
        if (oldest) bucket.actors.delete(oldest);
      }
      bucket.actors.set(scope.userId, sample.at);
    }
    const entries = bucket[kind];
    if (entries.length >= sampleLimit) entries.shift();
    entries.push(sample);
    if (sample.operation.endsWith('/calendar/worker/claim')) {
      if (sample.status >= 200 && sample.status < 300) bucket.lastReminderPoll = sample.at;
      else bucket.lastReminderFailure = sample.at;
    }
  }

  request(scope: Scope, method: string, route: string, status: number, ms: number, id: string) {
    if (
      !/^\/api\/v1\/[a-zA-Z0-9_:/-]{1,155}$/.test(route) ||
      !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method) ||
      route.endsWith('/operations/diagnostics')
    )
      return;
    this.record(scope, 'requests', {
      at: new Date().toISOString(),
      operation: method + ' ' + route.slice(7),
      status,
      ms: Math.max(0, Math.round(ms)),
      ...(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) && {
        correlationId: id,
      }),
    });
  }

  transaction(scope: Scope, elapsed: number, success: boolean) {
    this.record(scope, 'transactions', {
      at: new Date().toISOString(),
      operation: 'SQL transaction',
      status: success ? 200 : 500,
      ms: Math.max(0, Math.round(elapsed)),
    });
  }

  // Return counts for the already-authorized agency only. A sample covers this
  // replica, never all machines. Do not serialize user IDs or operation payloads.
  agency(tenantId: string) {
    const cutoff = new Date(Date.now() - windowMinutes * 60000).toISOString();
    const users = new Set<string>();
    const requests: Event[] = [];
    const transactions: Event[] = [];
    for (const [key, bucket] of this.samples) {
      if (!key.startsWith(tenantId + '/')) continue;
      for (const [user, seen] of bucket.actors) if (seen >= cutoff) users.add(user);
      for (const event of bucket.requests) if (event.at >= cutoff) requests.push(event);
      for (const event of bucket.transactions) if (event.at >= cutoff) transactions.push(event);
    }
    const traffic = summarize(requests);
    return {
      users: users.size,
      requests: traffic.count,
      p95Ms: traffic.p95Ms,
      errors: requests.filter((e) => e.status >= 500).length,
      postingFailures: requests.filter(
        (e) =>
          e.operation.endsWith('/journal-workflows/direct') &&
          e.operation.startsWith('POST ') &&
          e.status >= 400,
      ).length,
      databaseMs: transactions.reduce((total, x) => total + x.ms, 0),
    };
  }

  snapshot(scope: Scope) {
    const bucket = this.samples.get(this.key(scope) ?? '');
    const cutoff = new Date(Date.now() - windowMinutes * 60_000).toISOString();
    const requests = (bucket?.requests ?? []).filter((e) => e.at >= cutoff);
    const transactions = (bucket?.transactions ?? []).filter((e) => e.at >= cutoff);
    return {
      windowMinutes,
      sampleLimit,
      slowMs,
      requests: summarize(requests),
      transactions: summarize(transactions),
      recentErrors: requests
        .filter((e) => e.status >= 400)
        .slice(-8)
        .reverse(),
      slowest: requests.sort((a, b) => b.ms - a.ms).slice(0, 5),
      lastReminderPoll: bucket?.lastReminderPoll ?? null,
      lastReminderFailure: bucket?.lastReminderFailure ?? null,
    };
  }
}
