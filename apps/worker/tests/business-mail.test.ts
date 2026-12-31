import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MailCommand, MailAccount, MailDraft, MailParty } from '@erp/contracts';
import { datesFor } from '../mail/documents.mjs';
import { Engine, nextRun } from '../mail/engine.mjs';
import { Store, type Owner, type Alert } from '../mail/store.mjs';
import { authorize, complete, captureMailbox, submitProvider } from '../mail/transport.mjs';

function needed<T>(x: T | undefined) {
  if (x === undefined) throw Error('Missing test fixture');
  return x;
}
const owner = () => ({ company: randomUUID(), tenant: randomUUID(), subject: randomUUID() });
const sender: MailAccount = {
  id: randomUUID(),
  owner: randomUUID(),
  address: 'qa@example.test',
  name: 'Testing',
  signature: 'Office',
  department: 'Accounts',
  shared: true,
  preferred: true,
  provider: 'google',
  allow: [],
};
const sample = {
  kind: 'note',
  subject: 'Test',
  body: '<test>',
  repeat: 'once',
  to: ['one@example.test'],
  cc: ['two@example.test'],
  bcc: ['three@example.test'],
} as const;
const config = () => ({
  portal: 'MY' as const,
  key: randomBytes(32).toString('hex'),
  storage: randomBytes(32).toString('hex'),
  password: randomBytes(32).toString('hex'),
});
class Sandbox extends Store {
  employee = randomUUID();
  entries = new Map<string, string>();
  admin = randomUUID();
  user = this.admin;
  data: MailParty[] = [1, 2].map((n) => ({
    id: randomUUID(),
    name: 'Agent ' + String(n),
    kind: 'agent',
    due: '46.0000',
    overdue: '0.0000',
  }));
  items: Alert[] = [
    {
      id: randomUUID(),
      party: needed(this.data[0]).id,
      days: 0,
      open: true,
      paid: false,
      amount: '46.0000',
      number: 'TEST-1',
      date: '2026-12-31',
    },
  ];
  override async access() {
    return {
      admin: this.user === this.admin,
      id: this.user,
      company: 'Office',
      zone: 'Asia/Dhaka',
      currency: 'BDT',
      master: true,
      ledger: true,
      cost: true,
      payroll: true,
      ticket: true,
    };
  }
  override async parties() {
    return this.data;
  }
  override async alerts() {
    return this.items;
  }
  override async bus<T>(op: string, id?: string, v?: unknown): Promise<T> {
    const k = op + ':' + needed(id);
    if (v !== undefined) this.entries.set(k, this.seal(op, needed(id), v));
    return this.entries.get(k) as T;
  }
  override async read<T>(
    _o: Owner,
    kind: string,
    to?: string,
    ref?: string,
    from?: string,
  ): Promise<T> {
    const party = this.data.find((p) => p.id === ref);
    const header = {
      company: 'Sample business',
      currency: this.cfg.portal === 'BD' ? 'BDT' : 'MYR',
    };
    if (['receipt', 'voucher', 'refund'].includes(kind))
      return {
        ...header,
        data: {
          number: 'TEST-1',
          date: '2026-12-31',
          customer: 'Sample agent',
          amount: '234.1300',
          remaining: '25.0000',
          paid: '14.0000',
        },
      } as T;
    if (kind === 'payslip')
      return {
        ...header,
        data: {
          period: '2026-12-01',
          slips: [
            {
              id: this.employee,
              name: 'Sample staff',
              basic: '1000',
              allowance: '0',
              overtime: '0',
              bonus: '0',
              commission: '0',
              gross: '1000',
              employeeContributions: '0',
              advances: '0',
              net: '1000',
            },
          ],
        },
      } as T;
    if (kind !== 'statement' && kind !== 'reminder') throw Error('Unexpected document');
    return {
      company: 'Local',
      currency: 'BDT',
      data: {
        party: { ...party, balance: party?.due },
        entries: [],
        opening: party?.due,
        activityDebit: '0.0000',
        activityCredit: '0.0000',
        supplier: false,
        from,
        to,
      },
    } as T;
  }
}
async function setup(portal: 'MY' | 'BD' = 'MY') {
  const store = new Sandbox({ ...config(), portal }),
    o = owner(),
    guest = randomUUID(),
    deliveries: string[][] = [];
  const e = new Engine(store, {
    close: () => undefined,
    async send(msg) {
      deliveries.push(msg.to);
      return { raw: Buffer.from(msg.body) };
    },
  });
  const command = (command: MailCommand) => e.command({ ...o, command, time: Date.now() });
  const view = async () => needed((await command({ action: 'view' })).view);
  const result = await command({
    action: 'connect',
    sender: {
      provider: 'google',
      name: 'Local',
      address: 'office@example.test',
      signature: 'Office',
      shared: true,
      preferred: true,
      department: 'Accounts',
      allow: [guest, randomUUID()],
    },
  });
  const account = needed(needed(result.view).accounts[0]).id;
  const draft: MailDraft = { ...sample, to: ['one@example.test'], cc: [], bcc: [], account };
  return { store, o, e, guest, command, view, account, draft, deliveries };
}
describe('Company correspondence', () => {
  it.each(['MY', 'BD'] as const)(
    'captures private receipts, vouchers, refund confirmations and payslips for %s',
    async (portal) => {
      const { store, command, draft, o, view } = await setup(portal);
      const sink = await captureMailbox();
      const runner = new Engine(store, sink);
      try {
        for (const kind of ['receipt', 'voucher', 'refund', 'payslip'] as const) {
          const message = { ...draft, kind, document: randomUUID(), employee: store.employee };
          const reply = await command({
            action: 'compose',
            task: 'preview',
            token: randomUUID(),
            message,
          });
          expect(reply.preview?.doc?.currency).toBe(portal === 'MY' ? 'MYR' : 'BDT');
          if (kind === 'payslip')
            await expect(
              command({
                action: 'compose',
                task: 'send',
                token: randomUUID(),
                message: { ...message, bcc: ['copy@example.test'] },
              }),
            ).rejects.toThrow('one recipient');
          await command({ action: 'compose', task: 'send', token: randomUUID(), message });
          await runner.tick(o.company);
          const i = needed((await view()).items[0]);
          expect(i.status).toBe('Delivered');
          const download = await command({ action: 'item', id: i.id, task: 'download' });
          expect(Buffer.from(needed(download.file), 'base64').subarray(0, 4).toString()).toBe(
            '%PDF',
          );
        }
      } finally {
        sink.close();
      }
    },
    90000,
  );
  it('saves templates, schedules individual messages, cancels on disconnect and rechecks user access', async () => {
    const { command, draft, account, view, e, o, store, deliveries } = await setup();
    await command({
      action: 'template',
      kind: 'note',
      subject: 'Sample',
      body: 'Hello {{company}}',
    });
    expect((await view()).templates.note?.subject).toBe('Sample');
    const at = new Date(Date.now() + 86400000).toISOString();
    await command({
      action: 'compose',
      task: 'send',
      token: randomUUID(),
      message: { ...draft, at },
    });
    const saved = await e.state(o);
    const i = needed(saved.items[0]);
    expect(i.status).toBe('Scheduled');
    expect(await e.tick(o.company)).toBe(false);
    i.at = new Date(Date.now() - 1000).toISOString();
    await e.save(saved);
    await e.tick(o.company);
    expect(deliveries).toHaveLength(1);
    await command({
      action: 'compose',
      task: 'send',
      token: randomUUID(),
      message: { ...draft, at },
    });
    await command({ action: 'item', id: account, task: 'disconnect' });
    expect(needed((await view()).items[0]).status).toBe('Cancelled');
    store.user = randomUUID();
    await expect(command({ action: 'item', id: i.id, task: 'download' })).rejects.toThrow(
      'unavailable',
    );
  });
  it('checks all four encoders and real loopback SMTP delivery, Bcc and PDF', async () => {
    const sink = await captureMailbox();
    try {
      for (const provider of ['google', 'microsoft', 'domain', 'smtp'] as const) {
        const letter = {
          ...sample,
          id: randomUUID(),
          to: [...sample.to],
          cc: [...sample.cc],
          bcc: [...sample.bcc],
          account: {
            ...sender,
            provider,
            domain: 'example.test',
            host: 'smtp.example.test',
            port: 587 as const,
          },
          pdf: Buffer.from('%PDF-1.7\ntest\n%%EOF'),
        };
        const incoming = await sink.send(letter);
        if (typeof incoming === 'string') throw Error(incoming);
        const raw = incoming.raw.toString();
        expect(raw).not.toContain('three@example.test');
        expect(raw).toContain('two@example.test');
        expect(raw).toContain(letter.pdf.toString('base64'));
        expect(raw).toContain('one@example.test');
        expect(await sink.send({ ...letter, to: ['address@fail.test'] })).toBe('Failed');
        expect(await sink.send({ ...letter, to: ['address@bounce.test'] })).toBe('Bounced');
        await expect(
          submitProvider(letter, { token: 'x', verified: 'unverified@example.test' }, async () => {
            throw Error('No egress');
          }),
        ).rejects.toThrow('Unverified sender');
      }
    } finally {
      sink.close();
    }
  }, 30000);
  it('binds OAuth state to actor, expiry and single use', async () => {
    const client = {
      provider: 'google' as const,
      callback: 'https://localhost/cb',
      id: 'sandbox',
      secret: randomUUID(),
    };
    const request = authorize(client, 'staff');
    const http = async (url: string) =>
      Response.json(
        url.endsWith('token')
          ? { access_token: 'test', refresh_token: 'test', expires_in: 10 }
          : { email: sender.address, email_verified: true },
      );
    for (const [actor, state] of [
      ['other', request.state],
      ['staff', 'invalid'],
    ] as const)
      await expect(complete(client, http, request, state, 'code', actor)).rejects.toThrow(
        'expired',
      );
    expect((await complete(client, http, request, request.state, 'code', 'staff')).address).toBe(
      sender.address,
    );
    await expect(complete(client, http, request, request.state, 'code', 'staff')).rejects.toThrow(
      'expired',
    );
  });
  it('isolates company copies and rejects tampering', () => {
    const store = new Store(config()),
      id = randomUUID(),
      value = store.seal('copy', id, { letter: 'private' });
    expect(() => store.open('company', id, value)).toThrow();
    expect(() => store.open('copy', randomUUID(), value)).toThrow();
    expect(() => store.open('copy', id, 'AAAA' + value.slice(4))).toThrow();
    expect(store.open('copy', id, value)).toEqual({ letter: 'private' });
    const other = new Store({ ...store.cfg, portal: 'BD' });
    expect(() => other.open('copy', id, value)).toThrow();
  });
  it('keeps sender grants private and prevents duplicate send and self-escalation', async () => {
    const { store, e, guest, o, view, account, draft, command, deliveries } = await setup();
    store.user = guest;
    expect((await view()).accounts[0]?.allow).toEqual([guest]);
    const token = randomUUID();
    await command({ action: 'compose', token, task: 'send', message: draft });
    await command({ action: 'compose', token, task: 'send', message: draft });
    expect((await view()).items).toHaveLength(1);
    await e.tick(o.company);
    expect(deliveries).toHaveLength(1);
    store.user = randomUUID();
    expect((await view()).accounts).toHaveLength(0);
    expect((await view()).items).toHaveLength(0);
    await expect(command({ action: 'item', id: account, task: 'test' })).rejects.toThrow(
      'unavailable',
    );
    await expect(e.state({ ...o, tenant: randomUUID() })).rejects.toThrow('Company changed');
  });
  it('cancels settled bulk items and sends a separate statement to each selected open party', async () => {
    const { store, e, o, view, account, command, deliveries } = await setup();
    const b = {
      action: 'bulk',
      account,
      kind: 'statement',
      parties: store.data.map((p, index) => ({
        party: p.id,
        address: String(index) + '@example.test',
      })),
    } as const;
    await command({ ...b, token: randomUUID() });
    await command({ ...b, token: randomUUID() });
    expect((await view()).items).toHaveLength(2);
    needed(store.data[0]).due = '0.0000';
    await e.tick(o.company);
    await e.tick(o.company);
    expect(deliveries).toEqual([['1@example.test']]);
    expect((await view()).items.map((r) => r.status).sort()).toEqual(['Cancelled', 'Delivered']);
  }, 30000);
  it('sends one due reminder and one settlement acknowledgement, suppresses repeats', async () => {
    const { store, e, o, command, deliveries } = await setup();
    await command({
      action: 'contact',
      party: needed(store.data[0]).id,
      address: 'agent@example.test',
    });
    await command({
      action: 'settings',
      limit: 50,
      delays: [-3, 0, 7, 15, 30],
      time: '00:00',
      automatic: true,
      acknowledge: true,
    });
    const tick = async () => {
      const s = await e.state(o);
      s.lastCheck = undefined;
      await e.save(s);
      await e.tick(o.company);
    };
    await tick();
    await tick();
    expect(deliveries).toHaveLength(1);
    needed(store.data[0]).due = '0.0000';
    Object.assign(needed(store.items[0]), { open: false, paid: true });
    await tick();
    await tick();
    expect(deliveries).toEqual([['agent@example.test'], ['agent@example.test']]);
  }, 30000);
  it('keeps complete reporting periods on both calendars', async () => {
    const { draft } = await setup();
    expect(datesFor({ ...draft, repeat: 'monthly' }, '2028-03-01')).toEqual({
      from: '2028-02-01',
      until: '2028-02-29',
    });
    expect(datesFor({ ...draft, repeat: 'weekly' }, '2027-01-04')).toEqual({
      from: '2026-12-28',
      until: '2027-01-03',
    });
    for (const [zone, hour] of [
      ['Asia/Dhaka', '18'],
      ['Asia/Kuala_Lumpur', '16'],
    ] as const) {
      const at = '2026-12-31T' + hour + ':00:00.000Z';
      expect(nextRun(at, 'monthly', zone, new Date(at))).toBe('2027-01-31T' + hour + ':00:00.000Z');
    }
  });
});
