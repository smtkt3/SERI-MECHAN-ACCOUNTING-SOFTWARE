// Operator-only local report. Emit counts alone, never a sender, customer, message or PDF.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config, Store } from './store.mts';
import { day } from './documents.mts';
import type { MailStatus } from '@erp/contracts';

interface Counters {
  zone: string;
  items: { status: MailStatus; time: string; bytes?: number }[];
  accounts: { id: string }[];
}
if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
  throw Error('Local desktop required');
for (const portal of ['MY', 'BD'] as const) {
  try {
    const path = join(
      process.env.LOCALAPPDATA,
      'Seri Mechan Accounting',
      'Mail-26-Keys',
      portal + '-box.json',
    );
    const cfg = config.parse(JSON.parse(await readFile(path, 'utf8')));
    if (cfg.portal !== portal) throw Error('Wrong local profile');
    const db = new Store(cfg);
    db.client.on('error', () => {
      process.exitCode = 1;
    });
    try {
      await db.client.connect();
      const counts = {
        portal,
        companies: 0,
        senders: 0,
        deliveredThisMonth: 0,
        pending: 0,
        needsReview: 0,
        deliveredBytes: 0,
      };
      for (const company of await db.bus<string[]>('companies')) {
        const state = await db.get<Counters>('company', company);
        if (!state) continue;
        const month = day(state.zone).slice(0, 7);
        counts.companies++;
        counts.senders += state.accounts.length;
        for (const item of state.items) {
          if (item.status === 'Delivered') {
            if (day(state.zone, new Date(item.time)).startsWith(month)) counts.deliveredThisMonth++;
            counts.deliveredBytes += item.bytes ?? 0;
          }
          if (['Failed', 'Bounced', 'Review'].includes(item.status)) counts.needsReview++;
          if (['Queued', 'Scheduled', 'Delivering'].includes(item.status)) counts.pending++;
        }
      }
      process.stdout.write(JSON.stringify(counts) + '\n');
    } finally {
      await db.client.end().catch(() => undefined);
    }
  } catch {
    process.stderr.write(portal + ' mail metrics unavailable.\n');
    process.exitCode = 1;
  }
}
