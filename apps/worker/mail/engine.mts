import { flights } from './flown.mts';
import { deliverApproval } from './approval.mts';
import { randomUUID } from 'node:crypto';
import {
  mailKinds,
  mailLabels,
  mailCommand,
  type MailItem,
  type MailAccount,
  type MailKind,
  type MailDraft,
  type MailResult,
  type MailView,
  type MailRule,
  type MailParty,
} from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { day, check, datesFor, money, documentFor, MailIssue, pdf } from './documents.mts';
import type { Store, Access, Owner, Request } from './store.mts';
import type { captureMailbox } from './transport.mts';

type Item = MailItem & {
  identity: Owner;
  trigger?: string;
  source?: string;
  bytes?: number;
  accountTest?: boolean;
};
interface State {
  tenant: string;
  company: string;
  accounts: MailAccount[];
  staff: Record<string, string>;
  items: Item[];
  templates: MailView['templates'];
  settings: MailRule;
  contacts: Record<string, string>;
  seen: Record<string, string>;
  tokens: string[];
  automation?: Owner;
  lastCheck?: string;
  previous: string[];
}
export type Capture = Awaited<ReturnType<typeof captureMailbox>>;
const empty = (o: Owner): State => ({
  company: o.company,
  tenant: o.tenant,
  accounts: [],
  staff: {},
  items: [],
  templates: {},
  settings: {
    action: 'settings',
    limit: 200,
    automatic: false,
    acknowledge: false,
    time: '09:00',
    delays: [-3, 0, 7, 15, 30],
  },
  contacts: {},
  seen: {},
  tokens: [],
  previous: [],
});
function permitted(a: Access, k: MailKind) {
  if (k === 'flown') return a.master && a.ticket;
  if (['payslip'].includes(k)) return a.payroll && a.admin;
  if (['trial', 'cash', 'profit', 'balance'].includes(k)) return a.cost && a.ledger;
  if (['receipt', 'refund', 'voucher', 'staff'].includes(k)) return a.ticket;
  if (['statement', 'reminder'].includes(k)) return a.master;
  return true;
}
const sendAs = (a: MailAccount, user: string) =>
  a.owner === user || (a.shared && a.allow.includes(user));
const publicItem = (item: Item): MailItem => {
  return {
    ...mailDraft(item),
    id: item.id,
    time: item.time,
    owner: item.owner,
    status: item.status,
    reason: item.reason,
    sender: item.sender,
    at: item.at,
  };
};
function stats(s: State, zone: string) {
  const today = day(zone),
    month = today.slice(0, 7);
  const records = s.items.filter((i) => i.status === 'Delivered' || i.status === 'Review');
  return {
    today: records.filter((i) => day(zone, new Date(i.time)) === today).length,
    month: records.filter((i) => day(zone, new Date(i.time)).startsWith(month)).length,
    failed: s.items.filter((i) => ['Bounced', 'Failed', 'Review'].includes(i.status)).length,
    bytes: String(Math.ceil(s.items.reduce((n, i) => n + (i.bytes ?? 0), 0) / 1024)) + ' KB',
  };
}
export function nextRun(at: string, repeat: MailDraft['repeat'], zone: string, now = new Date()) {
  const t = new Date(at);
  do {
    if (repeat === 'monthly') {
      // Both editions use constant local offsets. Keep local midnight on the correct day.
      const offset = zone === 'Asia/Dhaka' ? 360 : 480;
      const local = new Date(t.getTime() + offset * 60000);
      local.setUTCMonth(local.getUTCMonth() + 1, 1);
      t.setTime(local.getTime() - offset * 60000);
    } else t.setUTCDate(t.getUTCDate() + (repeat === 'weekly' ? 7 : 1));
  } while (t <= now);
  return t.toISOString();
}
function enqueue(s: State, owner: Owner, user: string, d: MailDraft, extra: Partial<Item> = {}) {
  const a = s.accounts.find((x) => x.id === d.account);
  check(a && sendAs(a, user), 'Select a sender you are authorised to use.');
  const recipients = [...d.to, ...d.cc, ...d.bcc];
  check(
    d.to.length && new Set(recipients).size === recipients.length,
    'Enter one or more distinct recipient addresses.',
  );
  check(d.subject && d.body, 'Enter a subject and message.');
  if (d.kind === 'payslip')
    check(recipients.length === 1, 'A payslip needs exactly one recipient.');
  check(
    d.repeat === 'once' ||
      (d.at &&
        [
          'sales',
          'cash',
          'staff',
          'receivables',
          'payables',
          'profit',
          'balance',
          'trial',
        ].includes(d.kind)),
    'Choose a start time and a supported management report.',
  );
  if (d.repeat === 'monthly')
    check(
      d.at && day(sZone(s), new Date(d.at)).endsWith('-01'),
      'Monthly reports must start on the first day of a month.',
    );
  const time = new Date().toISOString();
  const item: Item = {
    ...d,
    id: randomUUID(),
    identity: owner,
    owner: user,
    time,
    status: d.at ? 'Scheduled' : 'Queued',
    sender: a.address,
    ...extra,
  };
  s.items.unshift(item);
  return item;
}
const sZone = (s: State & { zone?: string }) => s.zone ?? 'Asia/Kuala_Lumpur';
function asLetter(
  d: MailDraft,
  account: MailAccount,
  party: MailParty | undefined,
  access: Access,
  today: string,
) {
  const dict: Record<string, string> = {
    name: party?.name ?? 'there',
    company: access.company,
    balance: party ? access.currency + ' ' + money(party.due) : '',
    date: today,
  };
  const render = (s: string) =>
    s.replace(/\{\{(name|company|balance|date)\}\}/g, (_, k: string) => dict[k] ?? '');
  return {
    subject: render(d.subject)
      .replace(/[\r\n]/g, ' ')
      .trim(),
    body: render(d.body) + (account.signature ? '\n\n' + account.signature : ''),
  };
}
import { GroupMail } from './group.mts';
export class Engine {
  private readonly groups = new GroupMail();
  store: Store;
  capture: Capture;
  constructor(store: Store, capture: Capture) {
    this.store = store;
    this.capture = capture;
  }
  async state(o: Owner) {
    const s = (await this.store.get<State>('company', o.company)) ?? empty(o);
    check(s.tenant === o.tenant && s.company === o.company, 'Company changed.');
    return s;
  }
  async save(s: State) {
    await this.store.bus('company', s.company, s);
  }
  async parties(s: State, o: Owner, a: Access) {
    const data = a.master ? await this.store.parties(o, day(a.zone)) : [];
    return data.map((p) => ({
      ...p,
      due: money(p.due),
      overdue: money(p.overdue),
      address: s.contacts[p.id],
    }));
  }
  async view(s: State, o: Owner, a: Access): Promise<MailView> {
    const list = await this.parties(s, o, a);
    const usage = stats(s, a.zone);
    return {
      capture: true,
      actor: a.id,
      admin: a.admin,
      accounts: s.accounts
        .filter((x) => sendAs(x, a.id) || (x.shared && a.admin))
        .map((x) => ({
          ...x,
          allow: x.owner === a.id ? x.allow : x.allow.filter((staff) => staff === a.id),
        })),
      items: s.items.filter((i) => i.owner === a.id && permitted(a, i.kind)).map(publicItem),
      parties: list,
      staff: a.admin ? Object.entries(s.staff).map(([id, name]) => ({ id, name })) : [],
      templates: s.templates,
      zone: a.zone,
      company: a.company,
      currency: a.currency,
      kinds: mailKinds.filter((k) => permitted(a, k)),
      settings: a.admin ? s.settings : empty(o).settings,
      usage: a.admin
        ? usage
        : stats({ ...s, items: s.items.filter((i) => i.owner === a.id) }, a.zone),
      lastCheck: s.lastCheck,
    };
  }
  private async group(s: State, o: Owner, a: Access, d: MailDraft) {
    const account = s.accounts.find((x) => x.id === d.account);
    check(
      account && sendAs(account, a.id) && permitted(a, 'receipt'),
      'Sender or receipt permission unavailable.',
    );
    const today = day(a.zone);
    const party =
      d.party && a.master
        ? (await this.store.parties(o, today)).find((x) => x.id === d.party)
        : undefined;
    return this.groups.current(this.store, o, d, account, asLetter(d, account, party, a, today));
  }
  async prepare(s: State, o: Owner, a: Access, d: MailDraft) {
    const account = s.accounts.find((x) => x.id === d.account);
    check(
      account && sendAs(account, a.id) && permitted(a, d.kind),
      'Sender or document permission unavailable.',
    );
    const today = day(a.zone);
    const party = d.party
      ? (await this.store.parties(o, today)).find((p) => p.id === d.party)
      : undefined;
    if (d.party) check(party, 'Contact is no longer active.');
    const doc = await documentFor(this.store, o, d, today, s.staff);
    return { ...asLetter(d, account, party, a, today), doc };
  }
  async command(request: Request): Promise<MailResult> {
    const { company, subject, tenant } = request;
    const o = { company, subject, tenant };
    const cmd = mailCommand.parse(request.command),
      a = await this.store.access(o);
    if (cmd.action === 'flight') {
      check(permitted(a, 'flown'), 'Ticket and customer access required.');
      check(cmd.asOf <= day(a.zone), 'Choose today or a past date.');
      if (cmd.confirm)
        check(
          a.admin && cmd.asOf === day(a.zone),
          'An administrator can verify tickets as of today.',
        );
      try {
        return { flight: await flights(this.store, o, cmd, request.branch) };
      } catch (e) {
        if (cmd.confirm)
          throw new MailIssue(
            'Could not confirm these tickets. Refresh and check the date and latest status.',
          );
        throw e;
      }
    }
    const s = await this.state(o);
    Object.assign(s, { zone: a.zone });
    const id = a.id,
      now = new Date().toISOString();
    const fresh = !s.staff[id];
    s.staff[id] ??= 'Staff ' + id.slice(0, 8);
    let notice: string | undefined;
    const current = () => this.view(s, o, a);
    if (cmd.action === 'connect') {
      const v = cmd.sender,
        old = s.accounts.find((t) => t.id === v.id);
      check(
        !v.id || (old?.owner === id && old.provider === v.provider && old.address === v.address),
        'Only the account owner can edit its settings.',
      );
      check(!v.shared || a.admin, 'Company administrator access required.');
      if (v.provider === 'domain')
        check(
          v.domain?.toLowerCase() === v.address.split('@')[1],
          'The sender must match the domain.',
        );
      if (v.provider === 'smtp')
        check(v.host && v.port, 'Enter the SMTP hostname and secure port.');
      check(
        !s.accounts.some((x) => x.address === v.address && x.id !== v.id),
        'That sender is already connected.',
      );
      const sender: MailAccount = {
        ...v,
        owner: id,
        id: v.id ?? randomUUID(),
        allow: v.shared ? v.allow : [],
        checked:
          old && old.host === v.host && old.port === v.port && old.username === v.username
            ? old.checked
            : undefined,
        health:
          old && old.host === v.host && old.port === v.port && old.username === v.username
            ? old.health
            : undefined,
      };
      for (const row of s.accounts)
        if (
          sender.preferred &&
          row.department === v.department &&
          row.shared === v.shared &&
          (v.shared || row.owner === id)
        )
          row.preferred = false;
      s.accounts = [sender, ...s.accounts.filter((x) => x.id !== v.id)];
      notice = 'Local sender saved. Use Test email to verify mailbox delivery.';
    } else if (cmd.action === 'settings') {
      check(a.admin, 'Administrator access required.');
      check(
        new Set(cmd.delays).size === cmd.delays.length && (!cmd.automatic || cmd.delays.length),
        'Enter unique reminder days.',
      );
      if (cmd.automatic || cmd.acknowledge)
        check(
          s.accounts.some(
            (x) => x.shared && x.department === 'Accounts' && x.preferred && sendAs(x, id),
          ),
          'Choose a shared default Accounts sender first.',
        );
      s.settings = { ...cmd, delays: cmd.delays.sort((x, y) => x - y) };
      s.automation = o;
      s.lastCheck = undefined;
      if (cmd.acknowledge)
        s.previous = (await this.store.alerts(o, day(a.zone)))
          .filter((i) => i.open)
          .map((i) => i.id);
      notice = 'Collection rules saved.';
    } else if (cmd.action === 'contact') {
      check(
        a.admin && a.master && (await this.parties(s, o, a)).some((p) => p.id === cmd.party),
        'Contact access required.',
      );
      if (cmd.address) s.contacts[cmd.party] = cmd.address;
      else
        s.contacts = Object.fromEntries(
          Object.entries(s.contacts).filter(([id]) => id !== cmd.party),
        );
      notice = 'Mail contact updated. The accounting record is unchanged.';
    } else if (cmd.action === 'template') {
      check(a.admin && permitted(a, cmd.kind), 'Administrator access required.');
      s.templates[cmd.kind] = { subject: cmd.subject, body: cmd.body };
      notice = 'Template saved.';
    } else if (cmd.action === 'item') {
      const sender = s.accounts.find((x) => x.id === cmd.id);
      if (cmd.task === 'disconnect') {
        check(
          sender && (sender.owner === id || (a.admin && sender.shared)),
          'You cannot disconnect this sender.',
        );
        s.accounts = s.accounts.filter((x) => x.id !== sender.id);
        for (const item of s.items)
          if (item.account === sender.id && ['Scheduled', 'Queued'].includes(item.status)) {
            item.status = 'Cancelled';
            item.reason = 'Sender disconnected';
          }
        notice = 'Sender disconnected.';
      } else if (cmd.task === 'test') {
        check(sender && sendAs(sender, id), 'Sender unavailable.');
        enqueue(
          s,
          o,
          id,
          {
            kind: 'note',
            to: [sender.address],
            cc: [],
            bcc: [],
            subject: 'Mailbox delivery check',
            body: 'Local capture test for ' + a.company + '. No external message was sent.',
            account: sender.id,
            repeat: 'once',
          },
          { accountTest: true },
        );
        notice = 'Test email queued. Check the Mail Centre test mailbox.';
      } else {
        const i = s.items.find((i) => i.id === cmd.id && i.owner === id);
        check(i && permitted(a, i.kind), 'Message unavailable.');
        if (cmd.task === 'cancel') {
          check(['Queued', 'Scheduled'].includes(i.status), 'Delivery already started.');
          i.status = 'Cancelled';
          notice = 'Schedule cancelled.';
        }
        if (cmd.task === 'remove') {
          check(i.status === 'Draft', 'Only drafts can be removed.');
          s.items = s.items.filter((x) => x !== i);
          notice = 'Draft removed.';
        }
        if (cmd.task === 'retry') {
          check(
            !i.copies,
            'Preview updated attachments from the group receipt before sending again.',
          );
          check(
            ['Failed', 'Bounced'].includes(i.status),
            'Cannot retry an uncertain or successful delivery.',
          );
          check(!s.items.some((r) => r.source === i.id), 'A retry already exists.');
          const copy = mailDraft(i);
          enqueue(
            s,
            o,
            id,
            { ...copy, at: undefined, repeat: 'once' },
            { source: i.id, trigger: i.trigger, accountTest: i.accountTest },
          );
          notice = 'Retry queued.';
        }
        if (cmd.task === 'download' || cmd.task === 'open') {
          const snapshot = await this.store.get<{ preview: MailResult['preview']; file?: string }>(
            'copy',
            i.id,
          );
          if (i.copies) {
            await this.group(s, o, a, i);
            return { preview: snapshot?.preview ?? { subject: i.subject, body: i.body } };
          }
          if (cmd.task === 'download') {
            check(snapshot?.file, 'No PDF attached.');
            return { file: snapshot.file };
          }
          return { preview: snapshot?.preview ?? { subject: i.subject, body: i.body } };
        }
      }
    } else if (cmd.action === 'compose' || cmd.action === 'bulk') {
      if (s.tokens.includes(cmd.token))
        return { view: await current(), notice: 'Already processed. Check your outbox.' };
      if (cmd.action === 'compose') {
        const d = cmd.message;
        check(permitted(a, d.kind), 'Document access required.');
        if (d.id)
          check(
            s.items.some((i) => i.id === d.id && i.status === 'Draft' && i.owner === id),
            'Draft changed. Refresh before continuing.',
          );
        if (cmd.task === 'preview')
          return {
            preview: d.copies
              ? await this.groups.review(await this.group(s, o, a, d))
              : await this.prepare(s, o, a, d),
          };
        if (d.id) s.items = s.items.filter((i) => i.id !== d.id);
        if (cmd.task === 'draft') {
          s.items.unshift({
            ...d,
            id: d.id ?? randomUUID(),
            time: now,
            sender: s.accounts.find((x) => x.id === d.account && sendAs(x, id))?.address ?? '',
            identity: o,
            owner: id,
            status: 'Draft',
          });
          notice = 'Draft saved.';
        } else {
          check(!d.at || new Date(d.at).getTime() > Date.now(), 'Choose a future delivery time.');
          const queued = enqueue(s, o, id, d);
          if (d.copies) {
            const approved = this.groups.take(await this.group(s, o, a, d), cmd.proof);
            await this.store.bus('copy', queued.id, approved);
          }
          notice = d.at ? 'Email scheduled.' : 'Queued for the local test mailbox.';
        }
      } else {
        check(permitted(a, cmd.kind), 'Document access required.');
        const parties = await this.store.parties(o, day(a.zone));
        check(
          new Set(cmd.parties.map((p) => p.party)).size === cmd.parties.length,
          'Select each contact only once.',
        );
        for (const p of cmd.parties) {
          const party = parties.find((x) => x.id === p.party && x.kind !== 'supplier');
          check(party && dec(party.due).gt(0), 'Balances changed. Refresh the recipient list.');
          const trigger = 'bulk:' + cmd.kind + ':' + p.party + ':' + day(a.zone);
          if (
            s.items.some(
              (x) =>
                x.trigger === trigger && !['Cancelled', 'Failed', 'Bounced'].includes(x.status),
            )
          )
            continue;
          enqueue(
            s,
            o,
            id,
            {
              account: cmd.account,
              party: p.party,
              kind: cmd.kind,
              to: [p.address],
              cc: [],
              bcc: [],
              repeat: 'once',
              ...(s.templates[cmd.kind] ?? {
                subject: mailLabels[cmd.kind] + ' · {{company}}',
                body: 'Dear {{name}},\n\nYour outstanding balance is {{balance}}. Please review the attached document.\n\n{{company}}',
              }),
            },
            { trigger },
          );
        }
        notice = 'Private emails queued. Same-day duplicates were skipped.';
      }
      s.tokens.push(cmd.token);
    }
    if (fresh || cmd.action !== 'view') await this.save(s);
    return { view: await current(), notice };
  }
  async automate(s: State) {
    const o = s.automation,
      r = s.settings;
    if (!o || !(r.automatic || r.acknowledge)) return;
    const a = await this.store.access(o);
    if (!a.master || !a.admin) return;
    const sender = s.accounts.find(
      (x) => x.shared && x.department === 'Accounts' && x.preferred && sendAs(x, a.id),
    );
    if (!sender) return;
    const today = day(a.zone),
      time = new Intl.DateTimeFormat('en-GB', {
        timeZone: a.zone,
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date());
    const alerts = await this.store.alerts(o, today);
    for (const line of alerts) {
      const address = s.contacts[line.party];
      if (!address) continue;
      const paid = r.acknowledge && line.paid && s.previous.includes(line.id);
      if (!paid && !(r.automatic && line.open && r.delays.includes(line.days) && time >= r.time))
        continue;
      const key = line.id + ':' + (paid ? 'paid' : String(line.days));
      if (s.seen[key]) continue;
      const to = paid
        ? address
        : line.days === r.delays.at(-1) && r.escalate
          ? r.escalate
          : address;
      const fields = paid
        ? {
            subject: 'Receipt settled · ' + line.number,
            body:
              'Hello {{name}},\n\nThe balance on receipt ' +
              line.number +
              ' is now cleared.\n\n{{company}}',
          }
        : (s.templates.reminder ?? {
            subject: 'Payment reminder · ' + line.number,
            body: 'Hello {{name}},\n\nPlease review your outstanding balance of {{balance}} as of {{date}}.\n\n{{company}}',
          });
      const item = enqueue(
        s,
        o,
        a.id,
        {
          kind: paid ? 'note' : 'reminder',
          account: sender.id,
          party: line.party,
          to: [to],
          cc: [],
          bcc: [],
          repeat: 'once',
          ...fields,
        },
        { trigger: 'auto:' + key },
      );
      s.seen[key] = item.id;
    }
    s.previous = alerts.filter((i) => i.open).map((i) => i.id);
    s.lastCheck = new Date().toISOString();
  }
  async tick(company: string) {
    const s = await this.store.get<State>('company', company);
    if (!s) return false;
    if (s.company !== company) throw new MailIssue('Company changed.');
    // A failed notification must never pause statement delivery.
    try {
      if (
        await deliverApproval(this.store, this.capture, s, async (m) => {
          if (s.items.some((i) => i.id === m.id)) return;
          const envelope = { subject: m.subject, body: m.body };
          await this.store.bus('copy', m.id, { preview: envelope, receipt: m.bytes });
          s.items.unshift({
            id: m.id,
            kind: 'note',
            account: m.account.id,
            sender: m.account.address,
            owner: m.owner,
            identity: { tenant: s.tenant, company: s.company, subject: m.senderSubject },
            to: [m.recipient],
            cc: [],
            bcc: [],
            repeat: 'once',
            time: new Date().toISOString(),
            status: 'Delivered',
            trigger: 'approval',
            bytes: m.bytes,
            ...envelope,
          });
          await this.save(s);
        })
      )
        return true;
    } catch (error) {
      failure('approval', error);
    }
    const now = new Date();
    const checkDue =
      (!s.lastCheck || now.getTime() - Date.parse(s.lastCheck) > 60000) &&
      (s.settings.automatic || s.settings.acknowledge);
    if (checkDue) {
      // Revocation of a scheduler's permissions must not block other staff's mail.
      const copy = structuredClone(s);
      try {
        await this.automate(copy);
        Object.assign(s, copy);
      } catch (error) {
        failure('collections', error);
      }
      s.lastCheck = now.toISOString();
      await this.save(s);
    }
    const i = s.items.findLast(
      (i) =>
        i.status === 'Delivering' ||
        i.status === 'Queued' ||
        (i.status === 'Scheduled' && i.at && Date.parse(i.at) <= now.getTime()),
    );
    if (!i) return false;
    if (i.status === 'Delivering') {
      i.status = 'Review';
      i.reason = 'Interrupted delivery. Verify before sending again.';
      await this.save(s);
      return true;
    }
    const a = s.accounts.find((a) => a.id === i.account);
    let attempted = false;
    try {
      const actor = await this.store.access(i.identity);
      check(actor.id === i.owner && a && sendAs(a, i.owner), 'Sender access has changed.');
      check(stats(s, actor.zone).today < s.settings.limit, 'Daily sending limit reached.');
      if (i.trigger?.startsWith('auto:')) {
        check(actor.admin, 'Review automation permissions.');
        const [, item, marker] = i.trigger.split(':');
        const line = (await this.store.alerts(i.identity, day(actor.zone))).find(
          (l) => l.id === item,
        );
        check(
          line &&
            line.party === i.party &&
            (marker === 'paid' || s.settings.delays.includes(line.days)) &&
            i.to[0] ===
              (marker !== 'paid' && line.days === s.settings.delays.at(-1) && s.settings.escalate
                ? s.settings.escalate
                : s.contacts[line.party]) &&
            (marker === 'paid'
              ? line.paid && s.settings.acknowledge
              : line.open && s.settings.automatic && String(line.days) === marker),
          'Payment or reminder conditions changed.',
        );
      }
      if (i.trigger?.startsWith('bulk:') && i.party)
        check(
          (await this.store.parties(i.identity, day(actor.zone))).some(
            (p) => p.id === i.party && dec(p.due).gt(0),
          ),
          'Balance cleared.',
        );
      check(permitted(actor, i.kind), 'Document access required.');
      if (i.repeat !== 'once' && i.at) {
        const run = enqueue(
          s,
          i.identity,
          i.owner,
          { ...mailDraft(i), ...datesFor(i, day(actor.zone, now)), at: undefined, repeat: 'once' },
          { source: i.id },
        );
        i.at = nextRun(i.at, i.repeat, actor.zone, now);
        await this.save(s);
        return !!run;
      }
      const preview: NonNullable<MailResult['preview']> = i.copies
        ? await this.groups.dispatch(this.store, i.id, await this.group(s, i.identity, actor, i))
        : await this.prepare(s, i.identity, actor, i);
      const file = preview.doc ? await pdf(preview.doc, this.store.cfg.portal === 'BD') : undefined;
      check(!file || file.length < 3500000, 'PDF too large. Shorten the reporting period.');
      i.status = 'Delivering';
      i.time = now.toISOString();
      await this.save(s);
      attempted = true;
      const out = await this.capture.send({
        id: i.id,
        account: a,
        to: i.to,
        cc: i.cc,
        bcc: i.bcc,
        subject: preview.subject,
        body: preview.body,
        pdf: file,
        files: preview.files?.map((f) => ({
          filename: f.name,
          content: Buffer.from(f.data, 'base64'),
        })),
      });
      if (typeof out === 'string') {
        i.status = out;
        i.reason = 'Test recipient simulated a delivery failure.';
      } else {
        i.status = 'Delivered';
        i.bytes = out.raw.length;
        i.subject = preview.subject;
        i.body = preview.body;
        await this.store.bus('copy', i.id, {
          preview,
          file: file?.toString('base64'),
          receipt: out.raw.length,
        });
      }
    } catch (e) {
      i.status = attempted
        ? 'Review'
        : e instanceof MailIssue && /cleared|conditions changed/.test(e.message)
          ? 'Cancelled'
          : 'Failed';
      i.reason =
        e instanceof MailIssue
          ? e.message
          : 'Document unavailable or access changed. Review before retrying.';
      if (!(e instanceof MailIssue)) failure('render', e);
    }
    if (i.accountTest && a) {
      a.health = i.status === 'Delivered' ? 'Test passed' : 'Test failed';
      a.checked = now.toISOString();
    }
    await this.save(s);
    return true;
  }
}
function mailDraft(i: Item): MailDraft {
  const {
    copies,
    kind,
    subject,
    body,
    account,
    to,
    cc,
    bcc,
    party,
    document,
    employee,
    from,
    until,
    repeat,
  } = i;
  return {
    copies,
    kind,
    subject,
    body,
    account,
    to,
    cc,
    bcc,
    party,
    document,
    employee,
    from,
    until,
    repeat,
  };
}
export function failure(stage: string, e: unknown) {
  const code = e instanceof Error && 'code' in e ? String(e.code) : '';
  process.stderr.write(
    JSON.stringify({
      event: 'mail.operation.failed',
      stage,
      code: /^[0-9A-Z_]{3,25}$/.test(code) ? code : 'UNKNOWN',
      type: e instanceof Error ? e.name : 'error',
    }) + '\n',
  );
}
