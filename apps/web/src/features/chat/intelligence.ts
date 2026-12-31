import { cashCustomerReportSchema, allowsSection } from '@erp/contracts';
import { z } from 'zod';
import type { Capabilities } from '@/entities/workspace';
import { normalizeAsk, blocked, windowOf } from '../../shared/dialogue';
import { groupedDigits as exact } from '../../shared/format';
import { money } from './financial-overview';
import { range } from './sales-breakdown';
type Access = Pick<Capabilities, 'permissions' | 'sectionAccess'>;
export const directAllowed = (c: Access) =>
  c.permissions.includes('travel.reporting.read') &&
  allowsSection(c.sectionAccess, '/cash-customer') &&
  (!c.sectionAccess || c.sectionAccess.privateFields.includes('customerBalance'));
export const tenderAllowed = (c: Access) =>
  c.permissions.includes('travel.ticketing.read') &&
  allowsSection(c.sectionAccess, '/ticketing/new-receipt') &&
  (!c.sectionAccess || c.sectionAccess.privateFields.includes('customerBalance'));
export function cashIntent(raw: string, prior = '') {
  const q = normalizeAsk(raw),
    p = windowOf(q);
  if (blocked(q) || p === 'ambiguous' || q.length > 155) return;
  if (
    /^(?:compare collections|compare (?:cash and bank|payments|collections) today (?:with|vs) yesterday)$/.test(
      q,
    )
  )
    return 'Compare collections';
  const period = p ?? 'today';
  const bare = q
    .replace(
      /\b(?:today|todays|yesterdays?|last month|this month|previous month|hari ini|semalam|bulan ini|bulan lepas|ajke|aj|gotokal|ei mashe|goto mashe)\b|আজকের|গতকালের|আজ|গতকাল|এই মাস|গত মাস/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (p && /^(?:and|what about|how about|same for|ar|আর)?$/.test(bare)) {
    const name = /^(Cash sales|Payment split|Unpaid customers) /.exec(prior)?.[1];
    if (name) return name + ' ' + period;
  }
  if (
    /^(?:show |list |who are |show me )?(?:unpaid customers|outstanding customers|customers with (?:a )?balance|overdue customers|customers who owe us)$/.test(
      bare,
    )
  )
    return 'Unpaid customers ' + period;
  if (
    /^(?:(?:please|show me|show|what is|whats|how much|did we|have we|do we|our|the|total|for|was|in|ticket|are|tell me|of|we|made|how many) )*(?:(?:cash|walk[ -]?in|direct)(?: customer)?(?: ticket)? (?:sales?|sells?|sold|selling|revenues?)|jual(?:an)? tunai|cash bikri|ক্যাশ বিক্রি|নগদ বিক্রি)(?: (?:amount|total|please|for|report|did we make|so far|koto|কত))*$/.test(
      bare,
    )
  )
    return 'Cash sales ' + period;
  if (
    /^(?:(?:please|show me|show|whats|how much|did we|was|total|our|the) )*(?:(?:cash|bank|cash and bank) (?:payments?|collections?|received|collected|receipts?)|(?:received|collected|collect|paid|sold) (?:by|in) (?:cash|bank)|payment split|cash vs bank|cash only|physical cash)(?: (?:only|please|so far))*$/.test(
      bare,
    )
  )
    return 'Payment split ' + period;
  return undefined;
}
export async function cashReport(
  title: string,
  day: string,
  unit: string,
  read: (params: Record<string, string>) => Promise<unknown>,
) {
  const p = windowOf(normalizeAsk(title));
  if (!p || p === 'ambiguous') throw Error('Date required');
  const due = title.startsWith('Unpaid'),
    { from, to } = range(day, p);
  const data = cashCustomerReportSchema.parse(
    await read(due ? { to, dueOnly: 'true' } : { from, to }),
  );
  const { amount, received, balance } = data.totals;
  if (
    data.currency !== unit ||
    !money(received).plus(money(balance)).eq(amount) ||
    data.items.some(
      (r) =>
        r.date > to ||
        (!due && r.date < from) ||
        (due && r.dueDate > to) ||
        !money(r.received).plus(r.balance).eq(r.amount),
    )
  )
    throw Error('Check direct sales');
  const show = (x: string) => unit + ' ' + exact(x);
  const lines = due
    ? [
        'Direct customers due by ' + to,
        'Outstanding · ' + show(balance),
        ...(data.items.length
          ? data.items
              .slice(0, 6)
              .map(
                (r) =>
                  r.customer.replace(/[\p{C}]+/gu, ' ') +
                  ' · ' +
                  show(r.balance) +
                  ' · ' +
                  r.number,
              )
          : ['No outstanding direct receipts due.']),
        ...(data.nextCursor || data.items.length > 6
          ? ['First six receipts shown. Totals cover all matches.']
          : []),
      ]
    : [
        'Cash customer sales · ' + from + (to === from ? '' : ' – ' + to),
        'Posted sales · ' + show(amount),
        'Settled by ' + to + ' · ' + show(received),
        'Outstanding · ' + show(balance),
        'Direct customers only. Includes cash, bank and split payments.',
      ];
  return {
    answer: lines.join('\n'),
    sources: [{ label: 'Cash Customer · check receipt dates', report: '/cash-customer' }],
  };
}
const value = z.string().regex(/^\d+(?:\.\d{1,4})?$/);
const doc = z.object({
  id: z.uuid(),
  kind: z.literal('receipt'),
  status: z.string(),
  currency: z.string(),
  accountingDate: z.iso.date(),
  amount: value.nullable(),
});
const list = z.object({ items: z.array(doc), nextCursor: z.uuid().nullable() });
const detail = z.object({
  document: doc,
  draft: z.object({
    kind: z.literal('receipt'),
    payments: z
      .array(z.object({ method: z.enum(['cash', 'bank']), amount: value, currency: z.string() }))
      .min(1),
  }),
});
export async function paymentSplit(
  title: string,
  day: string,
  unit: string,
  read: (path: string, query: Record<string, string>) => Promise<unknown>,
) {
  const p = windowOf(normalizeAsk(title));
  if (!p || p === 'ambiguous') throw Error('Date required');
  const dates = range(day, p),
    documents = new Map<string, string>(),
    seen = new Set<string>();
  const sources = [{ label: 'Receive Vouchers', report: '/ticketing/receipt-vouchers' }];
  let cursor: string | undefined;
  for (let i = 0; i < 8; i++) {
    const page = list.parse(
      await read('documents', { ...dates, kind: 'receipt', ...(cursor ? { cursor } : {}) }),
    );
    for (const item of page.items) {
      if (
        seen.has(item.id) ||
        item.accountingDate < dates.from ||
        item.accountingDate > dates.to ||
        item.currency !== unit
      )
        throw Error('Mismatched voucher');
      seen.add(item.id);
      if (item.status === 'posted' && item.amount !== null) documents.set(item.id, item.amount);
      else if (item.status === 'posted') throw Error('Missing amount');
    }
    if (documents.size > 30 || (i === 7 && page.nextCursor))
      return {
        answer:
          'There are too many vouchers for a quick split. Choose one day or check the voucher register.',
        sources,
      };
    if (!page.nextCursor) break;
    if (cursor === page.nextCursor) throw Error('Stalled page');
    cursor = page.nextCursor;
  }
  const totals = { cash: money('0'), bank: money('0') },
    queue = [...documents];
  async function next() {
    for (let item = queue.pop(); item; item = queue.pop()) {
      const [id, amount] = item;
      const { document: d, draft } = detail.parse(await read('documents/' + id, {}));
      if (
        d.id !== id ||
        d.currency !== unit ||
        d.status !== 'posted' ||
        d.accountingDate < dates.from ||
        d.accountingDate > dates.to ||
        d.amount !== amount ||
        !draft.payments.reduce((sum, v) => sum.plus(money(v.amount)), money('0')).eq(amount)
      )
        throw Error('Changed receipt');
      for (const part of draft.payments) {
        if (part.currency !== unit) throw Error('Currency mismatch');
        totals[part.method] = totals[part.method].plus(money(part.amount));
      }
    }
  }
  await Promise.all([next(), next()]);
  return {
    amounts: totals,
    answer: [
      'Voucher collections · ' + dates.from + (dates.to === dates.from ? '' : ' – ' + dates.to),
      'Cash received · ' + unit + ' ' + exact(totals.cash.toFixed(4)),
      'Bank received · ' + unit + ' ' + exact(totals.bank.toFixed(4)),
      'Posted vouchers · ' + String(documents.size),
      'By accounting date across customer and agent payments, including payments for older sales.',
    ].join('\n'),
    sources,
  };
}
