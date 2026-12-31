'use client';
import { TicketSourcing, useSourcingAccess, SourcingShortcut } from './ticket-sourcing';
import { useSearchParams } from 'next/navigation';
import { TransactionBadge } from '@/shared/transaction-badge';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { useRef, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Phone,
  FilePlus2,
  Mail,
  Printer,
  Pencil,
  Wallet,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  controlCommandSchema,
  type AgentCentreData,
  type TicketParty,
  type ControlResult,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay, exact, visibleAmount } from '@/shared/format';
import { PageHeading, Panel, Failure, Notice } from '@/shared/ui';
import { DecimalInput } from '@/shared/decimal-input';
import WorkspaceLink from '@/shared/workspace-link';
import { allowed, aging } from '../business-controls/model';
import { Detail } from '../business-controls/controls';
import { PartyStatement } from '../reports/travel-statements';
import { canSettle } from '../receive-money/options';
import { useCredits, CreditActivity, CreditNotice } from './party-credits';
import { creditLink, positive } from './credit-impact';
import { agentStatus, safePhone, utilization } from './agent-model';
import { controlName } from './party-account';
import { companyRecords, isBangladesh } from '@/shared/edition';
import './agent-centre.css';
const path = 'business/controls/collections';
const sections = {
  overview: 'Overview',
  sales: 'Sales',
  sourcing: 'Ticket Sourcing',
  collections: 'Collections',
  due: 'Outstanding',
  credits: 'Credits & Advances',
  changes: 'Refunds & Reissues',
  statement: 'Statement',
  follow: 'Follow-ups',
  history: 'Activity History',
} as const;
type Tab = keyof typeof sections;
const keys = Object.keys(sections) as Tab[];
const modes = ['overview', 'sales', 'collections', 'changes', 'history'];
const ruleNames = {
  open: 'Normal terms',
  overdue: 'Hold when overdue',
  suspended: 'Suspend new sales',
};
export function AgentCentre({
  base,
  party: p,
  synthetic,
  edit,
  advance,
  back,
}: {
  base: string;
  party: TicketParty;
  synthetic: boolean;
  edit?: (() => void) | undefined;
  advance: () => void;
  back: string;
}) {
  const { company, caps, generation, scope, refreshAfterChange } = useCompany();
  const canSource = useSourcingAccess();
  const sourceTab = useSearchParams().get('section') === 'sourcing' && canSource;
  const [tab, switchTab] = useState<Tab>(sourceTab ? 'sourcing' : 'overview');
  const [page, turn] = useState(0);
  const [selected, pick] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState('');
  const [error, fail] = useState<unknown>();
  const pending = useRef(false);
  const has = (perm: string) => caps.permissions.includes(perm);
  const view = (section: string) => allowsSection(caps.sectionAccess, section, 'view');
  const companyView = allowed(caps, 'collections') && (!isBangladesh || companyRecords(generation));
  const create =
    p.active &&
    has('travel.ticketing.draft') &&
    has('travel.ticketing.cost') &&
    allowsSection(caps.sectionAccess, '/ticketing', 'create');
  const collect = canSettle(caps.permissions, caps.sectionAccess, false);
  const reports = has('travel.reporting.read') && view('/agent-statement');
  const credits = useCredits();
  const money = !credits.isError && credits.data?.canManage ? credits.data : undefined;
  const advanceAllowed =
    money && collect && has('accounting.journal.create') && has('accounting.journal.post');
  const query = useCompanyQuery<AgentCentreData>(
    path,
    { agent: p.id, activity: modes.includes(tab) ? tab : 'overview', page: String(page) },
    companyView,
  );
  const data = query.data?.agent === p.id && !query.error ? query.data : undefined;
  const tasks = useCompanyQuery<ControlResult>(
    path,
    {},
    companyView && (tab === 'due' || tab === 'follow' || tab === 'overview'),
  );
  const register = tasks.data?.area === 'collections' && !tasks.error ? tasks.data : undefined;
  const dues = register?.rows.filter((x) => x.party === p.id) ?? [];
  const focus = dues.find((x) => x.id === selected) ?? dues[0];
  const balances = money?.balances.filter((x) => x.partyId === p.id) ?? [];
  const phone = safePhone(p.phone);
  const ratio = utilization(p);
  const agentQuery = 'customerId=' + p.id + '&agentCode=' + encodeURIComponent(p.code);
  const receive = base + '/ticketing/new-receipt?receive=agent&' + agentQuery;
  const newAdvance = base + '/credits?receive=advance&party=' + p.id;
  const status = agentStatus(p);
  const settled = money
    ? balances.reduce((a, b) => a.plus(b.available), decimal('0')).toFixed()
    : null;
  const stats = [
    ['Ticket sales', data?.sales],
    ['Received · vouchers', data?.received],
    ['Outstanding', p.outstanding],
    ['Overdue', p.overdue],
    ['Credit limit', p.creditLimit],
    ['Available limit', p.availableCredit],
    ['Advance available', settled],
    ...(typeof data?.profit === 'string' ? [['Ticket profit', data.profit]] : []),
  ] as const;
  const go = (key: Tab) => {
    switchTab(key);
    turn(0);
    notify('');
    fail(undefined);
  };
  async function save(input: unknown) {
    if (pending.current) return;
    const parsed = controlCommandSchema.safeParse(input);
    if (!parsed.success) {
      notify(
        'Check the amount and date. Add a reason of at least three characters for credit controls.',
      );
      return;
    }
    pending.current = true;
    setBusy(true);
    notify('');
    fail(undefined);
    try {
      await erp(generation, path, scope, {}, { method: 'POST', body: parsed.data });
      await refreshAfterChange(path);
      notify('Saved');
    } catch (e) {
      fail(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const statement = base + '/agent-statement?agentId=' + p.id;
  const visible = keys.filter((x) =>
    x === 'sourcing'
      ? canSource
      : x === 'overview' || (x === 'statement' ? reports : x === 'credits' ? !!money : companyView),
  );
  return (
    <div className="agent-centre stack">
      <WorkspaceLink className="text-link agent-back" href={back}>
        <ArrowLeft size={14} /> All agents
      </WorkspaceLink>
      <PageHeading
        icon={<Building2 size={22} />}
        title={p.name}
        subtitle={[
          p.code,
          String(p.termsDays) + ' days',
          company.baseCurrency,
          company.legalName,
        ].join(' · ')}
        actions={
          <>
            {edit && (
              <Button variant="outline" onClick={edit}>
                <Pencil size={14} />
                Edit Agent
              </Button>
            )}
            {create && (
              <Button variant="outline" asChild>
                <WorkspaceLink href={base + '/ticketing/new-sale?' + agentQuery}>
                  <FilePlus2 size={15} />
                  New Receipt
                </WorkspaceLink>
              </Button>
            )}
            {advanceAllowed && (
              <Button variant="outline" asChild>
                <WorkspaceLink href={newAdvance}>Receive Advance</WorkspaceLink>
              </Button>
            )}
            {reports && (
              <Button variant="outline" asChild>
                <WorkspaceLink href={statement}>
                  <Mail size={14} />
                  <Printer size={14} /> Email / Print Statement
                </WorkspaceLink>
              </Button>
            )}
            {collect && (
              <Button asChild>
                <WorkspaceLink href={receive}>
                  <Wallet size={15} />
                  Receive Voucher
                </WorkspaceLink>
              </Button>
            )}
          </>
        }
      />
      <section className="agent-card">
        <div className="agent-profile">
          <span className="agent-state" data-state={status}>
            {status}
          </span>
          {data?.held && (
            <span className="agent-state" data-state="Overdue">
              Sales on hold
            </span>
          )}
          {phone && (
            <a className="text-link" href={phone}>
              <Phone size={13} />
              {p.phone}
            </a>
          )}
          <span>{controlName(p.control)}</span>
          {ratio && (
            <span>
              Credit used <b>{ratio}%</b>
            </span>
          )}
          {data?.lastPayment && (
            <span>
              Last voucher <b>{accountingDay(data.lastPayment)}</b>
            </span>
          )}
        </div>
        <div className="agent-metrics">
          {stats.map(([label, value]) => (
            <div key={label} data-late={label === 'Overdue' && positive(value)}>
              <small>{label}</small>
              <strong>{visibleAmount(value)}</strong>
            </div>
          ))}
        </div>
      </section>
      <nav className="agent-tabs" aria-label="Agent sections">
        {visible.map((x) => (
          <button
            key={x}
            type="button"
            disabled={busy}
            aria-current={tab === x ? 'page' : undefined}
            onClick={() => {
              go(x);
            }}
          >
            {sections[x]}
          </button>
        ))}
      </nav>
      {message && <div role="status">{message}</div>}
      {error !== undefined && <Failure error={error} />}
      {query.error && <Failure error={query.error} retry={() => void query.refetch()} />}
      {tasks.error && <Failure error={tasks.error} retry={() => void tasks.refetch()} />}
      {tab === 'sourcing' && canSource && (
        <TicketSourcing buyer={p.id} name={p.name} kind="agent" base={base} />
      )}
      {tab === 'overview' && (
        <>
          {canSource && (
            <SourcingShortcut
              open={() => {
                switchTab('sourcing');
              }}
            />
          )}
          <div className="agent-overview">
            <Panel title="Account overview">
              <div className="agent-body">
                <div className="agent-kv">
                  <span>Payment terms</span>
                  <b>{p.termsDays} days</b>
                </div>
                <div className="agent-kv">
                  <span>Receivable account</span>
                  <b>{controlName(p.control)}</b>
                </div>
                {register && (
                  <div className="agent-kv">
                    <button
                      className="text-link"
                      onClick={() => {
                        go('due');
                      }}
                    >
                      Open receipts
                    </button>
                    <b>{dues.length}</b>
                  </div>
                )}
                {register && (
                  <div className="agent-kv">
                    <button
                      className="text-link"
                      onClick={() => {
                        go('follow');
                      }}
                    >
                      Missed promises
                    </button>
                    <b>{dues.filter((r) => r.state === 'Broken promise').length}</b>
                  </div>
                )}
                {typeof data?.serviceSales === 'string' && (
                  <>
                    <div className="agent-kv">
                      <span>Service sales incl. tax</span>
                      <b>{exact(data.serviceSales)}</b>
                    </div>
                    <div className="agent-kv">
                      <span>Services received / due</span>
                      <b>
                        {visibleAmount(data.serviceReceived)} / {visibleAmount(data.serviceDue)}
                      </b>
                    </div>
                  </>
                )}
              </div>
            </Panel>
            {data && (
              <AgentRules
                key={data.version}
                data={data}
                busy={busy}
                save={save}
                draft={has('travel.ticketing.draft')}
              />
            )}
          </div>
          {!companyView && (
            <Notice title="Open Company records with company-wide financial access for sales, credit controls and follow-ups." />
          )}
        </>
      )}
      {data && modes.includes(tab) && (
        <Panel
          title={tab === 'overview' ? 'Recent transactions' : sections[tab]}
          aside={<small>Posted amounts · {company.baseCurrency}</small>}
        >
          <div className="table-region" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Activity</th>
                  <th>Reference</th>
                  <th>Details</th>
                  <th>Staff</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.slice(0, tab === 'overview' ? 6 : 50).map((x, i) => (
                  <tr key={x.id + '-' + String(i)}>
                    <td>{accountingDay(x.day)}</td>
                    <td>
                      <TransactionBadge kind={x.kind} />
                    </td>
                    <td>
                      {x.document ? (
                        <WorkspaceLink
                          className="text-link"
                          href={
                            base +
                            (x.template ? '/services/' + x.template + '/' : '/ticketing/') +
                            x.document
                          }
                        >
                          {x.reference || 'View record'}
                        </WorkspaceLink>
                      ) : (
                        x.reference
                      )}
                    </td>
                    <td>{x.detail}</td>
                    <td>{x.actor || '—'}</td>
                    <td className="amount">{visibleAmount(x.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.entries.length && <p className="panel-body muted">No activity in this section.</p>}
          {tab !== 'overview' && (page > 0 || data.more) && (
            <div className="actions agent-body">
              <Button
                variant="outline"
                disabled={!page}
                onClick={() => {
                  turn(page - 1);
                }}
              >
                Previous
              </Button>
              <span>Page {page + 1}</span>
              <Button
                disabled={!data.more}
                onClick={() => {
                  turn(page + 1);
                }}
              >
                Next
              </Button>
            </div>
          )}
        </Panel>
      )}
      {(tab === 'due' || tab === 'follow') && register && (
        <>
          <Panel
            title={tab === 'due' ? 'Outstanding receipts' : 'Collection follow-ups'}
            aside={
              collect ? (
                <WorkspaceLink className="text-link" href={receive}>
                  Allocate payment
                </WorkspaceLink>
              ) : undefined
            }
          >
            <div className="table-region" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Due</th>
                    <th>Age</th>
                    <th>Status</th>
                    <th>Collector</th>
                    <th>Next reminder</th>
                    <th>Promise</th>
                    <th className="amount">Balance</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {dues.map((r) => (
                    <tr key={r.id} aria-selected={focus?.id === r.id}>
                      <td>
                        <WorkspaceLink
                          className="text-link"
                          href={base + '/ticketing/' + r.document}
                        >
                          {r.reference}
                        </WorkspaceLink>
                      </td>
                      <td>{accountingDay(r.due)}</td>
                      <td>{aging(r)}</td>
                      <td>{r.state}</td>
                      <td>{register.staff.find((s) => s.id === r.staff)?.name ?? 'Unassigned'}</td>
                      <td>{r.next ? accountingDay(r.next) : '—'}</td>
                      <td>
                        {r.promise ? exact(r.promise) : '—'}{' '}
                        {r.promisedOn && accountingDay(r.promisedOn)}
                      </td>
                      <td className="amount">{exact(r.balance)}</td>
                      <td>
                        <Button
                          variant="outline"
                          onClick={() => {
                            pick(r.id);
                            go('follow');
                          }}
                        >
                          Follow up
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!dues.length && <p className="panel-body muted">No open ticket receipts.</p>}
          </Panel>
          {focus && tab === 'follow' && (
            <Detail
              row={focus}
              key={focus.id + '-' + String(focus.version)}
              data={register}
              base={base}
              busy={busy}
              save={save}
            />
          )}
        </>
      )}
      {tab === 'credits' && money && (
        <>
          <Panel
            title="Credits by branch"
            aside={
              <div className="actions">
                {collect && (
                  <Button variant="outline" onClick={advance}>
                    Advance drafts
                  </Button>
                )}
                <WorkspaceLink href={creditLink(base, p.id)} className="text-link">
                  Credit register
                </WorkspaceLink>
              </div>
            }
          >
            <div className="agent-body">
              {balances.map((b) => (
                <div className="agent-profile" key={b.branchId}>
                  <b>{money.branches.find((x) => x.id === b.branchId)?.name}</b>
                  <span>Held {exact(b.held)}</span>
                  <span>Reserved {exact(b.pending)}</span>
                  <strong>Available {exact(b.available)}</strong>
                  {positive(b.available) && collect && (
                    <WorkspaceLink
                      className="text-link"
                      href={creditLink(base, p.id, b.branchId, 'apply')}
                    >
                      Apply to receipt
                    </WorkspaceLink>
                  )}
                  {positive(b.available) && money.canPay && (
                    <WorkspaceLink
                      className="text-link"
                      href={creditLink(base, p.id, b.branchId, 'request')}
                    >
                      Request return
                    </WorkspaceLink>
                  )}
                </div>
              ))}
              {!balances.length && <span>No credit held for this agent.</span>}
            </div>
          </Panel>
          <CreditNotice base={base} partyId={p.id} />
          <CreditActivity base={base} partyId={p.id} />
        </>
      )}
      {tab === 'statement' && reports && (
        <PartyStatement agent={p} base={base} supplier={false} synthetic={synthetic} />
      )}
    </div>
  );
}
function AgentRules({
  data: d,
  busy,
  save,
  draft,
}: {
  data: AgentCentreData;
  busy: boolean;
  save: (i: unknown) => Promise<void>;
  draft: boolean;
}) {
  const [rule, set] = useState<string>(d.rule);
  const [note, reason] = useState('');
  const [ceiling, amount] = useState('');
  const request = d.request;
  const send = (action: string) =>
    void save({
      agent: d.agent,
      source: d.agent,
      version: d.version,
      operationId: crypto.randomUUID(),
      note,
      action,
      ...(action === 'agent-rule' && { rule }),
      ...(action === 'agent-request' && { ceiling }),
    });
  const blocked = busy || note.trim().length < 3;
  return (
    <Panel title="Credit controls" aside={<ShieldCheck size={17} />}>
      <div className="agent-body">
        {d.canManage ? (
          <label>
            New sales
            <select
              disabled={busy}
              value={rule}
              onChange={(e) => {
                set(e.target.value);
              }}
            >
              {Object.entries(ruleNames).map(([v, title]) => (
                <option key={v} value={v}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <b>{ruleNames[d.rule]}</b>
        )}
        {request && (
          <div className="agent-rule">
            {request.approved ? 'Approved' : 'Awaiting independent approval'} · {request.staff} ·{' '}
            {exact(request.ceiling)}
            <small>{request.reason}</small>
          </div>
        )}
        {d.held && (
          <small>
            Exceptions cover one sale by the requester today. The credit limit still applies.
          </small>
        )}
        {d.held && draft && !request && rule === d.rule && (
          <label>
            One-sale maximum
            <DecimalInput
              inputMode="decimal"
              value={ceiling}
              onChange={(e) => {
                amount(e.target.value);
              }}
            />
          </label>
        )}
        {(rule !== d.rule || (d.held && (draft || d.canReview))) && (
          <label>
            Reason
            <input
              maxLength={350}
              value={note}
              placeholder="Required for changes and approvals"
              onChange={(e) => {
                reason(e.target.value);
              }}
            />
          </label>
        )}
        <div className="actions">
          {d.canManage && rule !== d.rule ? (
            <Button
              disabled={blocked}
              onClick={() => {
                send('agent-rule');
              }}
            >
              Save restriction
            </Button>
          ) : (
            <>
              {d.held && draft && !request && (
                <Button
                  variant="outline"
                  disabled={blocked || !/^\d+(\.\d{1,2})?$/.test(ceiling) || !positive(ceiling)}
                  onClick={() => {
                    send('agent-request');
                  }}
                >
                  Request exception
                </Button>
              )}
              {request?.maker === d.actor && draft && (
                <Button
                  disabled={blocked}
                  variant="outline"
                  onClick={() => {
                    send('agent-cancel');
                  }}
                >
                  Cancel exception
                </Button>
              )}
              {request && !request.approved && request.maker !== d.actor && d.canReview && (
                <>
                  <Button
                    disabled={blocked}
                    onClick={() => {
                      send('agent-approve');
                    }}
                  >
                    Approve once
                  </Button>
                  <Button
                    variant="outline"
                    disabled={blocked}
                    onClick={() => {
                      send('agent-decline');
                    }}
                  >
                    Decline
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
