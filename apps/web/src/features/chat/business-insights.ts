import {
  allowsSection,
  type LedgerManagementReport,
  type TrialBalanceReport,
} from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { groupedDigits as exact } from '../../shared/format';
import { verifyIncomeStatement } from '../reports/ledger-print-data';
import { expenseSignal } from './movement-alerts';
import { money } from './financial-overview';
import { start, prior } from './seri-insights';

export const maySeeEarnings = (caps: Pick<Capabilities, 'permissions' | 'sectionAccess'>) =>
  caps.permissions.includes('accounting.ledger.read') &&
  allowsSection(caps.sectionAccess, '/profit-loss') &&
  allowsSection(caps.sectionAccess, '/trial-balance');
export function businessQuery(text: string, previous?: string) {
  const q = text.trim().toLowerCase().replace(/\?$/, '');
  if (
    /^(?:rising expenses|expense alerts?|profit investigation|why did (?:our )?(?:profit|expenses) (?:fall|drop|rise|change|increase)|explain (?:profit|expenses)|investigate profit|what changed in profit|লাভ কেন কমেছে)$/.test(
      q,
    )
  )
    return 'Profit and expenses this month';
  if (
    previous?.startsWith('Profit and expenses') &&
    /^(why|why is that|what changed|tell me more|explain|কেন|kenapa)$/.test(q)
  )
    return previous;
  const follow =
    previous?.startsWith('Profit and expenses') &&
    /^(?:(?:and|what about|how about) )?(?:today|yesterday|this month|last month|previous month)$/.test(
      q,
    );
  if (
    !follow &&
    !/^(?:(?:show me |show |what is |what was |how much |how are |how did |tell me |our |the |we |were |did |make |in |for |this month |last month |today |yesterday )*)(?:net profit|profit and expenses|revenue|profits?|loss|expenses?|income|profitability|costs?|untung|kos|মুনাফা|লাভ|খরচ|আয়)(?: (?:for )?(?:today|yesterday|this month|last month|previous month|আজ|গতকাল|গত মাস|এই মাস|bulan ini|bulan lepas|hari ini|semalam))?$/.test(
      q,
    )
  )
    return;
  const dates = [
    [/yesterday|গতকাল|semalam/, 'yesterday'],
    [/today|আজ|hari ini/, 'today'],
    [/last month|previous month|গত মাস|bulan lepas/, 'last month'],
    [/this month|এই মাস|bulan ini/, 'this month'],
  ] as const;
  const hits = dates.filter(([re]) => re.test(q));
  if (hits.length > 1) return;
  return 'Profit and expenses ' + (hits[0]?.[1] ?? 'this month');
}
export type LedgerRead = (
  dates: Record<string, string>,
) => Promise<{ income: LedgerManagementReport; control: TrialBalanceReport }>;
function period(day: string, mode: string) {
  const date = new Date(day + 'T00:00:00Z');
  if (mode.endsWith('yesterday')) date.setUTCDate(date.getUTCDate() - 1);
  if (mode.endsWith('last month')) date.setUTCDate(0);
  const to = date.toISOString().slice(0, 10);
  return { from: mode.endsWith('month') ? start(to) : to, to };
}
export async function earnings(question: string, day: string, unit: string, read: LedgerRead) {
  const current = period(day, question);
  const previous = period(prior(current.to), question.endsWith('month') ? 'month' : 'today');
  const [a, b] = await Promise.all([read(current), read(previous)]);
  for (const [data, dates] of [
    [a, current],
    [b, previous],
  ] as const) {
    const { income, control } = data;
    if (
      income.baseCurrency !== unit ||
      !income.ledgerVersion ||
      income.from !== dates.from ||
      income.to !== dates.to ||
      new Set(control.items.map((row) => row.subgroup)).size !== control.items.length ||
      !money(control.totals.periodDebit).eq(money(control.totals.periodCredit))
    )
      throw Error('Check ledger scope and trial balance');
  }
  verifyIncomeStatement(a.income, b.income, a.control, b.control);
  function values(report: LedgerManagementReport) {
    let income = money('0'),
      expenses = money('0');
    for (const row of report.groups) {
      const net = money(row.credit).minus(money(row.debit));
      if (row.classification === 'income') income = income.plus(net);
      else expenses = expenses.minus(net);
    }
    return { income, expenses, profit: income.minus(expenses) };
  }
  const now = values(a.income),
    then = values(b.income);
  const show = (v: ReturnType<typeof money>) => unit + ' ' + exact(v.toFixed(4));
  const label = ({ from, to }: typeof current) => (from === to ? to : from + ' – ' + to);
  const delta = now.profit.minus(then.profit);
  const movements = new Map<string, ReturnType<typeof money>>();
  for (const report of [a.income, b.income]) {
    for (const row of report.groups) {
      const effect = money(row.credit).minus(row.debit);
      const old = movements.get(row.category) ?? money('0');
      movements.set(row.category, report === a.income ? old.plus(effect) : old.minus(effect));
    }
  }
  const drivers = [...movements]
    .filter(([, amount]) => !amount.isZero())
    .sort(([, x], [, y]) => y.abs().cmp(x.abs()));
  if (!drivers.reduce((sum, [, effect]) => sum.plus(effect), money('0')).eq(delta))
    throw Error('Unreconciled profit drivers');
  const lines = [
    label(current) + ' · Posted ledger',
    'Income · ' + show(now.income),
    'Expenses · ' + show(now.expenses),
    'Net profit / (loss) · ' + show(now.profit),
    'Profit margin · ' +
      (now.income.gt(0)
        ? now.profit.times('100').div(now.income).toFixed(2) + '% of income'
        : 'Unavailable without positive income'),
    'Previous period · ' + label(previous),
    'Income · ' + show(then.income),
    'Expenses · ' + show(then.expenses),
    'Net profit / (loss) · ' + show(then.profit),
    'Income change · ' + show(now.income.minus(then.income)),
    'Expense change · ' + show(now.expenses.minus(then.expenses)),
    'Change · ' + show(delta),
    expenseSignal(now.expenses.toFixed(4), then.expenses.toFixed(4)),
    ...(drivers.length
      ? [
          'Contributions to the profit change',
          ...drivers.map(
            ([key, v]) => key.replaceAll('_', ' ') + ' · ' + (v.gt(0) ? '+' : '') + show(v),
          ),
        ]
      : ['No movement in income or expense categories.']),
    ...(current.to.slice(-2) !== previous.to.slice(-2) && current.from !== current.to
      ? ['Different month lengths. See the exact dates above.']
      : []),
    ...(current.to === day ? ['Today may still be incomplete.'] : []),
    'Checked against Trial Balance.',
  ];
  return {
    answer: lines.join('\n'),
    sources: [current, previous].map((dates) => ({
      report: '/profit-loss?' + new URLSearchParams(dates).toString(),
      label: 'Income & Expense · ' + label(dates),
    })),
  };
}
