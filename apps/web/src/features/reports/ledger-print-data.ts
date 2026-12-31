import type {
  CashReportMovement,
  LedgerManagementReport,
  TicketStatement,
  TrialBalanceAmounts,
  TrialBalanceReport,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { ApiError } from '../../shared/api-error';
import { exact, groupedDigits } from '../../shared/format';

export const trialBalanceColumns = [
  ['openingDebit', 'Opening debit'],
  ['openingCredit', 'Opening credit'],
  ['periodDebit', 'Period debit'],
  ['periodCredit', 'Period credit'],
  ['closingDebit', 'Closing debit'],
  ['closingCredit', 'Closing credit'],
] as const;

const incomeCategories = {
  operating_revenue: 'income',
  direct_cost: 'expense',
  other_income: 'income',
  operating_expense: 'expense',
  other_expense: 'expense',
  finance_cost: 'expense',
  tax_expense: 'expense',
} as const;
type IncomeCategory = keyof typeof incomeCategories;

export function printMoney(amount: string) {
  const value = parseFinancialDecimal(amount).toFixed(4);
  const format = value.endsWith('00') ? exact : groupedDigits;
  return value.startsWith('-') ? '(' + format(value.slice(1)) + ')' : format(value);
}

export function comparativeDate(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

export function balanceDifference(
  balances: TrialBalanceAmounts,
  period: 'opening' | 'period' | 'closing',
) {
  return parseFinancialDecimal(balances[(period + 'Debit') as keyof TrialBalanceAmounts]).minus(
    balances[(period + 'Credit') as keyof TrialBalanceAmounts],
  );
}

function rejectUnreconciled(): never {
  throw new ApiError(422, 'REPORT_RECONCILIATION_FAILED');
}

export function verifyPartyStatement(
  pages: TicketStatement[],
  selection: { id: string; from: string; to: string },
  companyId: string,
  supplier: boolean,
) {
  const first = pages[0];
  if (
    !first?.party ||
    first.opening === undefined ||
    first.closing === undefined ||
    first.activityDebit === undefined ||
    first.activityCredit === undefined ||
    pages.at(-1)?.nextCursor !== null ||
    first.companyId !== companyId ||
    first.party.id !== selection.id ||
    first.from !== selection.from ||
    first.to !== selection.to ||
    first.asOf !== selection.to
  ) {
    rejectUnreconciled();
  }
  const party = first.party;
  if (
    pages.some(
      (page) =>
        page.version !== first.version ||
        page.companyId !== companyId ||
        page.from !== first.from ||
        page.to !== first.to ||
        page.asOf !== first.asOf ||
        page.currency !== first.currency ||
        page.party?.id !== party.id ||
        page.party.balance !== party.balance ||
        page.party.overdue !== party.overdue ||
        page.opening !== first.opening ||
        page.closing !== first.closing ||
        page.activityDebit !== first.activityDebit ||
        page.activityCredit !== first.activityCredit ||
        page.complete !== first.complete ||
        page.companyNumerical !== first.companyNumerical,
    )
  )
    throw new ApiError(409, 'TICKET_REPORT_STALE');

  const zero = parseFinancialDecimal('0');
  let debit = zero;
  let credit = zero;
  let balance = parseFinancialDecimal(first.opening);
  let previousDate = selection.from;
  const seen = new Set<string>();
  const entries = pages
    .flatMap((page) => page.entries)
    .map((entry) => {
      const dr = parseFinancialDecimal(entry.debit);
      const cr = parseFinancialDecimal(entry.credit);
      debit = debit.plus(dr);
      credit = credit.plus(cr);
      balance = supplier ? balance.plus(cr).minus(dr) : balance.plus(dr).minus(cr);
      if (
        seen.has(entry.id) ||
        entry.date < previousDate ||
        entry.date > selection.to ||
        dr.isNegative() ||
        cr.isNegative() ||
        entry.runningBalance === undefined ||
        !balance.eq(entry.runningBalance)
      )
        rejectUnreconciled();
      seen.add(entry.id);
      previousDate = entry.date;
      return { ...entry, runningBalance: entry.runningBalance };
    });
  if (
    !debit.eq(first.activityDebit) ||
    !credit.eq(first.activityCredit) ||
    !balance.eq(first.closing) ||
    !balance.eq(party.balance)
  )
    rejectUnreconciled();

  const coverage = first.sideCoverage;
  const controlMatched =
    first.complete &&
    first.companyNumerical === 'matched' &&
    coverage.configured &&
    coverage.numerical === 'matched' &&
    coverage.book !== null &&
    parseFinancialDecimal(coverage.book).eq(coverage.ticket) &&
    coverage.difference !== null &&
    parseFinancialDecimal(coverage.difference).isZero();
  return {
    supplier,
    party,
    entries,
    from: first.from,
    to: first.to,
    asOf: first.asOf,
    currency: first.currency,
    version: first.version,
    opening: first.opening,
    debit: first.activityDebit,
    credit: first.activityCredit,
    closing: first.closing,
    controlMatched,
    controlAvailable: coverage.book !== null,
  };
}

const cashTotalKeys = ['received', 'paid', 'adjustment'] as const;
const cashSum = <T>(rows: readonly T[], value: (row: T) => string) =>
  rows.reduce((sum, row) => sum.plus(value(row)), parseFinancialDecimal('0'));
const cashNet = (amounts: Pick<CashReportMovement, (typeof cashTotalKeys)[number]>) =>
  parseFinancialDecimal(amounts.received).plus(amounts.adjustment).minus(amounts.paid);

export function verifyCashReport(
  pages: LedgerManagementReport[],
  book: boolean,
  cashBookControl?: LedgerManagementReport,
) {
  const first = pages[0];
  if (!first || pages.at(-1)?.nextCursor !== null) rejectUnreconciled();
  const control = book ? first : (cashBookControl ?? first);
  const summaryOnly = !book && !cashBookControl;
  if (summaryOnly && first.cashOpening === undefined) rejectUnreconciled();
  if (control.cashClosing === undefined) rejectUnreconciled();
  if (
    [...pages, control].some(
      (page) =>
        page.ledgerVersion !== first.ledgerVersion ||
        page.baseCurrency !== first.baseCurrency ||
        page.from !== first.from ||
        page.to !== first.to,
    )
  )
    throw new ApiError(409, 'STALE_LEDGER_CURSOR');
  if (pages.some((page) => cashTotalKeys.some((key) => page.totals[key] !== first.totals[key])))
    rejectUnreconciled();

  const rows = pages.flatMap((page) =>
    page.items.map((item) => {
      if (!('journalId' in item)) rejectUnreconciled();
      return item;
    }),
  );
  if (
    new Set(rows.map(({ key }) => key)).size !== rows.length ||
    rows.some(
      (row) =>
        row.day < first.from ||
        row.day > first.to ||
        !cashNet(row).eq(parseFinancialDecimal(row.cash).plus(row.bank)),
    ) ||
    cashTotalKeys.some((key) => !cashSum(rows, (row) => row[key]).eq(first.totals[key]))
  )
    rejectUnreconciled();

  const accounts = control.groups;
  const opening =
    summaryOnly && first.cashOpening !== undefined
      ? parseFinancialDecimal(first.cashOpening)
      : cashSum(accounts, (row) => row.opening);
  const closing = summaryOnly
    ? parseFinancialDecimal(control.cashClosing)
    : cashSum(accounts, (row) => row.closing);
  if (
    !closing.eq(control.cashClosing) ||
    (!book &&
      pages.some(
        (page) => page.cashOpening !== first.cashOpening || page.cashClosing !== first.cashClosing,
      )) ||
    (!book && first.cashOpening !== undefined && !opening.eq(first.cashOpening)) ||
    (!book && first.cashClosing !== undefined && !closing.eq(first.cashClosing)) ||
    !opening.plus(cashNet(first.totals)).eq(closing) ||
    accounts.some(
      (row) =>
        !parseFinancialDecimal(row.opening)
          .plus(row.debit)
          .plus(row.adjustment)
          .minus(row.credit)
          .eq(row.closing),
    )
  )
    rejectUnreconciled();
  if (book) {
    const byAccount = new Map(
      accounts.map((row) => [row.code + ' · ' + row.name, [] as CashReportMovement[]]),
    );
    for (const row of rows) {
      const movements = row.account === null ? undefined : byAccount.get(row.account);
      if (!movements) rejectUnreconciled();
      movements.push(row);
    }
    for (const account of accounts) {
      const movements = byAccount.get(account.code + ' · ' + account.name) ?? [];
      if (
        !cashSum(movements, (row) => row.received).eq(account.debit) ||
        !cashSum(movements, (row) => row.paid).eq(account.credit) ||
        !cashSum(movements, (row) => row.adjustment).eq(account.adjustment)
      )
        rejectUnreconciled();
    }
  } else if (
    rows.some(
      ({ key, journalId, account, day }) => account !== null || key !== day + ':' + journalId,
    )
  ) {
    rejectUnreconciled();
  }
  return {
    book,
    report: first,
    accounts,
    rows,
    opening: opening.toFixed(4),
    closing: closing.toFixed(4),
    net: cashNet(first.totals).toFixed(4),
  };
}

export function verifyTrialBalance(pages: TrialBalanceReport[], scoped: boolean) {
  const first = pages[0];
  if (!first || pages.at(-1)?.nextCursor !== null) rejectUnreconciled();
  if (
    pages.some(
      (page) =>
        page.ledgerVersion !== first.ledgerVersion ||
        page.baseCurrency !== first.baseCurrency ||
        page.from !== first.from ||
        page.to !== first.to ||
        trialBalanceColumns.some(([key]) => page.totals[key] !== first.totals[key]),
    )
  )
    rejectUnreconciled();
  const items = pages.flatMap((page) => page.items);
  if (
    new Set(items.map(({ id }) => id)).size !== items.length ||
    items.some(
      (row) =>
        !balanceDifference(row, 'opening')
          .plus(balanceDifference(row, 'period'))
          .eq(balanceDifference(row, 'closing')),
    ) ||
    trialBalanceColumns.some(
      ([key]) =>
        !items
          .reduce((sum, row) => sum.plus(row[key]), parseFinancialDecimal('0'))
          .eq(first.totals[key]),
    ) ||
    (!scoped &&
      (['opening', 'period', 'closing'] as const).some(
        (period) => !balanceDifference(first.totals, period).isZero(),
      ))
  )
    rejectUnreconciled();
  return { ...first, items };
}

export function verifyIncomeStatement(
  current: LedgerManagementReport,
  comparative: LedgerManagementReport,
  currentControl: TrialBalanceReport,
  comparativeControl: TrialBalanceReport,
) {
  if (
    [comparative, currentControl, comparativeControl].some(
      (report) =>
        report.ledgerVersion !== current.ledgerVersion ||
        report.baseCurrency !== current.baseCurrency,
    )
  )
    throw new ApiError(409, 'STALE_LEDGER_CURSOR');

  for (const [report, control] of [
    [current, currentControl],
    [comparative, comparativeControl],
  ] as const) {
    const categories = new Map(control.items.map((item) => [item.subgroup, item]));
    const groups = new Map(report.groups.map((group) => [group.category, group]));
    if (
      control.nextCursor !== null ||
      report.from !== control.from ||
      report.to !== control.to ||
      groups.size !== report.groups.length ||
      report.groups.some((group) => {
        const category = group.category as IncomeCategory;
        return (
          incomeCategories[category] !== group.classification ||
          !parseFinancialDecimal(group.debit).minus(group.credit).eq(group.closing)
        );
      })
    )
      rejectUnreconciled();
    for (const category of Object.keys(incomeCategories)) {
      const group = groups.get(category);
      const row = categories.get(category);
      if (
        !parseFinancialDecimal(group?.debit ?? '0').eq(row?.periodDebit ?? '0') ||
        !parseFinancialDecimal(group?.credit ?? '0').eq(row?.periodCredit ?? '0')
      )
        rejectUnreconciled();
    }
  }
  return { current, comparative };
}

export function incomeStatementLines(report: LedgerManagementReport) {
  const amounts = new Map(report.groups.map(({ category, closing }) => [category, closing]));
  const amount = (category: IncomeCategory) =>
    parseFinancialDecimal(amounts.get(category) ?? '0').negated();
  const revenue = amount('operating_revenue');
  const cost = amount('direct_cost');
  const grossProfit = revenue.plus(cost);
  const otherIncome = amount('other_income');
  const operatingExpense = amount('operating_expense');
  const otherExpense = amount('other_expense');
  const financeCost = amount('finance_cost');
  const beforeTax = grossProfit
    .plus(otherIncome)
    .plus(operatingExpense)
    .plus(otherExpense)
    .plus(financeCost);
  const tax = amount('tax_expense');
  return [
    { label: 'Revenue', amount: revenue },
    { label: 'Cost of sales', amount: cost },
    { label: 'Gross profit / (loss)', amount: grossProfit, emphasis: 'subtotal' },
    { label: 'Other income', amount: otherIncome },
    { label: 'Operating expenses', amount: operatingExpense },
    { label: 'Other expenses', amount: otherExpense },
    { label: 'Finance costs', amount: financeCost },
    { label: 'Profit / (loss) before tax', amount: beforeTax, emphasis: 'subtotal' },
    { label: 'Income tax expense', amount: tax },
    { label: 'Profit / (loss) for the period', amount: beforeTax.plus(tax), emphasis: 'total' },
  ];
}
