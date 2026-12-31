'use client';
import { useMemo, useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { creditIndex, creditLink, positive } from './credit-impact';
import { movementLabel, payoutNumber } from './credit-impact';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { allowsSection, type CreditRegister } from '@erp/contracts';
import { Banknote, ArrowRightLeft, Printer, Plus, RefreshCw, Coins } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { PageHeading, Panel, Failure, Notice } from '@/shared/ui';
import { DecimalInput } from '@/shared/decimal-input';
import { exact, accountingDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { SearchSelect } from '@/shared/search-select';
import { ticketPath, TicketFeedback, useTicketCommand } from './ticketing-data';
import './credits.css';

export const creditPath = ticketPath + '/credits';
type Entry = CreditRegister['events'][number];
interface Leg {
  accountId: string;
  method: string;
  amount: string;
  reference: string;
}
const initialLeg = (): Leg => ({ accountId: '', method: 'cash', amount: '', reference: '' });
export function moneyValue(v: string) {
  return dec(/^(0|[1-9]\d{0,15})(\.\d{1,4})?$/.test(v) ? v : '0');
}
const sum = (rows: { amount: string }[]) =>
  rows.reduce((v, l) => v.plus(moneyValue(l.amount)), dec('0'));
export const creditPlan = () => ({
  mode: 'keep',
  extraItem: '',
  extraAmount: '',
  rows: [initialLeg()],
  reason: 'Return excess payment',
});
export type ExcessPlan = ReturnType<typeof creditPlan>;
function CreditOrigins({
  entry,
  entries,
  base,
}: {
  entry: Entry;
  entries: Map<string, Entry>;
  base: string;
}) {
  return (
    <>
      {entry.unlinked && <strong>Source needs review</strong>}
      {entry.funding?.map((f) => {
        const s = entries.get(f.advanceId);
        if (!s) return null;
        return (
          <div className="credit-document" key={f.advanceId}>
            {s.source && (
              <WorkspaceLink className="text-link" href={base + '/ticketing/' + s.source}>
                {s.receipt}
              </WorkspaceLink>
            )}
            {s.voucherId ? (
              <WorkspaceLink className="text-link" href={base + '/ticketing/' + s.voucherId}>
                {s.voucherNumber}
              </WorkspaceLink>
            ) : (
              s.journal
            )}
            · {exact(f.amount)}
          </div>
        );
      })}
      {entry.restorePayoutId && (
        <div>Recovery of CPV-{entries.get(entry.restorePayoutId)?.journal}</div>
      )}
    </>
  );
}
export function useCredits(enabled = true) {
  const { caps, generation } = useCompany();
  const a = caps.sectionAccess;
  return useCompanyQuery<CreditRegister>(
    creditPath,
    {},
    enabled &&
      (!isBangladesh || companyRecords(generation)) &&
      caps.permissions.includes('accounting.ledger.read') &&
      (caps.permissions.includes('travel.ticketing.collect') ||
        caps.permissions.includes('accounting.journal.approve')) &&
      (!a ||
        (a.scope === 'company' &&
          a.privateFields.includes('customerBalance') &&
          allowsSection(a, '/ticketing/new-receipt'))),
    (data) => (data?.events.some((e) => e.waiting) ? 15000 : 30000),
  );
}
export function useCreditIndex(enabled = true) {
  const query = useCredits(enabled);
  const data = query.isError ? undefined : query.data;
  return useMemo(() => creditIndex(data), [data]);
}
export function CreditAmount({
  base,
  party,
  amount,
}: {
  base: string;
  party: string;
  amount?: string;
}) {
  if (!amount || !positive(amount)) return null;
  return (
    <WorkspaceLink className="credit-inline" href={creditLink(base, party)}>
      Credit · {exact(amount)} CR
    </WorkspaceLink>
  );
}
export function CreditActivity({
  base,
  partyId,
  day,
  from,
  to,
  cashOnly = false,
  accountId,
  collections,
}: {
  base: string;
  partyId?: string;
  day?: string;
  from?: string;
  to?: string;
  cashOnly?: boolean;
  accountId?: string;
  collections?: string;
}) {
  const { data, isError } = useCredits();
  const { company } = useCompany();
  if (isError || !data?.canManage) return null;
  const entries = new Map(data.events.map((e) => [e.id, e]));
  const byParty = new Map(data.parties.map((x) => [x.id, x.name]));
  const branches = new Map(data.branches.map((x) => [x.id, x.name]));
  const events = data.events.filter(
    (e) =>
      (!partyId || e.partyId === partyId) &&
      (!day || day === e.day) &&
      (!from || e.day >= from) &&
      (!to || e.day <= to) &&
      ['advance', 'pay', 'apply'].includes(e.kind),
  );
  const rows = events
    .map((e) => ({
      e,
      value: accountId
        ? sum(e.rows.filter((x) => x.method === 'bank' && x.accountId === accountId))
        : cashOnly
          ? sum(e.rows.filter((x) => x.method === 'cash'))
          : dec(e.amount),
    }))
    .filter((r) => r.value.gt(0));
  if (!rows.length) return null;
  const total = (kind: string) =>
    rows.reduce((v, r) => (r.e.kind === kind ? v.plus(r.value) : v), dec('0'));
  const gross = total('advance').plus(collections ?? '0');
  const paid = total('pay');
  return (
    <details className="panel credit-activity">
      <summary>
        {accountId
          ? 'Bank credit movements'
          : cashOnly
            ? 'Credit movements included in daily cash'
            : collections && from && to
              ? 'Collections · ' + accountingDay(from) + ' – ' + accountingDay(to)
              : 'Credit activity'}{' '}
        · {company.baseCurrency} · {collections ? 'Gross received' : 'Received'}{' '}
        {exact(gross.toFixed(4))}
        {!accountId && !cashOnly && ' · Applied ' + exact(total('apply').toFixed(4))} · Returned{' '}
        {exact(paid.toFixed(4))} · Net {exact(gross.minus(paid).toFixed(4))}
      </summary>
      <div className="table-region">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Branch</th>
              <th>Party</th>
              <th>Activity</th>
              <th>Receipt</th>
              <th>Voucher / journal</th>
              <th className="amount">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ e, value }) => (
              <tr key={e.id}>
                <td>{accountingDay(e.day)}</td>
                <td>{branches.get(e.branchId)}</td>
                <td>
                  <WorkspaceLink
                    className="text-link"
                    href={creditLink(base, e.partyId, e.branchId)}
                  >
                    {byParty.get(e.partyId)}
                  </WorkspaceLink>
                </td>
                <td>
                  {movementLabel(e)}
                  <CreditOrigins entry={e} entries={entries} base={base} />
                </td>
                <td>
                  {e.source ? (
                    <WorkspaceLink className="text-link" href={base + '/ticketing/' + e.source}>
                      {e.receipt}
                    </WorkspaceLink>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  <WorkspaceLink
                    className="text-link"
                    href={
                      creditLink(base, e.partyId, e.branchId) + '&event=' + e.id + '#credit-' + e.id
                    }
                  >
                    {payoutNumber(e) ?? e.journal}
                  </WorkspaceLink>
                </td>
                <td className="amount">
                  {e.kind === 'pay' && '−'}
                  {exact(value.toFixed(4))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
export function CreditBalances({ base }: { base: string }) {
  const { data, isError } = useCredits();
  const { company } = useCompany();
  if (isError || !data?.canManage || !data.balances.length) return null;
  const parties = new Map(data.parties.map((x) => [x.id, x]));
  const branches = new Map(data.branches.map((x) => [x.id, x.name]));
  return (
    <details className="panel credit-activity">
      <summary>
        Current customer &amp; agent credits · {company.baseCurrency}{' '}
        {exact(sum(data.balances.map((x) => ({ amount: x.available }))).toFixed(4))} available
      </summary>
      <div className="table-region">
        <table>
          <thead>
            <tr>
              <th>Party</th>
              <th>Branch</th>
              <th className="amount">Held</th>
              <th className="amount">Reserved</th>
              <th className="amount">Available</th>
            </tr>
          </thead>
          <tbody>
            {data.balances.map((x) => (
              <tr key={x.partyId + x.branchId}>
                <td>
                  <WorkspaceLink
                    className="text-link"
                    href={creditLink(base, x.partyId, x.branchId)}
                  >
                    {parties.get(x.partyId)?.name}
                  </WorkspaceLink>
                </td>
                <td>{branches.get(x.branchId)}</td>
                <td className="amount">{exact(x.held)}</td>
                <td className="amount">{exact(x.pending)}</td>
                <td className="amount">{exact(x.available)} CR</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
function Amount({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  return (
    <label>
      {label}
      <DecimalInput
        inputMode="decimal"
        value={value}
        onChange={(e) => {
          set(e.target.value);
        }}
      />
    </label>
  );
}
export function CreditNotice({
  base,
  partyId,
  asOf,
}: {
  base: string;
  partyId?: string;
  asOf?: string;
}) {
  const { company } = useCompany();
  const { data, isError } = useCredits();
  if (isError || !data) return null;
  const amounts = data.balances.filter((x) => !partyId || x.partyId === partyId);
  const pending = data.events.filter(
    (e) => e.waiting && (!partyId || e.partyId === partyId),
  ).length;
  const returned = data.events.find((e) => e.kind === 'pay' && (!partyId || e.partyId === partyId));
  if (!amounts.length && !pending && !returned) return null;
  const amount = amounts.reduce((v, x) => v.plus(x.available), dec('0'));
  const agents = new Set(data.parties.filter((p) => p.kind === 'agent').map((p) => p.id));
  const agentAmount = amounts.reduce(
    (v, x) => (agents.has(x.partyId) ? v.plus(x.available) : v),
    dec('0'),
  );
  const reserved = amounts.reduce((v, x) => v.plus(x.pending), dec('0'));
  const aged = amounts.filter(
    (x) => Date.parse(data.today) - Date.parse(x.since) >= 30 * 86400000,
  ).length;
  return (
    <WorkspaceLink
      className="credit-notice"
      href={base + '/credits' + (partyId ? '?party=' + partyId : '')}
    >
      <Coins size={17} />
      {asOf ? 'Current credit' : 'Customer & agent credits'} · {company.baseCurrency}{' '}
      {exact(amount.toFixed(4))} available
      {!partyId &&
        data.canManage &&
        ' · Customers ' +
          exact(amount.minus(agentAmount).toFixed(4)) +
          ' · Agents ' +
          exact(agentAmount.toFixed(4))}
      {reserved.gt(0) && ' · ' + exact(reserved.toFixed(4)) + ' reserved'}
      {returned &&
        ' · Last payout ' + exact(returned.amount) + ' on ' + accountingDay(returned.day)}
      {pending > 0 && ' · ' + String(pending) + ' pending return' + (pending === 1 ? '' : 's')}
      {aged > 0 && ' · ' + String(aged) + ' open 30+ days'} →
    </WorkspaceLink>
  );
}
function MoneyRows({
  data,
  rows,
  set,
  returning = true,
}: {
  data: CreditRegister;
  rows: Leg[];
  set: (rows: Leg[]) => void;
  returning?: boolean;
}) {
  return (
    <div className="credit-lines">
      {rows.map((row, i) => {
        const patch = (next: Partial<Leg>) => {
          set(rows.map((x, n) => (n === i ? { ...x, ...next } : x)));
        };
        return (
          <div className="credit-grid" key={i}>
            <label>
              {returning ? 'Return from' : 'Receive into'}
              <select
                required
                value={row.accountId}
                onChange={(e) => {
                  patch({
                    accountId: e.target.value,
                    method: data.accounts.find((x) => x.id === e.target.value)?.method ?? 'cash',
                  });
                }}
              >
                <option value="">Choose cash or bank</option>
                {data.accounts.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.method === 'cash' ? 'Cash' : 'Bank'} · {x.name}
                  </option>
                ))}
              </select>
            </label>
            <Amount
              label={returning ? 'Return amount' : 'Advance amount'}
              value={row.amount}
              set={(amount) => {
                patch({ amount });
              }}
            />
            <label>
              {row.method === 'bank' ? 'Bank reference' : 'Cash reference'}
              <input
                maxLength={120}
                required={returning || row.method === 'bank'}
                value={row.reference}
                onChange={(e) => {
                  patch({ reference: e.target.value });
                }}
              />
            </label>
            {i > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  set(rows.filter((_, n) => n !== i));
                }}
              >
                Remove
              </Button>
            )}
          </div>
        );
      })}
      <div className="actions">
        <Button
          type="button"
          variant="outline"
          disabled={rows.length >= 8}
          onClick={() => {
            set([...rows, initialLeg()]);
          }}
        >
          <Plus size={15} />
          Split cash / bank
        </Button>
        <strong>{exact(sum(rows).toFixed(4))}</strong>
      </div>
    </div>
  );
}
export function excessUse(plan: ExcessPlan) {
  const apply = ['apply', 'split'].includes(plan.mode),
    pay = ['return', 'split'].includes(plan.mode);
  return {
    amount: (apply ? moneyValue(plan.extraAmount) : dec('0')).plus(pay ? sum(plan.rows) : '0'),
    values: {
      ...(apply && { extraItem: plan.extraItem, extraAmount: plan.extraAmount }),
      ...(pay && { payout: { reason: plan.reason, rows: plan.rows } }),
    },
  };
}
export function ExcessChoice({
  data,
  item,
  plan,
  set,
  extra,
}: {
  data?: CreditRegister;
  item: string;
  plan: ExcessPlan;
  set: (s: ExcessPlan) => void;
  extra: string;
}) {
  const sale = data?.open.find((s) => s.id === item);
  if (!data || !sale) return <Notice title="Refresh to check advance eligibility" tone="warning" />;
  const other = data.open.filter(
    (s) => s.branchId === sale.branchId && s.partyId === sale.partyId && s.id !== item,
  );
  const remain = dec(extra).minus(excessUse(plan).amount);
  const patch = (change: Partial<ExcessPlan>) => {
    set({ ...plan, ...change });
  };
  const ready =
    data.parties.find((x) => x.id === sale.partyId)?.kind === 'agent'
      ? data.agentReady
      : data.customerReady;
  if (!ready)
    return (
      <Notice title="Map the advance liability in Report Settings before saving." tone="warning" />
    );
  return (
    <div className="credit-box stack">
      <div className="credit-grid">
        <label>
          Extra payment
          <select
            value={plan.mode}
            onChange={(e) => {
              patch({ mode: e.target.value });
            }}
          >
            <option value="keep">Keep as credit</option>
            {other.length > 0 && <option value="apply">Apply to another receipt</option>}
            {data.canPay && <option value="return">Request return</option>}
            {data.canPay && other.length > 0 && <option value="split">Apply and return</option>}
          </select>
        </label>
        {['apply', 'split'].includes(plan.mode) && (
          <>
            <label>
              Other receipt
              <select
                required
                value={plan.extraItem}
                onChange={(e) => {
                  patch({ extraItem: e.target.value });
                }}
              >
                <option value="">Select receipt</option>
                {other.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.number} · {exact(s.due)}
                  </option>
                ))}
              </select>
            </label>
            <Amount
              label="Apply amount"
              value={plan.extraAmount}
              set={(extraAmount) => {
                patch({ extraAmount });
              }}
            />
          </>
        )}
      </div>
      {['return', 'split'].includes(plan.mode) && (
        <>
          <MoneyRows
            data={data}
            rows={plan.rows}
            set={(rows) => {
              patch({ rows });
            }}
          />
          <small>Return funds after independent approval in Customer &amp; Agent Credits.</small>
        </>
      )}
      <strong>
        {remain.lt(0)
          ? 'Exceeds the extra payment'
          : 'Keep as credit · ' + exact(remain.toFixed(4))}
      </strong>
    </div>
  );
}
export function PartyCredits({ base }: { base: string }) {
  const q = useSearchParams();
  return <CreditWorkspace base={base} key={q.toString()} query={q} />;
}
function CreditWorkspace({ base, query }: { base: string; query: Pick<URLSearchParams, 'get'> }) {
  const payMode = query.get('pay');
  const returning = payMode === 'agent' || payMode === 'customer';
  const advanceEntry = query.get('receive') === 'advance';
  const approvalMode = useApprovalInbox().data?.mode;
  const { company, dirty } = useCompany(),
    list = useCredits(),
    data = list.data;
  const cmd = useTicketCommand('credit-register');
  const [filter, search] = useState('');
  const [party, select] = useState(query.get('party') ?? '');
  const [branch, choose] = useState(query.get('branch') ?? '');
  const [mode, show] = useState(
    advanceEntry
      ? 'advance'
      : query.get('action') === 'apply'
        ? 'apply'
        : returning || query.get('action') === 'request'
          ? 'request'
          : '',
  );
  const [rows, set] = useState([initialLeg()]);
  const [reason, note] = useState('');
  useEffect(() => {
    if (!advanceEntry) return;
    dirty(Boolean(party || reason || rows.some((x) => x.accountId || x.amount || x.reference)));
    return () => {
      dirty(false);
    };
  }, [advanceEntry, dirty, party, reason, rows]);
  const [target, pick] = useState(query.get('target') ?? '');
  const [amount, change] = useState('');
  const [message, notice] = useState('');
  const [approvalId, showApproval] = useState<string>();
  const [slip, print] = useState<Entry>();
  const [origin, setOrigin] = useState(query.get('origin') ?? '');
  const [restore, correct] = useState<Entry>();
  const dialog = useRef<HTMLDialogElement>(null);
  const focus = query.get('event');
  const visible = !!data;
  useEffect(() => {
    if (focus && visible)
      document.getElementById('credit-' + focus)?.scrollIntoView({ block: 'center' });
  }, [focus, visible]);
  useEffect(() => {
    if (restore) dialog.current?.showModal();
  }, [restore]);
  const currency = company.baseCurrency;
  if (list.error) return <Failure error={list.error} />;
  if (!data)
    return <Notice title={list.isLoading ? 'Loading credits…' : 'Credit register unavailable'} />;
  const parties = new Map(data.parties.map((x) => [x.id, x]));
  const branches = new Map(data.branches.map((x) => [x.id, x.name]));
  const eligible = data.balances.filter((x) => x.partyId === party);
  const selected =
    [branch, eligible.length === 1 ? eligible[0]?.branchId : undefined, data.branches[0]?.id].find(
      Boolean,
    ) ?? '';
  const position = eligible.find((x) => x.branchId === selected);
  const open = data.open.filter((x) => x.partyId === party && x.branchId === selected);
  const entries = new Map(data.events.map((e) => [e.id, e]));
  const recovered = new Set(data.events.map((e) => e.restorePayoutId));
  const lots = data.events
    .filter(
      (e) =>
        e.kind === 'advance' &&
        e.partyId === party &&
        e.branchId === selected &&
        positive(e.remaining),
    )
    .reverse();
  const collection = origin ? lots.filter((e) => e.id === origin) : lots;
  const available = origin ? (collection[0]?.remaining ?? '0') : (position?.available ?? '0');
  let rest = mode === 'apply' ? moneyValue(amount) : sum(rows);
  const funding = collection.flatMap((e) => {
    if (!rest.gt(0)) return [];
    const capacity = dec(e.remaining ?? '0');
    const portion = rest.lte(capacity) ? rest : capacity;
    rest = rest.minus(portion);
    return [{ advanceId: e.id, amount: portion.toFixed(4) }];
  });
  const unclear =
    rest.gt(0) && !origin && dec(available).gte(mode === 'apply' ? moneyValue(amount) : sum(rows));
  const summarize = (kind?: string) =>
    data.balances
      .reduce(
        (v, x) => (!kind || parties.get(x.partyId)?.kind === kind ? v.plus(x.available) : v),
        dec('0'),
      )
      .toFixed(4);
  const partyName = (id: string) => parties.get(id)?.name ?? '';
  const matching = (id: string) =>
    (!returning || (parties.get(id)?.kind === 'agent') === (payMode === 'agent')) &&
    [partyName(id), parties.get(id)?.code]
      .join(' ')
      .toLowerCase()
      .includes(filter.toLowerCase().trim());
  function start(action: string, id = '', branchId = '') {
    show(action);
    setOrigin('');
    correct(undefined);
    select(id);
    choose(branchId);
    pick('');
    change('');
    set([initialLeg()]);
    note('');
    notice('');
    showApproval(undefined);
  }
  async function save(action: string, payload: object) {
    const result = await cmd.run('credit-' + action, creditPath, { action, ...payload });
    if (result) {
      if (advanceEntry) start('advance');
      else start('', party, selected);
      correct(undefined);
      showApproval(result.approvalRequestId);
      notice(
        'approvalRequestId' in result
          ? 'Sent to Approvals. Credit balances will update after final approval.'
          : ((
              {
                advance: 'Advance posted',
                apply: 'Credit applied',
                request: 'Return reserved for review',
                approve: 'Approval recorded',
                reject: 'Return declined',
                withdraw: 'Reservation released',
                pay: 'Return posted',
              } as Record<string, string>
            )[action] ?? 'Saved'),
      );
      await list.refetch();
    }
  }
  function decide(e: Entry, action: string) {
    if (
      !window.confirm(
        (action === 'pay'
          ? 'Confirm funds have been returned and post'
          : action.charAt(0).toUpperCase() + action.slice(1)) +
          ' · ' +
          partyName(e.partyId) +
          ' · ' +
          currency +
          ' ' +
          exact(e.amount) +
          '?',
      )
    )
      return;
    void save(action, { requestId: e.id, version: e.version });
  }
  const pending = data.events.filter((e) => e.waiting);
  const ready =
    party && parties.get(party)?.kind === 'agent' ? data.agentReady : data.customerReady;
  const validLegs = rows.every(
    (x) =>
      x.accountId &&
      moneyValue(x.amount).gt(0) &&
      ((mode === 'advance' && x.method === 'cash') || x.reference.trim()),
  );
  const valid = !!(
    data.canManage &&
    (mode === 'advance' || ((!unclear || !lots.length) && funding.length <= 100)) &&
    parties.has(party) &&
    branches.has(selected) &&
    (mode !== 'request' || data.canPay) &&
    party &&
    selected &&
    ready &&
    (mode === 'apply'
      ? target &&
        moneyValue(amount).gt(0) &&
        moneyValue(amount).lte(available) &&
        moneyValue(amount).lte(open.find((x) => x.id === target)?.due ?? '0')
      : reason.trim() && validLegs && (mode === 'advance' || sum(rows).lte(available)))
  );
  const evidence = (e: Entry) => (
    <>
      {e.rows.map((x, i) => (
        <div key={i}>
          {x.method === 'bank' ? 'Bank' : 'Cash'} · {x.account} · {exact(x.amount)} {x.reference}
        </div>
      ))}
      {e.reason && <small>{e.reason}</small>}
      <CreditOrigins entry={e} entries={entries} base={base} />
    </>
  );
  const history = data.events.filter(
    (e) =>
      (!party || e.partyId === party) && matching(e.partyId) && (!branch || e.branchId === branch),
  );
  return (
    <div className={'stack credit-page' + (advanceEntry ? ' money-advance' : '')}>
      {advanceEntry && !data.canManage && (
        <Notice title="Advance posting is unavailable for this user" tone="warning" />
      )}
      {!advanceEntry && !payMode && (
        <PageHeading
          title="Customer & Agent Credits"
          subtitle={company.legalName + ' · ' + currency}
          actions={
            <>
              <Button variant="outline" onClick={() => void list.refetch()}>
                <RefreshCw size={15} />
                Refresh
              </Button>
              {data.canManage && (
                <Button
                  onClick={() => {
                    start('advance');
                  }}
                >
                  <Plus size={16} />
                  New advance
                </Button>
              )}
            </>
          }
        />
      )}
      <TicketFeedback command={cmd} recover={() => void list.refetch()} />
      {message && (
        <Notice title={message}>
          {approvalId && (
            <WorkspaceLink className="text-link" href={base + '/approvals/' + approvalId}>
              View approval request
            </WorkspaceLink>
          )}
        </Notice>
      )}
      {data.canManage && (
        <>
          <div className="credit-stats">
            {[
              ['Available credit', summarize()],
              ['Customers', summarize('direct')],
              ['Agents', summarize('agent')],
              ['Pending returns', sum(pending).toFixed(4)],
            ].map(([name, value]) => (
              <div key={name}>
                <span>{name}</span>
                <strong>
                  {currency} {exact(value ?? '0')}
                </strong>
              </div>
            ))}
          </div>
          {(!data.customerReady || !data.agentReady) && (
            <Notice title="Advance setup" tone="warning">
              Map{' '}
              {[!data.customerReady && 'Customer advances', !data.agentReady && 'Agent credits']
                .filter(Boolean)
                .join(' and ')}{' '}
              to dedicated liability control accounts in{' '}
              <WorkspaceLink href={base + '/report-settings'}>Report Settings</WorkspaceLink>.
            </Notice>
          )}
          {returning && !data.canPay && <Notice title="Credit returns require payment access." />}
          {mode && (mode !== 'request' || data.canPay) && (
            <Panel
              title={
                mode === 'advance'
                  ? 'New advance'
                  : mode === 'apply'
                    ? 'Apply to receipt'
                    : 'Request return'
              }
              aside={
                !advanceEntry && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      start('');
                    }}
                  >
                    Close
                  </Button>
                )
              }
            >
              <form
                className="stack credit-body"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!valid) return;
                  const owner = { partyId: party, branchId: selected };
                  void save(mode, {
                    ...owner,
                    ...(mode !== 'advance' && funding.length && !unclear ? { funding } : {}),
                    ...(mode === 'apply'
                      ? { itemId: target, amount }
                      : mode === 'request'
                        ? { rows, reason }
                        : {
                            payments: rows.map((x) => ({
                              ...x,
                              reference: x.reference.trim() || undefined,
                              currency,
                              valueDate: data.today,
                            })),
                            reason,
                          }),
                  });
                }}
              >
                <div className="credit-grid">
                  {advanceEntry ? (
                    <SearchSelect
                      label="Customer or agent"
                      required
                      value={party}
                      placeholder="Find a customer or agent"
                      searchHint="Name or code"
                      options={data.parties
                        .filter((p) => !returning || (p.kind === 'agent') === (payMode === 'agent'))
                        .map((p) => ({
                          id: p.id,
                          label: p.name + ' · ' + p.code,
                          detail: p.kind === 'agent' ? 'Agent' : 'Customer',
                        }))}
                      onSelect={(value) => {
                        if (value !== party) start(mode, value);
                      }}
                    />
                  ) : (
                    <label>
                      Customer or agent
                      <select
                        required
                        value={party}
                        onChange={(e) => {
                          start(mode, e.target.value);
                        }}
                      >
                        <option value="">Select customer or agent</option>
                        {data.parties
                          .filter(
                            (p) => !returning || (p.kind === 'agent') === (payMode === 'agent'),
                          )
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} · {p.kind === 'agent' ? 'Agent' : 'Customer'} · {p.code}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Branch
                    <select
                      value={selected}
                      onChange={(e) => {
                        start(mode, party, e.target.value);
                      }}
                    >
                      {data.branches.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {mode !== 'advance' && lots.length > 0 && (
                    <label>
                      Credit source
                      <select
                        value={origin}
                        onChange={(e) => {
                          setOrigin(e.target.value);
                        }}
                      >
                        <option value="">Available advances · oldest first</option>
                        {lots.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.receipt ?? 'On account'} · {a.voucherNumber ?? a.journal} ·{' '}
                            {exact(a.remaining ?? '0')}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <strong>Available · {exact(available)}</strong>
                </div>
                {mode !== 'advance' &&
                  (unclear ? (
                    <span role="alert">
                      {!lots.length
                        ? 'Unmatched historical balance · account level only'
                        : 'Select a specific advance. Unmatched funds require separate review.'}
                    </span>
                  ) : (
                    funding.length > 0 && (
                      <small>
                        {funding
                          .map(
                            (f) =>
                              (entries.get(f.advanceId)?.voucherNumber ??
                                entries.get(f.advanceId)?.journal ??
                                'Source unavailable') +
                              ' · ' +
                              exact(f.amount),
                          )
                          .join(' + ')}
                      </small>
                    )
                  ))}
                {mode === 'apply' ? (
                  <div className="credit-grid">
                    <label>
                      Open receipt
                      <select
                        required
                        value={target}
                        onChange={(e) => {
                          pick(e.target.value);
                        }}
                      >
                        <option value="">Choose an open receipt</option>
                        {open.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.number} · Due {exact(x.due)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Amount label="Apply amount" value={amount} set={change} />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!target}
                      onClick={() => {
                        const due = open.find((x) => x.id === target)?.due ?? '0';
                        change(dec(due).lte(available) ? due : available);
                      }}
                    >
                      Use available
                    </Button>
                  </div>
                ) : (
                  <>
                    <MoneyRows data={data} rows={rows} set={set} returning={mode === 'request'} />
                    <label>
                      Reason or payment note
                      <input
                        value={reason}
                        onChange={(e) => {
                          note(e.target.value);
                        }}
                        maxLength={300}
                        required
                      />
                    </label>
                  </>
                )}
                {mode === 'request' && (
                  <small>
                    Funds are reserved for independent approval. Record the payout here after
                    approval.
                  </small>
                )}
                {party &&
                  mode !== 'advance' &&
                  (mode === 'apply' ? moneyValue(amount) : sum(rows)).gt(available) && (
                    <span role="alert">Amount exceeds available credit.</span>
                  )}
                <div>
                  {advanceEntry && (
                    <strong>
                      Receiving now · {currency} {exact(sum(rows).toFixed(4))}{' '}
                    </strong>
                  )}
                  <Button disabled={!valid || cmd.working} type="submit">
                    {(approvalMode === 'strict' || approvalMode === 'custom') &&
                    (mode === 'advance' || mode === 'apply')
                      ? approvalMode === 'strict'
                        ? 'Submit for approval'
                        : 'Submit'
                      : mode === 'advance'
                        ? 'Post advance'
                        : mode === 'apply'
                          ? 'Apply credit'
                          : 'Submit return'}
                  </Button>
                </div>
              </form>
            </Panel>
          )}
        </>
      )}
      {pending.length > 0 && (
        <Panel title="Pending returns">
          <div className="credit-body stack">
            {pending.map((e) => (
              <div className="credit-review" key={e.id}>
                <div>
                  <strong>
                    {partyName(e.partyId)} · {exact(e.amount)}
                  </strong>
                  <div>
                    {branches.get(e.branchId)} · {accountingDay(e.day)} · {e.staff}
                  </div>
                  {evidence(e)}
                </div>
                <div className="actions">
                  {e.canReview ? (
                    <>
                      <Button
                        disabled={cmd.working}
                        onClick={() => {
                          decide(e, 'approve');
                        }}
                      >
                        Approve return
                      </Button>
                      <Button
                        variant="outline"
                        disabled={cmd.working}
                        onClick={() => {
                          decide(e, 'reject');
                        }}
                      >
                        Decline
                      </Button>
                    </>
                  ) : e.canExecute ? (
                    <Button
                      disabled={cmd.working}
                      onClick={() => {
                        decide(e, 'pay');
                      }}
                    >
                      Record payout
                    </Button>
                  ) : (
                    <strong>
                      {e.day === data.today
                        ? 'Awaiting approval'
                        : 'Expired · withdraw and resubmit'}
                    </strong>
                  )}
                  {e.canWithdraw && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        decide(e, 'withdraw');
                      }}
                    >
                      Withdraw
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}
      {data.canManage && (
        <Panel
          title="Credit balances"
          aside={
            <input
              type="search"
              aria-label="Find credits"
              placeholder="Search name or code"
              value={filter}
              onChange={(e) => {
                search(e.target.value);
              }}
            />
          }
        >
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Customer / agent</th>
                  <th>Branch</th>
                  <th>Since</th>
                  <th className="amount">Held</th>
                  <th className="amount">Reserved</th>
                  <th className="amount">Available</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.balances
                  .filter((x) => matching(x.partyId))
                  .map((x) => (
                    <tr key={x.partyId + x.branchId}>
                      <td>
                        <strong>{partyName(x.partyId)}</strong>
                        <br />
                        {parties.get(x.partyId)?.kind === 'agent' ? 'Agent' : 'Customer'}
                      </td>
                      <td>{branches.get(x.branchId)}</td>
                      <td>{accountingDay(x.since)}</td>
                      {[x.held, x.pending, x.available].map((v, i) => (
                        <td className="amount" key={i}>
                          {exact(v)}
                        </td>
                      ))}
                      <td>
                        <div className="actions">
                          <Button
                            variant="outline"
                            onClick={() => {
                              start('', x.partyId, x.branchId);
                            }}
                          >
                            History
                          </Button>
                          <Button
                            variant="outline"
                            disabled={
                              !dec(x.available).gt(0) ||
                              !data.open.some(
                                (s) => s.partyId === x.partyId && s.branchId === x.branchId,
                              )
                            }
                            onClick={() => {
                              start('apply', x.partyId, x.branchId);
                            }}
                          >
                            <ArrowRightLeft size={14} />
                            Apply
                          </Button>
                          {data.canPay && (
                            <Button
                              variant="outline"
                              disabled={!dec(x.available).gt(0)}
                              onClick={() => {
                                start('request', x.partyId, x.branchId);
                              }}
                            >
                              <Banknote size={14} />
                              Return
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!data.balances.some((x) => matching(x.partyId)) && (
            <div className="credit-body">No open credits</div>
          )}
        </Panel>
      )}
      <Panel
        title={party ? 'History · ' + partyName(party) : 'Credit history'}
        aside={
          party ? (
            <Button
              variant="outline"
              onClick={() => {
                start('');
              }}
            >
              All parties
            </Button>
          ) : undefined
        }
      >
        <div className="table-region">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Party</th>
                <th>Activity</th>
                <th>Evidence</th>
                <th>Staff</th>
                <th>Journal</th>
                <th className="amount">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((e) => (
                <tr key={e.id} id={'credit-' + e.id}>
                  <td>{accountingDay(e.day)}</td>
                  <td>
                    {partyName(e.partyId)}
                    <br />
                    {branches.get(e.branchId)}
                  </td>
                  <td>
                    {movementLabel(e)}
                    {payoutNumber(e) && <strong> · {payoutNumber(e)}</strong>}
                    {e.voucherId && e.voucherNumber && (
                      <div>
                        <WorkspaceLink href={base + '/ticketing/' + e.voucherId}>
                          {e.voucherNumber}
                        </WorkspaceLink>
                      </div>
                    )}
                    <br />
                    {e.source && (
                      <WorkspaceLink href={base + '/ticketing/' + e.source}>
                        {e.receipt}
                      </WorkspaceLink>
                    )}
                  </td>
                  <td>{evidence(e)}</td>
                  <td>{e.staff}</td>
                  <td>
                    {e.journalId ? (
                      <WorkspaceLink className="text-link" href={base + '/posted/' + e.journalId}>
                        {e.journal}
                      </WorkspaceLink>
                    ) : (
                      (e.journal ?? '—')
                    )}
                  </td>
                  <td className="amount">{exact(e.amount)}</td>
                  <td>
                    {e.kind === 'pay' &&
                      data.canPay &&
                      (recovered.has(e.id) ? (
                        <strong>Recovered</strong>
                      ) : (
                        <Button
                          variant="outline"
                          onClick={() => {
                            correct(e);
                          }}
                        >
                          Record recovery
                        </Button>
                      ))}
                    {e.journal && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          print(e);
                          requestAnimationFrame(() => {
                            window.print();
                          });
                        }}
                      >
                        <Printer size={14} />
                        Print
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!history.length && <div className="credit-body">No activity</div>}
      </Panel>
      {restore && data.canPay && !recovered.has(restore.id) && (
        <dialog
          ref={dialog}
          onClose={() => {
            correct(undefined);
          }}
          className="credit-recovery"
          aria-label="Recover payout"
        >
          <form
            className="stack credit-body"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              const textField = (key: string) => {
                const value = fields.get(key);
                return typeof value === 'string' ? value.trim() : '';
              };
              const reason = textField('note');
              const payments = restore.rows.map((r, i) => ({
                accountId: r.accountId,
                method: r.method,
                currency,
                amount: r.amount,
                valueDate: data.today,
                reference: textField('proof' + String(i)),
              }));
              if (
                !reason ||
                payments.some((r) => !r.reference) ||
                cmd.working ||
                !window.confirm(
                  'Confirm all funds are back in the original accounts and post one linked recovery?',
                )
              )
                return;
              void save('advance', {
                partyId: restore.partyId,
                branchId: restore.branchId,
                restorePayoutId: restore.id,
                reason,
                payments,
              });
              dialog.current?.close();
            }}
          >
            <strong>
              Recover {payoutNumber(restore)} · {currency} {exact(restore.amount)}
            </strong>
            <span>
              {partyName(restore.partyId)} · Record only funds received back. The original payout
              stays posted.
            </span>
            {restore.rows.map((r, i) => (
              <label key={i}>
                {r.account} · {exact(r.amount)} · Recovery reference
                <input required maxLength={120} name={'proof' + String(i)} />
              </label>
            ))}
            <label>
              Recovery reason
              <input required maxLength={300} name="note" />
            </label>
            <div className="actions">
              <Button type="button" variant="outline" onClick={() => dialog.current?.close()}>
                Cancel
              </Button>
              <Button type="submit" disabled={cmd.working}>
                Post recovery
              </Button>
            </div>
          </form>
        </dialog>
      )}
      {slip && (
        <article className="credit-slip">
          <h1>{company.legalName}</h1>
          <h2>
            {slip.kind === 'pay'
              ? 'Credit payment voucher · ' + (payoutNumber(slip) ?? slip.journal ?? '—')
              : movementLabel(slip)}
          </h2>
          <p>
            {accountingDay(slip.day)} · {slip.journal} · {slip.receipt}
          </p>
          <p>
            {partyName(slip.partyId)} · {branches.get(slip.branchId)}
          </p>
          <h2>
            {currency} {exact(slip.amount)}
          </h2>
          {evidence(slip)}
          <p>Recorded by {slip.staff}</p>
        </article>
      )}
    </div>
  );
}
