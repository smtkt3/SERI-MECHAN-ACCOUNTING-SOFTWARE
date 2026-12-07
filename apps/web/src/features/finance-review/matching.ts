import type {
  LedgerMovement,
  TicketCompareDatabaseRow,
  TicketRefundCompareRow,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { AirlineRow, BankRow, GatewayRow } from './statement-files';

const decimal = parseFinancialDecimal;
const sum = (amounts: string[]) =>
  amounts.reduce((total, item) => total.plus(decimal(item)), decimal('0'));
const indexBy = <T>(rows: readonly T[], key: (row: T) => string) => {
  const index = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    const items = index.get(value);
    if (items) items.push(row);
    else index.set(value, [row]);
  }
  return index;
};

type TicketSource = (TicketCompareDatabaseRow | TicketRefundCompareRow) & {
  kind: 'sale' | 'refund';
};

export function reconcileAirline(billed: AirlineRow[], tickets: TicketSource[], today: string) {
  const ticketKey = (kind: string, ticket: string, carrier: string) =>
    `${kind}/${ticket}/${carrier}`;
  const memoKey = (row: AirlineRow) => ticketKey(row.kind, row.ticket, row.carrier);
  const billedTickets = indexBy(
    billed.filter(({ kind }) => kind !== 'debit_memo'),
    memoKey,
  );
  const erpTickets = indexBy(tickets, (row) => ticketKey(row.kind, row.ticketNumber, row.issuer));
  const results = billed.map((row) => {
    const candidates = erpTickets.get(memoKey(row)) ?? [];
    const entry =
      candidates.length === 1 && billedTickets.get(memoKey(row))?.length === 1
        ? candidates[0]
        : undefined;
    let explanation: string;
    let variance: string | null = null;
    if (row.kind === 'debit_memo') {
      explanation = !row.dispute_deadline
        ? 'Confirm dispute deadline with carrier'
        : row.dispute_deadline < today
          ? 'Dispute deadline passed'
          : row.dispute_deadline === today
            ? 'Dispute deadline today'
            : 'Review debit memo before dispute deadline';
    } else if (candidates.length > 1 || (billedTickets.get(memoKey(row))?.length ?? 0) > 1) {
      explanation = 'Multiple records for the same ticket, carrier and movement';
    } else if (!entry) {
      explanation = 'No ERP record for this ticket and carrier in the selected scope';
    } else if (entry.currency !== row.currency) {
      explanation = 'Currency differs. Compare the original settlement currencies.';
    } else if (entry.cost === null) {
      explanation =
        'amountIssue' in entry && entry.amountIssue === 'combined'
          ? 'Refund draft has a combined amount without a per-ticket breakdown'
          : 'Supplier refund draft amount missing';
    } else {
      variance = decimal(row.amount).minus(decimal(entry.cost)).toFixed();
      explanation =
        variance === '0'
          ? row.kind === 'refund'
            ? 'Agrees with supplier refund draft'
            : 'Agrees with posted ticket cost'
          : row.kind === 'refund'
            ? 'Billed refund differs from supplier refund draft'
            : 'Billed sale differs from posted ticket cost';
    }
    const commission = incentive(row.expected_commission, row.billed_commission);
    const override = incentive(row.expected_override, row.billed_override);
    return { row, candidates, explanation, variance, commission, override };
  });
  const unbilled = tickets.filter(
    (row) => !billedTickets.has(ticketKey(row.kind, row.ticketNumber, row.issuer)),
  );
  return { results, unbilled };
}

function incentive(expected: string, received: string) {
  if (!expected && !received) return null;
  if (!expected || !received)
    return { difference: null, explanation: 'Expected or billed amount missing' };
  const difference = decimal(expected).minus(decimal(received));
  return {
    difference: difference.toFixed(),
    explanation: difference.gt(0) ? 'Shortfall' : difference.lt(0) ? 'Above expectation' : 'Agrees',
  };
}

const signedMovement = (row: LedgerMovement) =>
  row.direction === 'debit'
    ? decimal(row.transactionAmount)
    : decimal(row.transactionAmount).negated();

function splitDeposits(amount: string, byAmount: ReadonlyMap<string, LedgerMovement[]>) {
  const total = decimal(amount);
  const candidates: LedgerMovement[] = [];
  let pairCount = 0;
  for (const [value, group] of byAmount) {
    const component = decimal(value);
    const remaining = total.minus(component);
    if (!component.gt(0) || component.gt(remaining)) continue;
    const other = byAmount.get(remaining.toFixed());
    if (!other) continue;
    if (other === group) {
      if (group.length < 2) continue;
      pairCount += group.length === 2 ? 1 : 2;
      candidates.push(...group);
    } else {
      pairCount += group.length * other.length;
      candidates.push(...group, ...other);
    }
  }
  return { candidates, ambiguous: pairCount > 1 };
}

export function reconcileBank(bank: BankRow[], movements: readonly LedgerMovement[]) {
  const byJournal = indexBy(movements, (row) => row.journalNumber);
  const byId = new Map(movements.map((row) => [row.id, row]));
  const amountKey = (date: string, currency: string, amount: string) =>
    `${date}/${currency}/${decimal(amount).toFixed()}`;
  const byAmount = indexBy(movements, (row) =>
    amountKey(row.accountingDate, row.transactionCurrency, signedMovement(row).toFixed()),
  );
  const deposits = indexBy(
    movements.filter(({ direction }) => direction === 'debit'),
    (row) => `${row.accountingDate}/${row.transactionCurrency}`,
  );
  const depositAmounts = new Map(
    Array.from(deposits, ([key, lines]) => [
      key,
      indexBy(lines, ({ transactionAmount }) => decimal(transactionAmount).toFixed()),
    ]),
  );
  const suggestions = bank.map((row) => {
    const references = row.ledger_references
      .split('|')
      .map((part) => part.trim())
      .filter(Boolean);
    const explicit = references.length > 0;
    const resolved = references.map((reference) => {
      const line = byId.get(reference);
      return line ? [line] : (byJournal.get(reference) ?? []);
    });
    const found = explicit
      ? resolved.flat()
      : (byAmount.get(amountKey(row.date, row.currency, row.amount)) ?? []);
    const onDate = depositAmounts.get(`${row.date}/${row.currency}`);
    const split =
      !explicit && !found.length && onDate && decimal(row.amount).gt(0)
        ? splitDeposits(row.amount, onDate)
        : null;
    const candidates =
      split?.candidates ?? Array.from(new Map(found.map((line) => [line.id, line])).values());
    let explanation: string;
    let eligible = false;
    if (!candidates.length) explanation = 'No corresponding posted bank entry';
    else if (
      explicit &&
      (resolved.some((items) => !items.length) || candidates.length !== found.length)
    ) {
      explanation = 'A mapped reference is missing or repeats an included ledger line';
    } else if (split?.ambiguous) {
      explanation = 'Several splits add up to the same bank deposit';
    } else if (!explicit && !split && candidates.length > 1) {
      explanation = 'Several entries share the posted date, currency and amount';
    } else if (candidates.some((line) => line.transactionCurrency !== row.currency)) {
      explanation = 'Statement and ledger currencies differ';
    } else if (
      candidates
        .reduce((total, line) => total.plus(signedMovement(line)), decimal('0'))
        .cmp(decimal(row.amount)) !== 0
    ) {
      explanation = 'Mapped ledger movements do not add up to the statement amount';
    } else {
      eligible = true;
      explanation = explicit
        ? candidates.length > 1
          ? 'Mapped ledger lines add up exactly'
          : 'Mapped reference and amount agree'
        : split
          ? 'Unique split deposit on the same date'
          : 'Unique exact amount on the same date';
    }
    return { row, candidates, eligible, explanation };
  });
  const uses = indexBy(
    suggestions.flatMap(({ candidates, row }) =>
      candidates.map((line) => ({ id: line.id, reference: row.reference })),
    ),
    (item) => item.id,
  );
  return suggestions.map((match) =>
    match.candidates.some((line) => (uses.get(line.id)?.length ?? 0) > 1)
      ? {
          ...match,
          eligible: false,
          explanation: 'A ledger line is also a candidate for another statement row',
        }
      : match,
  );
}

export function reconcileGateway(gateway: GatewayRow[], bank: BankRow[]) {
  const byBank = new Map(bank.map((row) => [row.reference, row]));
  const uses = indexBy(
    gateway.filter((row) => row.kind === 'payout'),
    (row) => row.bank_reference,
  );
  return Array.from(
    indexBy(gateway, (row) => row.payout_reference),
    ([reference, rows]) => {
      const payouts = rows.filter((row) => row.kind === 'payout');
      const breakdown = rows.filter((row) => row.kind !== 'payout');
      const payout = payouts[0];
      const statement = payout && byBank.get(payout.bank_reference);
      const sameCurrency = new Set(rows.map((row) => row.currency)).size === 1;
      const net = sameCurrency ? sum(breakdown.map((row) => row.amount)).toFixed() : null;
      let explanation: string;
      let eligible = false;
      if (!payout || payouts.length !== 1 || !breakdown.length)
        explanation = 'Provide one payout and its full movement breakdown';
      else if (net === null) explanation = 'The gateway batch mixes currencies';
      else if (!decimal(net).eq(decimal(payout.amount)))
        explanation = 'Capture, refund and fee net differs from payout';
      else if (!statement) explanation = 'Payout bank reference was not found in the statement';
      else if ((uses.get(statement.reference)?.length ?? 0) > 1)
        explanation = 'The bank reference is used by multiple payouts';
      else if (
        payout.currency !== statement.currency ||
        !decimal(payout.amount).eq(decimal(statement.amount))
      ) {
        explanation = 'Payout differs from the bank amount or currency';
      } else {
        eligible = true;
        explanation = 'Gateway breakdown agrees with the payout and bank deposit';
      }
      return { reference, rows, statement, net, eligible, explanation };
    },
  );
}
