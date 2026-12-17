import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { backupListingSchema, type MonitorSnapshot, type ProviderCheck } from '@erp/contracts';

const execute = promisify(execFile);
const project = 'puwoukgphqxbwalfsseq';
const checksum = '14814afa6fe59081eb9f24709fc077226bf89bc25cf77ee3bcb19565f3ef8899';
export function providerState(raw: unknown, now: Date): ProviderCheck {
  const parsed = backupListingSchema.parse(raw);
  const jobs = parsed.backups.sort((a, b) => Date.parse(b.inserted_at) - Date.parse(a.inserted_at));
  const recent = jobs[0];
  const done = jobs.filter((job) => job.status === 'COMPLETED');
  const latest = done[0];
  const start = parsed.physical_backup_data?.earliest_physical_backup_date_unix;
  const end = parsed.physical_backup_data?.latest_physical_backup_date_unix;
  const validWindow =
    start && end && start > 0 && start <= end && end * 1000 <= now.getTime() + 60000;
  if (recent && Date.parse(recent.inserted_at) > now.getTime() + 60000)
    throw Error('Invalid backup date');
  return {
    checkedAt: now.toISOString(),
    status: !recent
      ? 'empty'
      : recent.status === 'COMPLETED'
        ? 'available'
        : ['FAILED', 'ERROR', 'CANCELLED', 'CANCELED'].includes(recent.status)
          ? 'failed'
          : ['PENDING', 'IN_PROGRESS', 'IN-PROGRESS', 'RUNNING', 'STARTED'].includes(recent.status)
            ? 'pending'
            : 'unavailable',
    completed: done.length,
    latest: latest ? new Date(latest.inserted_at).toISOString() : null,
    pitr: parsed.pitr_enabled,
    windowStart: validWindow ? new Date(start * 1000).toISOString() : null,
    windowEnd: validWindow ? new Date(end * 1000).toISOString() : null,
  };
}

// Only the desktop worker may call the dedicated CLI. Never use the default profile,
// a browser-supplied target, or an API key passed through the console.
export async function pollProvider(directory: string): Promise<ProviderCheck> {
  try {
    const profile = join(directory, 'seri-mechan.json');
    const cli = join(directory, 'backup-status.exe');
    const fingerprint = createHash('sha256');
    for await (const bytes of createReadStream(cli)) fingerprint.update(bytes as Buffer);
    if (fingerprint.digest('hex') !== checksum) throw Error('Unexpected CLI');
    const settings: unknown = JSON.parse(await readFile(profile, 'utf8'));
    if (
      !settings ||
      typeof settings !== 'object' ||
      !('api_url' in settings) ||
      (settings.api_url !== 'https://api.supabase.com' &&
        settings.api_url !== 'https://api.supabase.com/')
    )
      throw Error('Unexpected provider');
    const { stdout } = await execute(
      cli,
      [
        'backups',
        'list',
        '--profile',
        profile,
        '--project-ref',
        project,
        '--output',
        'json',
        '--agent',
        'no',
      ],
      {
        cwd: directory,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          SUPABASE_HOME: directory,
          SUPABASE_TELEMETRY_DISABLED: '1',
          SUPABASE_ACCESS_TOKEN: undefined,
        },
      },
    );
    return providerState(JSON.parse(stdout), new Date());
  } catch {
    return {
      status: 'unavailable',
      checkedAt: new Date().toISOString(),
      completed: 0,
      latest: null,
      pitr: null,
      windowStart: null,
      windowEnd: null,
    };
  }
}

export async function checkSubscriber() {
  const began = performance.now();
  try {
    const response = await fetch('http://127.0.0.1:54877/sign-in', {
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      cache: 'no-store',
    });
    if (
      response.status === 200 &&
      response.headers.get('content-type')?.startsWith('text/html') &&
      (await response.text()).includes('Seri Mechan')
    )
      return Math.round(performance.now() - began);
    if (!response.bodyUsed) await response.body?.cancel();
  } catch {
    // Connection and timeout details stay out of the snapshot.
  }
  return null;
}

export function observe(
  snapshot: MonitorSnapshot,
  siteMs: number | null,
  provider: ProviderCheck | null,
  now: Date,
) {
  const at = now.toISOString();
  const record = (
    service: MonitorSnapshot['changes'][number]['service'],
    status: ProviderCheck['status'],
  ) => {
    if (snapshot.changes.find((change) => change.service === service)?.status === status) return;
    snapshot.changes.unshift({ service, status, at });
    snapshot.changes.length = Math.min(30, snapshot.changes.length);
  };
  record('Subscriber site', siteMs === null ? 'unavailable' : 'available');
  if (provider) record('Supabase backups', provider.status);
  snapshot.heartbeat = at;
  snapshot.siteMs = siteMs;
  snapshot.provider = provider;
}
