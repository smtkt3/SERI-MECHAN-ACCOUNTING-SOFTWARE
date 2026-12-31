// ADR-057 desktop sidecar. Run only with Start-LocalBrief.ps1 on the trial PC.
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
const { Client } = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
)('pg') as typeof import('pg');
const approved = 'a5fa06fb5bc88c4a0a8cf86b7a62f04cd7a9b3df1968554578efdaedd4298e04';
export const allowed = (dest: string) =>
  /^[a-z0-9.]+@gmail\.com$/.test(dest) &&
  createHash('sha256').update(dest).digest('hex') === approved;
const sites = ['BD', 'MY', 'Admin'] as const;
type Site = (typeof sites)[number];
const port = { BD: 4868, MY: 4866, Admin: 4867 };
const dir = join(process.env.LOCALAPPDATA ?? '', 'Seri Mechan Accounting', 'Briefings');
function save(file: string, record: unknown) {
  const temp = join(dir, randomUUID() + '.tmp');
  writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  renameSync(temp, join(dir, file + '.json'));
}
function read(file: string) {
  const path = join(dir, file + '.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}
export function windowAt(site: Site, now: Date) {
  const timeZone = site === 'BD' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur';
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  const slot = clock.slice(0, 2) + ':00';
  const report =
    clock < '18:00' ? new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10) : day;
  return {
    timeZone,
    day,
    report,
    slot,
    due: ['09:00', '18:00'].includes(slot) && clock.slice(-2) < '30',
  };
}
async function online(site: Site) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: port[site], timeout: 2000 });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket
      .once('connect', () => finish(true))
      .once('timeout', () => finish(false))
      .once('error', () => finish(false));
  });
}
type Sales = {
  day: string;
  currency: string;
  tickets: number;
  customers: number;
  agents: number;
  sales: string;
};
export function salesRows(site: 'BD' | 'MY', day: string, row: Sales) {
  if (
    !row ||
    row.day !== day ||
    row.currency !== (site === 'BD' ? 'BDT' : 'MYR') ||
    ![row.customers, row.agents, row.tickets].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    typeof row.sales !== 'string' ||
    !/^\d{1,26}(?:\.\d{1,8})?$/.test(row.sales)
  )
    throw Error('No verified figures');
  return [
    ['Gross ticket sales', row.currency + ' ' + row.sales],
    ['Tickets sold', String(row.tickets)],
    ['Direct buyers', String(row.customers)],
    ['Buying agents', String(row.agents)],
  ];
}
async function figures(site: Site, report: string) {
  if (!(await online(site))) throw Error('Site offline');
  if (site === 'Admin')
    return Promise.all(
      sites.map(async (s) => [s + ' web listener', (await online(s)) ? 'Online' : 'Unavailable']),
    );
  const bd = site === 'BD';
  const password = process.env['BRIEF_' + site];
  if (!password || !/^[0-9a-f]{64}$/.test(password)) throw Error('Profile offline');
  const client = new Client({
    host: '127.0.0.1',
    port: bd ? 54886 : 54899,
    database: bd ? 'seri_bd_development' : 'erp_phase07_browser',
    user: 'erp_local_brief',
    password,
    ssl: false,
    connectionTimeoutMillis: 4000,
    statement_timeout: 5000,
    query_timeout: 7000,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    const result = await client.query<{ item: Sales }>('SELECT reporting.local_brief() AS item');
    return salesRows(site, report, result.rows[0]!.item);
  } finally {
    await client.end();
  }
}
export function letter(site: Site, stamp: ReturnType<typeof windowAt>, rows: string[][]) {
  const admin = site === 'Admin';
  const title = admin ? 'Service overview' : 'Ticket sales briefing';
  const date = admin ? stamp.day : stamp.report;
  const label = site === 'BD' ? 'Bangladesh' : admin ? 'Super Admin' : 'Malaysia';
  const foot = admin
    ? 'Local listener check only. Sign in to review subscribers.'
    : 'Posted ticket sales only. Gross sales exclude refunds and are separate from collections and profit.';
  const subject = '[TEST] Seri AI · ' + label + ' · ' + title + ' · ' + date;
  const text = [
    subject,
    stamp.timeZone,
    ...rows.map((pair) => pair.join('  ')),
    foot,
    'Local test only • No reply needed',
  ].join('\n');
  const html =
    '<div style="background:#edf3f8;padding:24px 10px;font:15px Arial;color:#16334b"><table role="presentation" style="margin:auto;width:100%;max-width:550px;border-spacing:0;background:white;border-radius:14px;overflow:hidden"><tr><td style="background:#0a3042;color:white;padding:28px"><b style="color:#81ebd5;letter-spacing:2px">SERI AI &nbsp; / &nbsp; LOCAL TEST</b><h1 style="font-size:24px">' +
    title +
    '</h1>' +
    label +
    ' &nbsp; · &nbsp; ' +
    date +
    ' &nbsp; · &nbsp; ' +
    stamp.timeZone +
    '</td></tr><tr><td style="padding:20px 28px"><table width="100%" cellpadding="10" style="border-collapse:collapse">' +
    rows
      .map(
        ([k, v]) =>
          '<tr style="border-bottom:1px solid #e0e8ef"><th align="left" style="font-weight:400">' +
          k +
          '</th><td align="right" style="color:#006855;font-weight:bold">' +
          v +
          '</td></tr>',
      )
      .join('') +
    '</table><p style="font-size:13px;line-height:1.6;color:#506680">' +
    foot +
    '</p></td></tr></table></div>';
  return { subject, text, html };
}
type State = {
  site: Site;
  slot: string;
  status: string;
  at: string;
  id?: string;
  attempts: number;
};
async function send(site: Site, trial: boolean, now: Date) {
  const stamp = windowAt(site, now);
  const slot = trial ? 'trial' : stamp.slot;
  const enabled = () =>
    trial || (stamp.due && read('preferences')?.[site]?.includes(slot) === true);
  if (!enabled()) return;
  const key = ['seri-local-v1', site, stamp.day, slot.replace(':', '')].join('-');
  const old = read(key) as State | null;
  if (old && ((old.status !== 'Unavailable' && old.status !== 'Throttled') || old.attempts >= 3))
    return;
  const state: State = {
    site,
    slot,
    status: 'Unavailable',
    at: now.toISOString(),
    attempts: (old?.attempts ?? 0) + 1,
  };
  const update = (status: string) => {
    state.status = status;
    save(key, state);
    save('last-' + site, state);
  };
  let message;
  try {
    message = letter(site, stamp, await figures(site, stamp.report));
  } catch {
    update('Unavailable');
    return;
  }
  const dest = process.env.BRIEF_DEST ?? '';
  const api = process.env.BRIEF_KEY ?? '';
  if (!enabled() || !allowed(dest) || !/^re_[a-zA-Z0-9_-]+$/.test(api))
    throw Error('Delivery disabled');
  const headers = { Authorization: 'Bearer ' + api };
  // Persist reservation before transport. A crash or uncertain response never causes a blind resend.
  update('Unconfirmed');
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({
        from: 'Seri Mechan <accounts@notify.seritrip.com>',
        to: [dest],
        ...message,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) {
      update(r.status === 429 ? 'Throttled' : r.status >= 500 ? 'Unconfirmed' : 'Rejected');
      return;
    }
    const { id } = (await r.json()) as { id: string };
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    state.id = id;
    update('Accepted');
    await wait(4500);
    const receipt = await fetch('https://api.resend.com/emails/' + id, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!receipt.ok) return;
    const event = (await receipt.json()) as { last_event: string; id: string };
    if (
      event.id === id &&
      ['delivered', 'bounced', 'failed', 'suppressed'].includes(event.last_event)
    )
      update(event.last_event);
  } catch {
    /* No retry when the provider outcome is uncertain. */
  }
}
async function run() {
  if (
    process.platform !== 'win32' ||
    !process.env.LOCALAPPDATA ||
    !allowed(process.env.BRIEF_DEST ?? '')
  )
    throw Error('Local only');
  const trial = process.argv.includes('--test');
  do {
    if (existsSync(join(dir, 'STOP'))) return;
    if (!trial) save('heartbeat', { at: new Date().toISOString() });
    for (const site of sites) {
      if (existsSync(join(dir, 'STOP'))) return;
      await send(site, trial, new Date());
      if (trial)
        process.stdout.write(
          site + ' ' + String(read('last-' + site)?.status ?? 'Disabled') + '\n',
        );
    }
    if (trial) return;
    await wait(60000);
  } while (true);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void run().catch(() => {
    process.exitCode = 1;
    process.stderr.write('Local briefing worker stopped. Review configuration.\n');
  });
