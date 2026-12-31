import { visibleAmount as money } from '@/shared/format';
import { playFeedback } from '@/shared/sound-feedback';
import {
  type groupsFor,
  paymentState,
  type reconcile,
  type DistributionRow,
  type View,
  type Totals,
} from './distribution-model';

export type Audit = ReturnType<typeof reconcile>;
export type Groups = ReturnType<typeof groupsFor>;
export const attributed = (t: Totals, key: 'due' | 'received') =>
  t.shared.length && !(key === 'due' && t.shared.every((r) => /^0(\.0+)?$/.exec(r.sale.due)))
    ? null
    : t[key];
export function message(
  name: string,
  scope: string,
  currency: string,
  report: Audit,
  groups: Groups,
  title = 'Ticket Distribution',
) {
  const s = report.stats;
  return [
    title + ' · ' + name,
    scope,
    currency + ' · Before refunds',
    'Tickets ' +
      String(s.count) +
      '  |  Cost ' +
      money(s.cost) +
      '  |  Sales ' +
      money(s.sell) +
      '  |  Margin ' +
      money(s.margin),
    'Net received ' +
      money(attributed(s, 'received')) +
      '  |  Due ' +
      money(attributed(s, 'due')) +
      '  |  Cash exposure ' +
      money(report.exposure),
    s.shared.length === 1
      ? 'One shared receipt requires allocation.'
      : s.shared.length
        ? String(s.shared.length) + ' shared receipts require allocation.'
        : '',
    'Supplier recovery ' +
      money(report.recovery) +
      '  |  Reconciliation ' +
      (report.reviewCount ? 'Review required' : 'Matched'),
    '',
    ...groups
      .slice(0, 12)
      .map(
        (g) =>
          g.name + ' · ' + String(g.stats.count) + ' tickets · Purchases ' + money(g.stats.cost),
      ),
    groups.length > 12 ? 'Showing the 12 largest groups.' : '',
  ]
    .join('\n')
    .trim();
}
export function sheet(
  name: string,
  scope: string,
  currency: string,
  view: View,
  rows: DistributionRow[],
  report: Audit,
  groups: Groups,
  sourcing = false,
) {
  const escape = (s: string) =>
    s
      .replace(/[^\u0020-\uD7FF\uE000-\uFFFD]/gu, ' ')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  // References, names and ticket numbers are always literal text, never worksheet formulas.
  const row = (fields: (string | null)[], numericFrom = Infinity) =>
    '<Row>' +
    fields
      .map(
        (v, i) =>
          '<Cell><Data ss:Type="' +
          (i >= numericFrom && v !== null && /^-?\d+(\.\d+)?$/.test(v) ? 'Number' : 'String') +
          '">' +
          escape(v ?? 'Unallocated') +
          '</Data></Cell>',
      )
      .join('') +
    '</Row>';
  const tab = (label: string, lines: string[]) =>
    '<Worksheet ss:Name="' +
    label +
    '"><Table>' +
    row([name, currency, scope]) +
    lines.join('') +
    '</Table></Worksheet>';
  const summary = (label: string, t: Totals) =>
    row(
      [
        label,
        String(t.count),
        t.cost,
        t.sell,
        t.margin,
        attributed(t, 'received'),
        attributed(t, 'due'),
      ],
      1,
    );
  return (
    '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    tab(sourcing ? 'Sourcing' : 'Distribution', [
      row([
        view === 'All tickets' ? (sourcing ? 'Supplier' : 'Buyer') : view,
        'Tickets',
        'Cost',
        'Gross sales',
        'Gross margin',
        'Net received',
        'Due',
      ]),
      ...groups.map((g) => summary(g.name, g.stats)),
      summary('Total', report.stats),
      row(['Supplier funding', report.funded], 1),
      row(['Supplier recovery', report.recovery], 1),
      row(['Cash exposure (per receipt)', report.exposure], 1),
      row(['Shared receipts are shown once on the next sheets.']),
    ]) +
    tab('Ticket details', [
      row([
        'Date',
        'Receipt',
        'Type',
        'Billed to',
        'Branch',
        'Staff',
        'Source',
        'Supplier',
        'PNR',
        'Airline',
        'Ticket',
        'Passenger',
        'Service',
        'Receipt status',
        'Cost',
        'Gross sales',
      ]),
      ...rows.map(({ bill: b, sale: s, line: l }) =>
        row(
          [
            s.issue,
            b.ref,
            s.kind,
            s.buyer,
            s.branch,
            s.staff,
            b.source,
            b.supplierName ?? name,
            l.pnr ?? '',
            l.airline,
            l.ticket,
            l.passenger,
            [l.fare ? 'Ticket' : '', l.services].filter(Boolean).join(' + '),
            paymentState(s),
            l.cost,
            l.sell,
          ],
          14,
        ),
      ),
    ]) +
    tab('Receipt settlements', [
      row(['Receipt totals only. Do not add across suppliers.']),
      row([
        'Receipt',
        'Customer',
        'Status',
        'Sales',
        'Received',
        'Refund credit',
        'Paid back',
        'Due',
      ]),
      ...Array.from(new Map(rows.map((r) => [r.sale.doc, r])).values(), ({ bill: b, sale: s }) =>
        row([b.ref, s.buyer, paymentState(s), s.gross, s.received, s.credit, s.payout, s.due], 3),
      ),
    ]) +
    (sourcing
      ? tab('Receivable checks', [
          row(['Receipt', 'Evidence', 'Due', 'Prior buyer credit', 'Ledger (net)']),
          ...report.receiptChecks.map((x) =>
            row(
              [
                x.row.bill.ref,
                x.matched ? 'Matched' : 'Review',
                x.row.sale.due,
                x.row.sale.retained ?? '0',
                x.row.sale.ledgerDue ?? 'Missing',
              ],
              2,
            ),
          ),
        ]) +
        tab('Card purchases', [
          row(['Excluded from supplier totals']),
          row(['Receipt', 'Ticket', 'Card', 'Service', 'Cost', 'Sales']),
          ...report.receiptChecks.flatMap((x) =>
            x.cards.map((c) =>
              row([x.row.bill.ref, c.ticket, c.name, c.service, c.cost, c.sell], 4),
            ),
          ),
        ])
      : '') +
    tab('Payable checks', [
      row(['Full purchases for matching payables']),
      row(['Receipt', 'Source', 'Evidence', 'Purchase', 'Unallocated', 'Open', 'GL']),
      ...report.checks.map((x) =>
        row(
          [
            x.bill.ref,
            x.bill.source,
            x.matched ? 'Matched' : 'Review',
            x.bill.cost,
            x.gap,
            x.bill.remaining,
            x.gl,
          ],
          3,
        ),
      ),
    ]) +
    '</Workbook>'
  );
}
export function download(xml: string, date: string, sourcing = false) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' }),
  );
  link.download = (sourcing ? 'Ticket-Sourcing-' : 'Ticket-Distribution-') + date + '.xml';
  link.click();
  playFeedback('exported');
  window.setTimeout(() => {
    URL.revokeObjectURL(link.href);
  }, 30000);
}
