import { edition } from '../../shared/edition';
import type {
  DashboardSalesInsights,
  SalesInsightPeriod,
  TicketIssuanceSummary,
} from '@erp/contracts';
import { parseFinancialDecimal, type FinancialDecimalValue } from '@erp/financial-math';

export const sampleDate = '2026-12-06';
export const sampleCurrency = edition.baseCurrency;

interface SampleSale {
  reference: string;
  date: string;
  agent: string | null;
  staff: string;
  route: string;
  airline: string;
  tickets: number;
  sale: string;
  cash: string;
  bank: string;
}

const sales: SampleSale[] = [
  {
    reference: 'DEMO-101',
    date: sampleDate,
    agent: 'Meridian Holidays',
    staff: 'Aina Rahman',
    route: edition.origin + '–PEN',
    airline: 'MH',
    tickets: 2,
    sale: '1260',
    cash: '260',
    bank: '700',
  },
  {
    reference: 'DEMO-102',
    date: sampleDate,
    agent: null,
    staff: 'Aina Rahman',
    route: edition.origin + '–LGK',
    airline: 'AK',
    tickets: 1,
    sale: '340',
    cash: '340',
    bank: '0',
  },
  {
    reference: 'DEMO-103',
    date: sampleDate,
    agent: 'Orchid Tours',
    staff: 'Daniel Tan',
    route: edition.origin + '–BKK',
    airline: 'MH',
    tickets: 3,
    sale: '2340',
    cash: '0',
    bank: '1500',
  },
  {
    reference: 'DEMO-104',
    date: '2026-12-05',
    agent: 'Pacific Vista',
    staff: 'Farah Lim',
    route: edition.origin + '–SIN',
    airline: 'SQ',
    tickets: 4,
    sale: '3280',
    cash: '0',
    bank: '3280',
  },
  {
    reference: 'DEMO-105',
    date: '2026-12-04',
    agent: 'Orchid Tours',
    staff: 'Daniel Tan',
    route: edition.origin + '–CGK',
    airline: 'AK',
    tickets: 3,
    sale: '1740',
    cash: '0',
    bank: '1200',
  },
  {
    reference: 'DEMO-106',
    date: '2026-12-03',
    agent: 'Meridian Holidays',
    staff: 'Farah Lim',
    route: edition.origin + '–KCH',
    airline: 'MH',
    tickets: 5,
    sale: '3900',
    cash: '400',
    bank: '3500',
  },
  {
    reference: 'DEMO-107',
    date: '2026-12-02',
    agent: null,
    staff: 'Aina Rahman',
    route: edition.origin + '–BKI',
    airline: 'AK',
    tickets: 2,
    sale: '780',
    cash: '280',
    bank: '500',
  },
  {
    reference: 'DEMO-108',
    date: '2026-12-01',
    agent: 'Pacific Vista',
    staff: 'Daniel Tan',
    route: edition.origin + '–DOH',
    airline: 'QR',
    tickets: 2,
    sale: '5500',
    cash: '0',
    bank: '4100',
  },
  {
    reference: 'DEMO-109',
    date: '2026-11-30',
    agent: 'Orchid Tours',
    staff: 'Farah Lim',
    route: edition.origin + '–SIN',
    airline: 'SQ',
    tickets: 2,
    sale: '1420',
    cash: '0',
    bank: '1420',
  },
  {
    reference: 'DEMO-110',
    date: '2026-11-14',
    agent: 'Meridian Holidays',
    staff: 'Daniel Tan',
    route: edition.origin + '–NRT',
    airline: 'MH',
    tickets: 6,
    sale: '11760',
    cash: '0',
    bank: '11760',
  },
  {
    reference: 'DEMO-111',
    date: '2026-10-22',
    agent: 'Pacific Vista',
    staff: 'Farah Lim',
    route: edition.origin + '–DOH',
    airline: 'QR',
    tickets: 3,
    sale: '8850',
    cash: '0',
    bank: '8850',
  },
  {
    reference: 'DEMO-112',
    date: '2026-09-18',
    agent: 'Orchid Tours',
    staff: 'Aina Rahman',
    route: edition.origin + '–BKK',
    airline: 'MH',
    tickets: 7,
    sale: '5390',
    cash: '0',
    bank: '5390',
  },
  {
    reference: 'DEMO-113',
    date: '2026-08-07',
    agent: 'Meridian Holidays',
    staff: 'Daniel Tan',
    route: edition.origin + '–LGK',
    airline: 'AK',
    tickets: 4,
    sale: '1960',
    cash: '0',
    bank: '1960',
  },
  {
    reference: 'DEMO-114',
    date: '2026-07-10',
    agent: 'Pacific Vista',
    staff: 'Farah Lim',
    route: edition.origin + '–SIN',
    airline: 'SQ',
    tickets: 6,
    sale: '4920',
    cash: '0',
    bank: '4920',
  },
  {
    reference: 'DEMO-115',
    date: '2026-06-15',
    agent: 'Orchid Tours',
    staff: 'Daniel Tan',
    route: edition.origin + '–DOH',
    airline: 'QR',
    tickets: 4,
    sale: '10200',
    cash: '0',
    bank: '10200',
  },
  {
    reference: 'DEMO-116',
    date: '2026-05-24',
    agent: 'Meridian Holidays',
    staff: 'Aina Rahman',
    route: edition.origin + '–PEN',
    airline: 'MH',
    tickets: 8,
    sale: '5040',
    cash: '0',
    bank: '5040',
  },
  {
    reference: 'DEMO-117',
    date: '2026-04-06',
    agent: 'Pacific Vista',
    staff: 'Farah Lim',
    route: edition.origin + '–SIN',
    airline: 'SQ',
    tickets: 4,
    sale: '3120',
    cash: '0',
    bank: '3120',
  },
  {
    reference: 'DEMO-118',
    date: '2026-03-17',
    agent: 'Orchid Tours',
    staff: 'Aina Rahman',
    route: edition.origin + '–BKK',
    airline: 'AK',
    tickets: 5,
    sale: '2875',
    cash: '0',
    bank: '2875',
  },
  {
    reference: 'DEMO-119',
    date: '2026-02-23',
    agent: 'Meridian Holidays',
    staff: 'Daniel Tan',
    route: edition.origin + '–NRT',
    airline: 'MH',
    tickets: 4,
    sale: '7760',
    cash: '0',
    bank: '7760',
  },
  {
    reference: 'DEMO-120',
    date: '2026-01-19',
    agent: 'Pacific Vista',
    staff: 'Farah Lim',
    route: edition.origin + '–DOH',
    airline: 'QR',
    tickets: 3,
    sale: '8400',
    cash: '0',
    bank: '8400',
  },
];

const refundExamples = [
  {
    reference: 'DEMO-R01',
    saleReference: 'DEMO-101',
    scope: 'Partial',
    gross: '300',
    penalty: '40',
    bearer: 'Customer',
    fee: '20',
    method: '—',
  },
  {
    reference: 'DEMO-R02',
    saleReference: 'DEMO-102',
    scope: 'Full',
    gross: '340',
    penalty: '30',
    bearer: 'Agency',
    fee: '0',
    method: 'Cash',
  },
  {
    reference: 'DEMO-R03',
    saleReference: 'DEMO-104',
    scope: 'Partial',
    gross: '820',
    penalty: '80',
    bearer: 'Customer',
    fee: '40',
    method: 'Bank',
  },
] as const;

const decimal = parseFinancialDecimal;
const sumMoney = <T>(rows: readonly T[], value: (row: T) => string | FinancialDecimalValue) =>
  rows.reduce((sum, row) => sum.plus(value(row)), decimal('0'));

const sold = (rows: readonly SampleSale[]) => rows.reduce((total, row) => total + row.tickets, 0);
const saleValue = (rows: readonly SampleSale[]) => sumMoney(rows, (row) => row.sale);
const ratio = (value: FinancialDecimalValue, total: FinancialDecimalValue, places: number) =>
  total.isZero() ? '0' : value.dividedBy(total).times('100').toFixed(places);

function group(rows: readonly SampleSale[], key: (row: SampleSale) => string) {
  const groups = new Map<string, SampleSale[]>();
  for (const row of rows) {
    const name = key(row);
    const items = groups.get(name) ?? [];
    items.push(row);
    groups.set(name, items);
  }
  return groups;
}

function ranking(
  rows: SampleSale[],
  key: (row: SampleSale) => string,
): SalesInsightPeriod['airlines'] {
  const totals = Array.from(group(rows, key), ([label, entries]) => ({
    label,
    amount: saleValue(entries),
    tickets: sold(entries),
  })).sort((left, right) => right.amount.comparedTo(left.amount));
  const total = saleValue(rows);
  let running = decimal('0');
  return totals.map(({ label, amount, tickets }) => {
    running = running.plus(amount);
    return {
      label,
      tickets,
      amount: amount.toFixed(2),
      category: 'named',
      share: ratio(amount, total, 2),
      through: ratio(running, total, 4),
    };
  });
}

function datesInPeriod(from: string, yearly: boolean) {
  const date = new Date(from + 'T00:00:00Z');
  const dates: string[] = [];
  for (let day = from; day <= sampleDate; day = date.toISOString().slice(0, 10)) {
    dates.push(day);
    if (yearly) date.setUTCMonth(date.getUTCMonth() + 1);
    else date.setUTCDate(date.getUTCDate() + 1);
  }
  return dates;
}

function salesPeriod(from: string, yearly = false): SalesInsightPeriod {
  const rows = sales.filter((row) => row.date >= from && row.date <= sampleDate);
  const agents = rows.filter((row) => row.agent !== null);
  const total = saleValue(rows);
  const tickets = sold(rows);
  const byDate = group(rows, (row) => (yearly ? row.date.slice(0, 7) + '-01' : row.date));
  const buckets = datesInPeriod(from, yearly).map((date) => {
    const entries = byDate.get(date) ?? [];
    return { date, amount: saleValue(entries), tickets: sold(entries) };
  });
  const peak = buckets.reduce(
    (max, item) => (item.amount.greaterThan(max) ? item.amount : max),
    decimal('0'),
  );
  return {
    from,
    to: sampleDate,
    amount: total.toFixed(2),
    tickets,
    average: tickets ? total.dividedBy(tickets).toFixed(2) : null,
    agentShare: total.isZero() ? null : ratio(saleValue(agents), total, 1),
    buckets: buckets.map(({ date, amount, tickets }) => ({
      date,
      amount: amount.toFixed(2),
      tickets,
      height: ratio(amount, peak, 2),
    })),
    agents: ranking(agents, (row) => row.agent ?? 'Walk-in customer'),
    staff: ranking(rows, (row) => row.staff),
    airlines: ranking(rows, (row) => row.airline),
  };
}

export const sampleSalesInsights: DashboardSalesInsights = {
  weekly: salesPeriod('2026-11-30'),
  monthly: salesPeriod('2026-12-01'),
  yearly: salesPeriod('2026-01-01', true),
};

function amountsFor(sale: SampleSale) {
  const received = decimal(sale.cash).plus(sale.bank);
  const balance = decimal(sale.sale).minus(received);
  const example = refundExamples.find((row) => row.saleReference === sale.reference);
  const credit = example
    ? decimal(example.gross)
        .minus(example.bearer === 'Customer' ? example.penalty : '0')
        .minus(example.fee)
    : decimal('0');
  const applied = credit.lessThan(balance) ? credit : balance;
  const payout = credit.minus(applied);
  return {
    ...sale,
    received: received.toFixed(2),
    due: balance.minus(applied).toFixed(2),
    refund: example
      ? {
          ...example,
          credit: credit.toFixed(2),
          applied: applied.toFixed(2),
          payout: payout.toFixed(2),
        }
      : null,
  };
}

export const sampleReceipts = sales.map(amountsFor);
export type SampleReceipt = (typeof sampleReceipts)[number];
export const sampleRefunds = sampleReceipts.flatMap(({ refund }) => (refund ? [refund] : []));
export const sampleDue = sampleReceipts.filter(({ due }) => decimal(due).greaterThan('0'));

export const sampleTotals = {
  tickets: sold(sales),
  sales: saleValue(sales).toFixed(2),
  received: sumMoney(sampleReceipts, (row) => row.received).toFixed(2),
  refunds: sumMoney(sampleRefunds, (row) => row.credit).toFixed(2),
  due: sumMoney(sampleDue, (row) => row.due).toFixed(2),
};

export const sampleIssueDates = [...new Set(sales.map(({ date }) => date))];

export function sampleTicketSummary(date: string): TicketIssuanceSummary {
  const rows = sales.filter((row) => row.date === date);
  const airlineCount = (items: SampleSale[]) =>
    Array.from(
      group(items, (row) => row.airline),
      ([code, entries]) => ({ code, count: sold(entries) }),
    ).sort((left, right) => left.code.localeCompare(right.code));
  return {
    date,
    branches: [],
    total: sold(rows),
    airlines: airlineCount(rows),
    agents: Array.from(
      group(rows, (row) => row.agent ?? 'Walk-in customer'),
      ([label, entries]) => ({
        id: null,
        label,
        kind: label === 'Walk-in customer' ? 'direct' : 'agent',
        total: sold(entries),
        airlines: airlineCount(entries),
      }),
    ),
    staff: Array.from(
      group(rows, (row) => row.staff),
      ([label, entries]) => ({
        label,
        total: sold(entries),
        airlines: airlineCount(entries),
      }),
    ),
  };
}
