import type { ReceiptEditInfo, TicketSaleView } from '@erp/contracts';
import {
  parseFinancialDecimal,
  addFinancialDecimals,
  formatFixedDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { accountingDay, displayAmount } from '@/shared/format';

const digits: Record<string, string> = {
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
  '10': 'ten',
  '11': 'eleven',
  '12': 'twelve',
  '13': 'thirteen',
  '14': 'fourteen',
  '15': 'fifteen',
  '16': 'sixteen',
  '17': 'seventeen',
  '18': 'eighteen',
  '19': 'nineteen',
  '20': 'twenty',
  '30': 'thirty',
  '40': 'forty',
  '50': 'fifty',
  '60': 'sixty',
  '70': 'seventy',
  '80': 'eighty',
  '90': 'ninety',
};
const scales = [
  '',
  'thousand',
  'million',
  'billion',
  'trillion',
  'quadrillion',
  'quintillion',
  'sextillion',
];

function hundreds(group: string) {
  const padded = group.padStart(3, '0');
  const first = digits[padded.charAt(0)];
  const rest =
    digits[padded.slice(1)] ??
    [digits[padded.charAt(1) + '0'], digits[padded.charAt(2)]].filter(Boolean).join('-');
  return [first && first + ' hundred', rest].filter(Boolean).join(' ');
}

// Read the exact same two-place string used by the numeric total, including rounding carry.
export function receiptWords(total: string, currency: string) {
  const [whole, fraction] = displayAmount(total).split('.');
  if (!whole || !fraction || !/^\d+$/.test(whole) || !/^\d{2}$/.test(fraction)) return '';
  const groups = whole.match(/\d{1,3}(?=(?:\d{3})*$)/g) ?? [];
  if (groups.length > scales.length) return '';
  const words =
    groups
      .map((group, i) => {
        const value = hundreds(group);
        return value && [value, scales[groups.length - i - 1]].filter(Boolean).join(' ');
      })
      .filter(Boolean)
      .join(' ') || 'zero';
  const units: [string, string] =
    currency === 'BDT'
      ? ['Bangladeshi taka', 'poisha']
      : currency === 'MYR'
        ? ['Malaysian ringgit', 'sen']
        : [currency, 'hundredths'];
  const minor = hundreds(fraction);
  return (
    words.charAt(0).toUpperCase() +
    words.slice(1) +
    ' ' +
    units[0] +
    (minor ? ' and ' + minor + ' ' + units[1] : '') +
    ' only'
  );
}

type Service = NonNullable<ReceiptEditInfo['changes'][number]['service']>;
export interface PrintRow {
  kind: 'ticket' | 'ancillary' | 'reissue';
  index: number;
  title: string;
  description: string;
  amount: string;
  extra?: string;
}

export function receiptRows(
  sale: TicketSaleView,
  changes: ReceiptEditInfo['changes'],
  hideNumbers: boolean,
  detailed: boolean,
) {
  const services = new Map<number, Service[]>();
  for (const change of [...changes].reverse()) {
    const s = change.service;
    if (!s) continue;
    const list = services.get(s.lineIndex) ?? [];
    list.push(s);
    services.set(s.lineIndex, list);
  }
  const rows: PrintRow[] = [];
  const flights = new Set<string>();
  const carriers = new Set<string>();
  const locators = new Set<string>();
  for (const [index, line] of sale.lines.entries()) {
    const added = services.get(index) ?? [];
    const flight = added.findLast((s) => s.kind === 'reissue');
    const part = sale.extraBookings?.[(line.bookingIndex ?? 0) - 1] ?? sale;
    const date = flight?.travelDate ?? part.travelDate;
    const locator = flight?.pnr ?? part.pnr;
    flights.add(date);
    carriers.add(line.carrier);
    if (!hideNumbers) locators.add(locator);
    const extras: PrintRow[] = [];
    for (const a of line.ancillaries ?? []) {
      extras.push({
        kind: 'ancillary',
        index,
        title: a.service,
        description: a.details ?? '',
        amount: formatFixedDecimal(addFinancialDecimals(a.sell, a.agencyFee), 4),
      });
    }
    for (const s of added) {
      extras.push({
        kind: s.kind,
        index,
        title: s.kind === 'reissue' ? 'Reissue' : s.service,
        description: accountingDay(s.changeDate),
        amount: s.sellDelta,
      });
    }
    // A posted line already includes ancillary fees and exchange differences.
    const fare = extras.reduce(
      (base, row) => formatFixedDecimal(subtractFinancialDecimals(base, row.amount), 4),
      line.sell,
    );
    rows.push(
      {
        kind: 'ticket',
        index,
        title: line.passenger,
        description: hideNumbers ? '' : line.ticketNumber,
        amount: fare,
        extra:
          detailed || !!sale.extraBookings
            ? [line.category, line.carrier, accountingDay(date), !hideNumbers && locator]
                .filter(Boolean)
                .join(' · ')
            : undefined,
      },
      ...extras,
    );
  }
  return { rows, flights, carriers, locators };
}

// Budget line height in tenths of a row, allowing for wrapped names, extra details
// and large amounts. Keep each passenger's services together when they fit on a page.
export function receiptSheets(rows: PrintRow[], hidden: boolean, compactHeader = true) {
  const sheets: PrintRow[][] = [[]];
  const capacity = compactHeader ? 100 : 75;
  let left = capacity;
  function startSheet() {
    sheets.push([]);
    left = capacity;
  }
  const costs = rows.map((row) => {
    const ticket = row.kind === 'ticket';
    const width = ticket ? (hidden ? 38 : 24) : 40;
    const lines = Math.ceil((row.title.length + (ticket ? 0 : row.description.length + 3)) / width);
    return (
      10 + Math.max(0, lines - 1) * 7 + (row.extra ? 9 : 0) + (row.amount.length > 15 ? 10 : 0)
    );
  });
  for (const [i, row] of rows.entries()) {
    const cost = costs[i] ?? 10;
    if (row.kind === 'ticket' && left < capacity) {
      let block = cost;
      for (let j = i + 1; rows[j]?.index === row.index; j++) block += costs[j] ?? 10;
      if (block > left && (block <= capacity || cost + (costs[i + 1] ?? 0) > left)) startSheet();
    }
    if (left < capacity && left < cost) startSheet();
    sheets.at(-1)?.push(row);
    left -= cost;
  }
  return sheets;
}

export interface GroupRow {
  title: string;
  count: number;
  unit: string | null;
  amount: string;
}
// Group on the exact fare, not the rounded display value. Never average mixed
// fares. Collapse services and then fare bands only when the A5 budget needs it.
export function groupReceiptRows(
  sale: { lines: Pick<TicketSaleView['lines'][number], 'category'>[] },
  rows: PrintRow[],
): GroupRow[] {
  const categories = { adult: 'Adult', child: 'Child', infant: 'Infant' };
  const combine = (level: number) => {
    const grouped = new Map<string, GroupRow>();
    for (const row of rows) {
      const line = sale.lines[row.index];
      if (!line) throw new Error('Missing group ticket');
      const title =
        row.kind === 'ticket'
          ? categories[line.category]
          : row.kind === 'reissue'
            ? 'Reissue'
            : level >= 2
              ? 'Ancillaries'
              : row.title;
      const unit = formatFixedDecimal(addFinancialDecimals(row.amount, '0'), 4);
      const key = title + (level === 0 || (level < 3 && row.kind === 'ticket') ? ':' + unit : '');
      const found = grouped.get(key);
      if (!found) grouped.set(key, { title, count: 1, unit, amount: unit });
      else {
        found.count++;
        if (found.unit !== unit) found.unit = null;
        found.amount = formatFixedDecimal(addFinancialDecimals(found.amount, unit), 4);
      }
    }
    const order = ['Adult', 'Child', 'Infant'];
    const rank = (v: GroupRow) =>
      order.includes(v.title) ? order.indexOf(v.title) : v.title === 'Reissue' ? 4 : 3;
    return Array.from(grouped.values()).sort((a, b) => rank(a) - rank(b));
  };
  for (const level of [0, 1, 2]) {
    const result = combine(level);
    if (result.length <= 6) return result;
  }
  return combine(3);
}

export const totalMoney = (values: readonly string[]) => {
  try {
    return formatFixedDecimal(
      values.reduce(
        (total, value) => addFinancialDecimals(total, value || '0'),
        parseFinancialDecimal('0'),
      ),
      4,
    );
  } catch {
    return '0.0000';
  }
};
export function passengerCount(lines: readonly { passengerKey?: string }[]) {
  return new Set(lines.map((l, i) => l.passengerKey ?? i)).size;
}
