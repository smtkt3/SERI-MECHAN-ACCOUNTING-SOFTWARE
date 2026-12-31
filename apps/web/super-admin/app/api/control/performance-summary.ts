import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evidenceSchema } from '../../scale-evidence';
import type { Monitor } from '../../monitoring';
const windowMs = 900000;
const recent: { at: number; ms: number; failed: boolean }[] = [];
let pending = 0;
export async function measured<T extends { status: number }>(handle: () => Promise<T>): Promise<T> {
  const start = performance.now();
  pending++;
  let failed = true;
  try {
    const response = await handle();
    failed = response.status >= 500;
    return response;
  } finally {
    pending--;
    if (recent.length >= 2048) recent.shift();
    recent.push({ at: Date.now(), ms: Math.ceil(performance.now() - start), failed });
  }
}
export async function performanceSummary(
  sessions: Iterable<{ last: number; expires: number; verified: boolean; subject: string }>,
): Promise<Monitor['performance']> {
  const now = Date.now();
  const active = new Set<string>();
  for (const s of sessions)
    if (s.verified && s.expires > now && s.last > now - windowMs) active.add(s.subject);
  const rows = recent.filter((x) => x.at > now - windowMs).sort((a, b) => a.ms - b.ms);
  const result: NonNullable<Monitor['performance']> = {
    active: active.size,
    requests: rows.length,
    errors: rows.filter((x) => x.failed).length,
    p95Ms: rows[Math.ceil(rows.length * 0.95) - 1]?.ms ?? 0,
    pending: Math.max(0, pending - 1),
  };
  const base = process.env.LOCALAPPDATA;
  if (!base) return result;
  try {
    const json = await readFile(
      join(base, 'Seri Mechan Accounting', 'Subscriber CLI', 'scale-demo.json'),
      'utf8',
    );
    if (json.length > 16384) return result;
    const parsed = evidenceSchema.safeParse(JSON.parse(json));
    if (parsed.success) result.evidence = parsed.data;
  } catch {
    /* Unavailable evidence must never make the console unavailable. */
  }
  return result;
}
