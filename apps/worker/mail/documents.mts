import {
  mailLabels,
  transactionLabel,
  type MailDraft,
  type MailDoc,
  type ReceiptQuote,
  type CompanyPrinting,
  type TicketStatement,
  type TicketDashboard,
  type PayrollSlip,
} from '@erp/contracts';
import { parseFinancialDecimal as dec, formatFixedDecimal } from '@erp/financial-math';
import type { Store, Owner } from './store.mts';
import { flights } from './flown.mts';
import { chromium } from 'playwright';
export const money = (s: string) => formatFixedDecimal(dec(s), 2).replace(/\B(?=(\d{3})+\.)/g, ',');
export const day = (zone: string, now = new Date()) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
export class MailIssue extends Error {}
function requireText(v: string | null | undefined) {
  check(typeof v === 'string', 'Report field missing. Refresh and try again.');
  return v;
}
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new MailIssue(reason);
}
export function datesFor(m: MailDraft, today: string) {
  const kind = m.kind;
  const recurring = m.repeat !== 'once';
  let d2 = recurring ? today : (m.until ?? today);
  let d1 = recurring ? today : (m.from ?? d2.slice(0, 4) + '-01-01');
  if (recurring && m.repeat !== 'daily') {
    const d = new Date(today + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    d2 = d.toISOString().slice(0, 10);
    if (m.repeat === 'weekly') d.setUTCDate(d.getUTCDate() - 6);
    else d.setUTCDate(1);
    d1 = d.toISOString().slice(0, 10);
  }
  if (kind === 'flown') d1 = d2;
  if (kind === 'reminder') {
    d2 = today;
    d1 = today.slice(0, 4) + '-01-01';
  }
  check(d1 <= d2, 'The start date must be on or before the end date.');
  return { from: d1, until: d2 };
}
export async function documentFor(
  store: Store,
  owner: Owner,
  m: MailDraft,
  today: string,
  staff: Record<string, string>,
) {
  const kind = m.kind;
  if (kind === 'note') return undefined;
  const { from: d1, until: d2 } = datesFor(m, today);
  const party = ['statement', 'reminder'].includes(kind);
  check(!party || m.party, 'Select one agent, customer or supplier.');
  const rec = await store.read<{
    company: string;
    currency: string;
    brand?: CompanyPrinting;
    data: unknown;
  }>(owner, kind === 'flown' ? 'sales' : kind, d2, party ? m.party : m.document, d1);
  const b = rec.brand,
    usage =
      kind === 'receipt'
        ? b?.receipt
        : kind === 'voucher' || kind === 'refund'
          ? b?.voucher
          : undefined;
  const doc: MailDoc = {
    title: mailLabels[kind],
    company: rec.company,
    currency: rec.currency,
    caption: d1 + ' – ' + d2,
    columns: [],
    rows: [],
    totals: [],
    logo: (usage?.logo ?? b?.reportLogo) ? b?.logo : undefined,
    stamp: usage?.stamp ? b?.stamp : undefined,
    signature: usage?.signature ? b?.signature : undefined,
    signatory: usage?.signature ? b?.signatory : undefined,
    footer: b?.footer,
    contact: b?.contact,
    accent: b?.accent,
    paper: ['receipt', 'voucher', 'refund'].includes(kind) ? 'slip' : 'report',
  };
  if (kind === 'flown') {
    check(m.party && d2 <= today, 'Choose one customer and a valid date.');
    const statement = await flights(store, owner, { action: 'flight', asOf: d2 });
    const items = statement.rows.filter((r) => r.party === m.party && dec(r.balance).gt(0));
    check(items.length, 'No outstanding tickets for this customer.');
    doc.caption = (items[0]?.name ?? '') + ' · As of ' + d2;
    doc.columns = ['Receipt', 'Travel date', 'Flight status', 'Due date', 'Balance'];
    doc.rows = items.map((r) => [
      r.number,
      r.travel,
      {
        floating: 'Scheduled',
        review: 'Unverified',
        flown: 'Flown',
        'no-show': 'No-show',
        cancelled: 'Cancelled',
        refunded: 'Refunded',
        credit: 'Credit',
      }[r.status],
      r.due,
      money(r.balance),
    ]);
    doc.totals = [
      [
        'Outstanding',
        money(items.reduce((sum, r) => sum.plus(dec(r.balance)), dec('0')).toFixed(4)),
      ],
    ];
    return doc;
  }
  if (party) {
    const s = rec.data as TicketStatement & { supplier: boolean };
    check(
      s.party &&
        m.party === s.party.id &&
        s.opening !== undefined &&
        s.activityCredit !== undefined &&
        s.activityDebit !== undefined,
      'No authorised statement for this contact.',
    );
    const net = dec(s.activityDebit).minus(s.activityCredit);
    const close = s.supplier ? dec(s.opening).minus(net) : dec(s.opening).plus(net);
    doc.caption = s.party.name + ' · ' + doc.caption;
    if (kind === 'reminder') {
      check(
        !s.supplier && dec(s.party.balance).gt(0),
        'Balance cleared or no customer debt. Reminder stopped.',
      );
      doc.columns = ['Customer', 'As of', 'Overdue', 'Outstanding'];
      doc.rows = [[s.party.name, d2, money(s.party.overdue), money(s.party.balance)]];
      doc.totals = [['Outstanding', money(s.party.balance)]];
    } else {
      doc.columns = ['Date', 'Reference', 'Type', 'Debit', 'Credit', 'Balance'];
      doc.rows = s.entries.map((r) => [
        r.date,
        r.documentNumber,
        transactionLabel(r.kind),
        money(r.debit),
        money(r.credit),
        money(requireText(r.runningBalance)),
      ]);
      doc.totals = [
        ['Opening', money(s.opening)],
        ['Debits', money(s.activityDebit)],
        ['Credits', money(s.activityCredit)],
        ['Closing', money(close.toFixed(4))],
      ];
    }
  } else if (['cash', 'sales', 'receivables', 'payables'].includes(kind)) {
    const d = rec.data as TicketDashboard & { items: TicketStatement['items'] };
    if (kind === 'sales') {
      doc.columns = ['Activity', 'Count', 'Amount'];
      doc.rows = [
        ['Ticket sales', String(d.sales.count), money(d.sales.amount)],
        ['Collections', String(d.collections.count), money(d.collections.amount)],
      ];
      doc.totals = [
        ['Receivables', money(d.customerReceivables)],
        ['Payables', money(d.outstandingPayables)],
      ];
    } else if (kind === 'cash') {
      check(d.cashBankBalance !== null, 'Cash and bank reporting is unavailable.');
      doc.columns = ['Code', 'Account', 'Opening', 'Debit', 'Credit', 'Balance'];
      doc.rows = d.cashAccounts.map((a) => [
        a.code,
        a.name,
        money(a.opening),
        money(a.debit),
        money(a.credit),
        money(a.balance),
      ]);
      doc.totals = [['Cash and bank', money(d.cashBankBalance)]];
    } else {
      doc.columns = ['Code', 'Account', 'Overdue', 'Balance'];
      doc.rows = d.items.map((p) => [p.code, p.name, money(p.overdue), money(p.balance)]);
      doc.totals = [
        ['Total', money(kind === 'receivables' ? d.customerReceivables : d.outstandingPayables)],
      ];
    }
  } else if (kind === 'payslip') {
    const d = rec.data as { period: string; slips: PayrollSlip[] };
    const s = d.slips.find((l) => l.id === m.employee);
    check(s, 'Select one employee on a posted payroll run.');
    doc.caption = s.name + ' · ' + d.period.slice(0, 7);
    doc.columns = ['Description', 'Amount'];
    const payrollFields: [string, string][] = [
      ['Basic', s.basic],
      ['Allowance', s.allowance],
      ['Overtime', s.overtime],
      ['Bonus', s.bonus],
      ['Commission', s.commission],
      ['Gross', s.gross],
      ['Employee contributions', s.employeeContributions],
      ['Advances', s.advances],
    ];
    doc.rows = payrollFields.map(([k, v]) => [k, money(v)]);
    doc.totals = [['Net pay', money(s.net)]];
  } else if (['receipt', 'voucher', 'refund'].includes(kind)) {
    const d = rec.data as {
      number: string;
      date: string;
      customer: string;
      amount: string;
      paid?: string;
      displayQuote?: ReceiptQuote;
      prices?: string[];
      payout?: string;
      remaining?: string;
    };
    if (kind === 'voucher' && 'kind' in d && typeof d.kind === 'string')
      doc.title = transactionLabel(d.kind);
    doc.caption = d.number + ' · ' + d.date;
    if (kind === 'refund') {
      doc.columns = ['Receipt', 'Customer credit', 'Paid'];
      doc.rows = [[d.number, money(d.amount), money(d.paid ?? d.payout ?? '0')]];
    } else {
      doc.columns = ['Reference', 'Customer / supplier', 'Amount'];
      doc.rows = [[d.number, d.customer, money(d.amount)]];
      doc.totals = [['Total', money(d.amount)]];
      const quote = d.displayQuote;
      if (quote?.print && d.prices?.length) {
        const rate = dec(quote.rate, 'EXCHANGE_RATE');
        const value = d.prices.reduce(
          (sum, price) => sum.plus(formatFixedDecimal(dec(price).times(rate), 2)),
          dec('0'),
        );
        doc.caption +=
          ' · Ticket sales · ' +
          quote.code +
          ' ' +
          value.toFixed(2) +
          ' · 1 ' +
          doc.currency +
          ' = ' +
          quote.rate +
          ' ' +
          quote.code +
          ' · ' +
          quote.rateDate;
      }
      if (d.remaining) doc.totals.push(['Balance', money(d.remaining)]);
    }
  } else if (kind === 'staff') {
    doc.columns = ['Staff', 'Receipts', 'Tickets', 'Sales'];
    doc.rows = (
      rec.data as { rows: { staff: string; receipts: string; tickets: string; amount: string }[] }
    ).rows.map((s) => [
      staff[s.staff] ?? 'Staff ' + s.staff.slice(0, 8),
      s.receipts,
      s.tickets,
      money(s.amount),
    ]);
  } else {
    const gl = (
      rec.data as {
        rows: {
          code: string;
          name: string;
          classification: string;
          debit: string;
          credit: string;
        }[];
      }
    ).rows;
    const totals = {
      debit: dec('0'),
      credit: dec('0'),
      earnings: dec('0'),
      asset: dec('0'),
      liability: dec('0'),
      equity: dec('0'),
    };
    for (const a of gl) {
      const delta = dec(a.debit).minus(a.credit);
      totals.debit = totals.debit.plus(a.debit);
      totals.credit = totals.credit.plus(a.credit);
      if (a.classification === 'income' || a.classification === 'expense')
        totals.earnings = totals.earnings.minus(delta);
      else if (a.classification === 'asset') totals.asset = totals.asset.plus(delta);
      else if (a.classification === 'liability' || a.classification === 'equity')
        totals[a.classification] = totals[a.classification].minus(delta);
      if (kind !== 'balance' || !['income', 'expense'].includes(a.classification))
        doc.rows.push([a.code, a.name, a.classification, money(a.debit), money(a.credit)]);
    }
    if (kind !== 'profit') {
      check(totals.debit.eq(totals.credit), 'Ledger is out of balance. Review the report.');
      doc.caption = 'As of ' + d2;
    }
    doc.columns = ['Code', 'Account', 'Class', 'Debit', 'Credit'];
    const fx = (v: typeof totals.debit) => money(v.toFixed(4));
    doc.totals =
      kind === 'profit'
        ? [['Net profit', fx(totals.earnings)]]
        : kind === 'trial'
          ? [
              ['Debits', fx(totals.debit)],
              ['Credits', fx(totals.credit)],
            ]
          : [
              ['Assets', fx(totals.asset)],
              ['Liabilities', fx(totals.liability)],
              ['Equity before earnings', fx(totals.equity)],
              ['Earnings', fx(totals.earnings)],
            ];
  }
  return doc;
}
export const escapeHtml = (x: string) =>
  x
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export async function pdf(doc: MailDoc, bd: boolean) {
  const e = escapeHtml;
  const slip = doc.paper === 'slip' || doc.title === mailLabels.receipt;
  const accent =
    doc.accent && /^#[0-9a-fA-F]{6}$/.test(doc.accent) ? doc.accent : bd ? '#007465' : '#235da6';
  const img = (v?: string) =>
    v && /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(v) ? '<img src="' + v + '">' : '';
  const tr = (row: string[], key = 'td') =>
    '<tr>' +
    row
      .map(
        (x, i) =>
          '<' +
          key +
          (/^(Amount|Debit|Credit|Balance|Opening|Overdue|Outstanding|Paid|Customer credit|Sales|Count|Receipts|Tickets)$/.test(
            doc.columns[i] ?? '',
          )
            ? ' class="num"'
            : '') +
          '>' +
          e(x) +
          '</' +
          key +
          '>',
      )
      .join('') +
    '</tr>';
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.route('**/*', (r) => r.abort());
    await page.setContent(
      '<!doctype html><meta charset="utf-8"><style>body{font:12px Arial;color:#172c43;--a:' +
        accent +
        '}header{display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid var(--a);padding-bottom:12px}h2{color:var(--a)}table{border-collapse:collapse;width:100%;margin-top:18px;font-variant-numeric:tabular-nums}tr{break-inside:avoid}td,th{border-bottom:1px solid #dadfe6;padding:9px 6px;text-align:left;overflow-wrap:anywhere}th{background:#edf4f8}.num,td:last-child,th:last-child{text-align:right;white-space:nowrap}.total td:first-child{text-align:left}.total{margin-left:auto;width:48%;font-weight:bold}.total tr:last-child{color:var(--a);background:#eff6f9}img{max-width:140px;max-height:56px}footer{text-align:right;margin-top:24px;break-inside:avoid}body{margin:0;overflow-wrap:anywhere}thead{display:table-header-group}.total{break-inside:avoid}</style>' +
        (slip
          ? '<style>body{font-size:11px}header,footer{padding:0;margin:0}h2,h1,p,table{margin:6px 0}h1{font-size:17px}td,th{padding:5px 6px}img{max-height:44px}</style>'
          : '') +
        '<header>' +
        img(doc.logo) +
        '<h2>' +
        e(doc.company) +
        '</h2><b>' +
        e(doc.currency) +
        '</b></header>' +
        e(doc.contact ?? '') +
        '<h1>' +
        e(doc.title) +
        '</h1>' +
        e(doc.caption) +
        '<table><thead>' +
        tr(doc.columns, 'th') +
        '</thead><tbody>' +
        doc.rows.map((r) => tr(r)).join('') +
        '</tbody></table><table class="total">' +
        doc.totals.map((r) => tr(r)).join('') +
        '</table><footer>' +
        img(doc.stamp) +
        img(doc.signature) +
        '<p>' +
        e(doc.signatory ?? '') +
        '</p>' +
        e(doc.footer ?? '') +
        '</footer>',
    );
    return await page.pdf({
      format: slip ? 'A5' : 'A4',
      landscape: slip || doc.columns.length > 6,
      margin: slip
        ? { top: '8mm', bottom: '12mm', left: '9mm', right: '9mm' }
        : { top: '14mm', left: '12mm', right: '12mm', bottom: '15mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="font-size:9px;width:94%;text-align:right"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      printBackground: true,
    });
  } finally {
    await browser.close();
  }
}
