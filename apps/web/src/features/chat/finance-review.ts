import { checks } from './movement-alerts';
import { money } from './financial-overview';
import { registerRows, range } from './sales-breakdown';
import { groupedDigits as exact } from '../../shared/format';
import { normalizeAsk, type Period } from '../../shared/dialogue';
export function reviewIntent(raw: string) {
  const q = normalizeAsk(raw);
  if (
    /^(?:cash coverage|cash shortage|can we pay (?:our )?(?:suppliers|bills)|do we have enough cash(?: to pay (?:our )?(?:suppliers|bills))?|tunai cukup|নগদ যথেষ্ট)$/.test(
      q,
    )
  )
    return 'Cash coverage';
  if (/^(?:show )?(?:overdue (?:bills|invoices|payments)|past due)$/.test(q)) return 'Overdue';
  const match =
    /^(?:(?:show|any|are there any) )?(?:low margins?|duplicate tickets?|unusual (?:transactions|sales|receipts)|receipt review|sales exceptions)(?: (today|yesterday|this month|last month))?$/.exec(
      q,
    );
  return match ? 'Receipt review ' + (match[1] ?? 'this month') : undefined;
}
export async function reviewReceipts(
  period: Period,
  day: string,
  unit: string,
  cost: boolean,
  read: Parameters<typeof registerRows>[2],
) {
  const dates = range(day, period),
    rows = await registerRows(dates, unit, read);
  const gross = rows.reduce((v, r) => v.plus(money(r.selling)), money('0'));
  const check = checks(rows, cost);
  const flagged = rows
    .map((row) => {
      const sold = money(row.selling),
        reasons = check(row);
      if (
        rows.length >= 5 &&
        sold.isPositive() &&
        sold.times(String(rows.length - 1)).gte(gross.minus(sold).times('2'))
      )
        reasons.push('large sale');
      return reasons.length
        ? (row.documentNumber ?? 'Unnumbered receipt') +
            ' · ' +
            unit +
            ' ' +
            exact(row.selling) +
            ' · ' +
            reasons.join(', ')
        : undefined;
    })
    .filter(Boolean);
  return {
    answer: [
      'Receipt review · ' + dates.from + ' – ' + dates.to,
      String(flagged.length) + ' flagged out of ' + String(rows.length) + ' posted receipts.',
      ...flagged.slice(0, 5),
      rows.length < 5
        ? 'At least five receipts are needed for size comparisons.'
        : 'Large sale means at least twice the average of the other receipts.',
      ...(cost ? ['Below cost checks use available purchase costs.'] : []),
      'Repeated 13-digit ticket numbers are checked across separate receipts in this period.',
      ...(cost
        ? ['Low margin means under 5% of positive sales. This is a review threshold only.']
        : []),
      'Flags are for review only.',
    ].join('\n'),
    sources: [
      {
        label: 'Check receipts',
        report: '/ticketing?' + new URLSearchParams({ ...dates, status: 'posted' }).toString(),
      },
    ],
  };
}
