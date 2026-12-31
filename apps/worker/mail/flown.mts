import { parseFinancialDecimal as dec, formatFixedDecimal as fixed } from '@erp/financial-math';
import type { FlightCommand, FlightRow, FlightStatement, FlightStatus } from '@erp/contracts';
import type { Store, Owner } from './store.mts';

type Amount = ReturnType<typeof dec>;
type Ticket = Pick<
  FlightRow,
  | 'line'
  | 'ticket'
  | 'travel'
  | 'pnr'
  | 'passenger'
  | 'sector'
  | 'airline'
  | 'source'
  | 'history'
  | 'gross'
> & { refunded: string };
type Sale = Pick<
  FlightRow,
  | 'sale'
  | 'number'
  | 'name'
  | 'phone'
  | 'issue'
  | 'due'
  | 'staff'
  | 'kind'
  | 'booking'
  | 'groupName'
  | 'refundCredit'
  | 'margin'
  | 'branch'
  | 'party'
  | 'paid'
  | 'balance'
> & { lines: Ticket[]; supplier: string | null };
interface Snapshot {
  currency: string;
  ledger: string | null;
  canVerify: boolean;
  outstanding: string;
  sales: Sale[];
}
function at<T>(list: T[], i: number) {
  const v = list[i];
  if (v === undefined) throw Error('Incomplete report');
  return v;
}
const zero = dec('0');
const total = (values: Amount[]) => values.reduce((a, b) => a.plus(b), zero);
const positive = (v: Amount) => (v.isPositive() ? v : zero);
const exact = (n: Amount) => fixed(n, 4);

// Allocate only inside one open item. Rounding cumulative amounts leaves the
// residual on the last eligible ticket, including when an item has fractions of a cent.
function apportion(value: Amount, weights: Amount[]) {
  const sum = total(weights);
  if (value.lt(zero) || value.gt(sum)) throw Error('Unreconciled allocation');
  let prior = zero,
    weight = zero;
  const scale = value.decimalPlaces() > 2 || weights.some((w) => w.decimalPlaces() > 2) ? 4 : 2;
  return weights.map((w) => {
    weight = weight.plus(w);
    const next = weight.eq(sum) ? value : dec(fixed(value.times(weight).dividedBy(sum), scale));
    const result = next.minus(prior);
    prior = next;
    return result;
  });
}
function classify(t: Ticket, day: string): FlightStatus {
  if (dec(t.refunded).gte(dec(t.gross))) return 'refunded';
  const h = t.history[0];
  if (h?.ticket === t.ticket && h.travel === t.travel && h.state !== 'unverified') return h.state;
  return t.travel < day ? 'review' : 'floating';
}
export function allocateFlight(data: Snapshot, asOf: string): FlightStatement {
  const rows: FlightRow[] = [];
  for (const sale of data.sales) {
    const { lines, supplier, ...head } = sale;
    const due = dec(head.balance);
    if (!lines.length) {
      if (due.gt(zero)) throw Error('Missing tickets');
      rows.push({
        ...head,
        line: 0,
        ticket: '',
        travel: '',
        pnr: '',
        passenger: 'Customer credit',
        airline: '',
        source: '',
        sector: '',
        gross: head.balance,
        status: 'credit',
        version: 0,
        history: [],
        applied: '0',
      });
      continue;
    }
    const gross = lines.map((x) => dec(x.gross));
    const returned = lines.map((x, i) =>
      dec(x.refunded).gt(at(gross, i)) ? at(gross, i) : dec(x.refunded),
    );
    const offset = total(gross).minus(dec(head.paid)).minus(due);
    const applied = apportion(offset, offset.gt(total(returned)) ? gross : returned);
    const open = gross.map((v, i) => v.minus(at(applied, i)));
    const weights = gross.map((v, i) => v.minus(at(returned, i)));
    const balances = apportion(
      due,
      total(weights).gte(due) && offset.lte(total(returned)) ? weights : open,
    );
    const exposure = positive(dec(supplier ?? '0').minus(dec(head.paid)));
    const funded = apportion(exposure.gt(due) ? due : exposure, balances);
    lines.forEach((ticket, i) => {
      const paid = at(open, i).minus(at(balances, i));
      if (paid.lt(zero)) throw Error('Review ticket allocations');
      rows.push({
        ...head,
        ...ticket,
        version: ticket.history.length,
        status: classify(ticket, asOf),
        paid: exact(paid),
        balance: exact(at(balances, i)),
        applied: exact(at(applied, i)),
        ...(supplier === null ? {} : { funded: exact(at(funded, i)) }),
      });
    });
  }
  if (!total(rows.map((r) => dec(r.balance))).eq(dec(data.outstanding)))
    throw Error('Receipt totals changed');
  return {
    rows,
    asOf,
    ledger: data.ledger ?? undefined,
    currency: data.currency,
    canVerify: data.canVerify,
    outstanding: data.outstanding,
  };
}
export async function flights(store: Store, o: Owner, cmd: FlightCommand, branch?: string) {
  const r = await store.client.query<{ v: Snapshot }>(
    'SELECT reporting.flown_statement($1::uuid,$2::uuid,$3,$4::date,$5::uuid,$6::jsonb) AS v',
    [
      o.tenant,
      o.company,
      o.subject,
      cmd.asOf,
      branch ?? null,
      cmd.confirm ? JSON.stringify(cmd.confirm) : null,
    ],
  );
  return allocateFlight(at(r.rows, 0).v, cmd.asOf);
}
