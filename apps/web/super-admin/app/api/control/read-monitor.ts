import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { monitorEnvelopeSchema } from '@erp/contracts';

export async function readMonitor() {
  const run = process.env.ERP_MONITOR_RUN;
  const base = process.env.LOCALAPPDATA;
  if (!run || !base) return null;
  try {
    const raw = await readFile(
      join(base, 'Seri Mechan Accounting', 'Subscriber CLI', 'monitor.json'),
      'utf8',
    );
    if (raw.length > 16384) return null;
    const parsed = monitorEnvelopeSchema.parse(JSON.parse(raw));
    return parsed.run === run ? parsed.snapshot : null;
  } catch {
    return null;
  }
}
