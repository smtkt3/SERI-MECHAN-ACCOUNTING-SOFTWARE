import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { taka } from './edition';
import type { Values, Draft } from './preview-store';

export function enteredAmount(value?: string) {
  return decimal(value === '' ? '0' : (value ?? '0'));
}
export function sum(rows: Values[], key: string) {
  return rows.reduce((total, row) => total.plus(enteredAmount(row[key])), decimal('0')).toFixed();
}
export function previewAmounts(view: string, f: Values, rows: Values[]): Values {
  const amount = (k: string) => enteredAmount(f[k]);
  const total = (k: string) => decimal(sum(rows, k));
  if (view === 'receipt') {
    const sales = total('Sell price'),
      cost = total('Cost price');
    const net = sales.plus(amount('Luggage fare')).plus(amount('Reissue'));
    return {
      Costing: cost.toFixed(),
      Selling: sales.toFixed(),
      'Net total': net.toFixed(),
      Balance: net.minus(amount('Advance')).toFixed(),
    };
  }
  if (view === 'receipt-voucher') {
    const due = amount('Net total').minus(amount('Paid')),
      split = total('Amount');
    return {
      Due: due.toFixed(),
      'Split total': split.toFixed(),
      Remaining: (f.Direction === 'Payment' ? due.plus(split) : due.minus(split)).toFixed(),
    };
  }
  if (view === 'refund') {
    const due = amount('Sell price').minus(amount('Paid'));
    const refund = amount('Refund value')
      .minus(f['Penalty paid by'] === 'Customer' ? amount('Airline penalty') : decimal('0'))
      .minus(amount('Agency fee'));
    const offset = refund.lte(due) ? refund : due;
    if (due.isNegative() || refund.isNegative() || amount('Refund value').gt(amount('Sell price')))
      throw new Error('Check refund inputs');
    return {
      'Customer credit': refund.toFixed(),
      'Against due': offset.toFixed(),
      Payout: refund.minus(offset).toFixed(),
      'Remaining due': due.minus(offset).toFixed(),
    };
  }
  if (view === 'journals')
    return {
      Debit: total('Debit').toFixed(),
      Credit: total('Credit').toFixed(),
      Difference: total('Debit').minus(total('Credit')).toFixed(),
    };
  if (view === 'supplier-payments')
    return {
      Payment: amount('Amount').toFixed(),
      Allocated: total('Allocated').toFixed(),
      Unallocated: amount('Amount').minus(total('Allocated')).toFixed(),
    };
  if (view === 'tax-invoices') {
    const base = total('Value excl. VAT'),
      sd = total('SD'),
      vat = total('VAT');
    return {
      'Value excl. VAT': base.toFixed(),
      SD: sd.toFixed(),
      VAT: vat.toFixed(),
      'Invoice total': base.plus(sd).plus(vat).toFixed(),
    };
  }
  if (view === 'airline-review' || view === 'bank-review')
    return {
      Statement: amount('Statement amount').toFixed(),
      Books: amount('Book amount').toFixed(),
      Variance: amount('Statement amount').minus(amount('Book amount')).toFixed(),
    };
  if (['hotel-invoices', 'incentive-invoices', 'quotations'].includes(view))
    return { Cost: total('Cost').toFixed(), Selling: total('Sell price').toFixed() };
  return {};
}
export function formatted(view: string, f: Values, rows: Values[]) {
  try {
    return Object.fromEntries(
      Object.entries(previewAmounts(view, f, rows)).map(([key, value]) => [key, taka(value)]),
    );
  } catch {
    return null;
  }
}
export function evidence(drafts: Draft[], period: string) {
  const inPeriod = (view: string, key: string) =>
    drafts
      .filter((d) => d.view === view && period && d.fields[key]?.slice(0, 7) === period)
      .map((d) => d.fields);
  const withheld = inPeriod('withholding', 'Deduction date');
  const deductions = (kind: string, direction: string) =>
    sum(
      withheld.filter((row) => row.Type?.startsWith(kind) && row.Direction === direction),
      'Withheld',
    );
  const changes = inPeriod('vat-notes', 'Note date');
  const adjustment = (document: string) =>
    sum(
      changes.filter((row) => row.Document === document),
      'Change in VAT',
    );
  return [
    ['Sales VAT', sum(inPeriod('vat-sales', 'Issue date'), 'VAT')],
    ['Eligible input VAT', sum(inPeriod('vat-purchases', 'Purchase date'), 'Eligible input VAT')],
    ['Credit notes · VAT', adjustment('Credit note')],
    ['Debit notes · VAT', adjustment('Debit note')],
    ['VDS · by us', deductions('VDS', 'Deducted by us')],
    ['VDS · from us', deductions('VDS', 'Deducted from us')],
    ['TDS · by us', deductions('TDS', 'Deducted by us')],
    ['TDS · from us', deductions('TDS', 'Deducted from us')],
  ] as const;
}
export function checkAmounts(view: string, f: Values, lines: Values[]) {
  try {
    const values = previewAmounts(view, f, lines);
    if (view === 'journals') {
      if (lines.some((l) => enteredAmount(l.Debit).isZero() === enteredAmount(l.Credit).isZero()))
        return 'Enter either a debit or a credit on every line.';
      if (values.Difference !== '0') return 'Debits and credits must match.';
    }
    if (
      view === 'receipt-voucher' &&
      (decimal(values.Due ?? '0').lt(0) ||
        decimal(values.Remaining ?? '0').lt(0) ||
        (f.Direction === 'Payment' &&
          decimal(values['Split total'] ?? '0').gt(enteredAmount(f.Paid))))
    )
      return 'Check the split against the balance and previous payments.';
    if (
      view === 'supplier-payments' &&
      (values.Unallocated !== '0' ||
        lines.some((l) => enteredAmount(l.Allocated).gt(enteredAmount(l.Outstanding))))
    )
      return 'Match the payment exactly without exceeding any invoice balance.';
    if (view === 'receipt' && decimal(values.Balance ?? '0').lt(0))
      return 'Advance exceeds the receipt total.';
    if (
      view === 'refund' &&
      f['Refund type'] === 'Partial' &&
      enteredAmount(f['Refund value']).gte(enteredAmount(f['Sell price']))
    )
      return 'A partial refund must be less than the selling price.';
    if (view === 'vat-purchases' && enteredAmount(f['Eligible input VAT']).gt(enteredAmount(f.VAT)))
      return 'Eligible VAT exceeds the entered VAT.';
    for (const [start, end] of [
      ['From', 'To'],
      ['Effective from', 'Effective until'],
      ['Check-in', 'Check-out'],
    ] as const) {
      if (f[start] && f[end] && f[start] > f[end])
        return end + ' must be on or after ' + start + '.';
    }
    if (
      view === 'receipt' &&
      new Set(lines.map((l) => l['Ticket no.']?.trim())).size !== lines.length
    )
      return 'Ticket numbers must be unique.';
    return '';
  } catch {
    return 'Review the entered amounts and deductions.';
  }
}
