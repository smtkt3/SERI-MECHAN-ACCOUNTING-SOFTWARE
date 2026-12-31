import type { ScaleEvidence } from './scale-evidence';
import {
  backupMaxAge,
  heartbeatMaxAge,
  type MonitorSnapshot,
  type OperatorPanel,
  type PlatformPreferences,
} from '@erp/contracts';
export type Targets = NonNullable<PlatformPreferences['backups']>;
export interface Monitor {
  performance?: {
    active: number;
    requests: number;
    pending: number;
    p95Ms: number;
    errors: number;
    evidence?: ScaleEvidence;
  };
  panel: OperatorPanel;
  latency: number;
  authMs: number | null;
  uptime: number;
  outages: number;
  snapshot?: MonitorSnapshot | null;
}
const day = 86400000;
function fresh(stamp: string | undefined, now: number, limit: number) {
  if (!stamp) return false;
  const age = now - Date.parse(stamp);
  return age >= -60000 && age < limit;
}
export function evaluate(info: Monitor, targets?: Targets) {
  const now = Date.parse(info.panel.checkedAt);
  const snapshot = info.snapshot;
  const worker = fresh(snapshot?.heartbeat, now, heartbeatMaxAge);
  const site = worker && typeof snapshot?.siteMs === 'number';
  const provider = snapshot?.provider;
  const current = worker && fresh(provider?.checkedAt, now, backupMaxAge);
  const state = !provider
    ? 'Unknown'
    : !current
      ? 'Stale'
      : provider.status === 'unavailable'
        ? 'Unavailable'
        : provider.status === 'failed'
          ? 'Failed'
          : provider.status === 'pending'
            ? 'In progress'
            : !provider.latest
              ? 'None listed'
              : targets && !fresh(provider.latest, now, targets.intervalHours * 3600000)
                ? 'Overdue'
                : 'Available';
  const jobs = (['Database', 'Files', 'Restore drill'] as const).map((kind) => {
    const last = info.panel.records.find((x) => x.kind === kind);
    const recorded = last ? Date.parse(last.completed) : 0;
    const expires = last?.retainedUntil ? Date.parse(last.retainedUntil) + day : 0;
    const due =
      targets && last
        ? recorded +
          (kind === 'Restore drill' ? targets.drillDays * day : targets.intervalHours * 3600000)
        : 0;
    const status = !last
      ? 'No evidence'
      : last.outcome === 'Failed'
        ? 'Failed'
        : expires && expires <= now
          ? 'Expired'
          : due && due <= now
            ? 'Overdue'
            : targets &&
                kind !== 'Restore drill' &&
                expires - recorded < targets.retentionDays * day
              ? 'Short retention'
              : 'Recorded';
    return {
      kind,
      status,
      completed: last?.completed ?? null,
      retainedUntil: last?.retainedUntil ?? null,
      due: due ? new Date(due).toISOString() : null,
    };
  });
  const health: string[] = [];
  const backups: string[] = [];
  if (!worker) health.push('Worker heartbeat missing. Check the local monitoring process.');
  else if (!site)
    health.push('Subscriber sign-in is unavailable. Check the local subscriber service.');
  if (info.authMs === null)
    health.push('Auth check failed. Verify connectivity before retrying sign-in.');
  if (state === 'None listed')
    backups.push('No completed database backup is listed. Verify independent backup coverage.');
  else if (state === 'Failed')
    backups.push('The latest listed database backup failed. Review the provider job.');
  else if (state === 'Overdue')
    backups.push('The latest listed database backup is overdue. Check the backup schedule.');
  else if (state !== 'Available' && state !== 'In progress')
    backups.push('Backup status is unverified. Check the monitoring worker and provider login.');
  for (const job of jobs) {
    if (
      job.status === 'Recorded' ||
      (job.kind === 'Database' && job.status === 'No evidence' && state !== 'Available')
    )
      continue;
    if (job.kind === 'Database' && job.status === 'No evidence') {
      backups.push('Confirm retention for the listed database backup.');
      continue;
    }
    const label =
      job.kind === 'Files'
        ? 'File backup'
        : job.kind === 'Database'
          ? 'Independent database backup'
          : 'Restore drill';
    backups.push(
      label +
        ' · ' +
        job.status.toLowerCase() +
        '. ' +
        (job.status === 'No evidence'
          ? 'Record a verified result.'
          : 'Review the last job and record the next result.'),
    );
  }
  return { worker, site, current, state, jobs, health, backups };
}

// An allowlist keeps user names, references, security events and agency data out of exports.
export function statusReport(info: Monitor, targets?: Targets) {
  const { worker, site, state, jobs, health, backups } = evaluate(info, targets);
  return {
    checkedAt: info.panel.checkedAt,
    targets: targets ?? null,
    checks: {
      worker,
      site,
      siteMs: info.snapshot?.siteMs ?? null,
      heartbeat: info.snapshot?.heartbeat ?? null,
      authMs: info.authMs,
      apiMs: info.latency,
      dbMs: info.panel.dbMs ?? null,
      errorsSinceRestart: info.outages,
    },
    providerStatus: state,
    provider: info.snapshot?.provider ?? null,
    operatorEvidence: jobs,
    alerts: [...health, ...backups],
    changes: info.snapshot?.changes ?? [],
  };
}
