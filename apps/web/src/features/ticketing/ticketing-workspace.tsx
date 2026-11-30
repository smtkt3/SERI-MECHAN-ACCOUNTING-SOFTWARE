'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  CircleCheck,
  FilePlus2,
  Filter,
  Printer,
  RefreshCw,
  ShieldCheck,
  Ticket,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import { ticketDraftSchema, type TicketDetail, type TicketDocument } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { accountingDay, eventTime, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { TicketEditor } from './ticket-editor';
import { TicketFeedback, ticketPath, totalMoney, useTicketCommand } from './ticketing-data';

interface Register {
  items: TicketDocument[];
  nextCursor: string | null;
}
function print() {
  window.print();
}
const ticketingHref = (base: string, id: string) => base + '/ticketing/' + id;
export function TicketingWorkspace({ base, id }: { base: string; id?: string }) {
  const { caps } = useCompany();
  if (!caps.permissions.includes('travel.ticketing.read'))
    return (
      <Notice title="Access restricted" tone="error">
        Ticketing read access is required.
      </Notice>
    );
  if (id === 'new-sale' || id === 'new-receipt')
    return <TicketEditor base={base} kind={id === 'new-sale' ? 'sale' : 'receipt'} />;
  if (id) return <TicketDocumentPage key={id} base={base} id={id} />;
  return <TicketRegister base={base} />;
}

function TicketRegister({ base }: { base: string }) {
  const { caps } = useCompany();
  const [draftSearch, setDraftSearch] = useState('');
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [kind, setKind] = useState<'sale' | 'receipt' | ''>('');
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const list = useCompanyQuery<Register>(ticketPath + '/documents', {
    ...filter,
    ...(cursors.at(-1) ? { cursor: cursors.at(-1) ?? '' } : {}),
  });
  return (
    <div className="stack">
      <PageHeading
        title="Ticket register"
        subtitle="Issued ticket sales and receipt vouchers"
        actions={
          <>
            {caps.permissions.includes('travel.ticketing.draft') &&
              caps.permissions.includes('travel.ticketing.cost') && (
                <Button asChild>
                  <a href={ticketingHref(base, 'new-sale')}>
                    <Ticket size={16} /> New ticket sale
                  </a>
                </Button>
              )}
            {caps.permissions.includes('travel.ticketing.collect') && (
              <Button asChild variant="outline">
                <a href={ticketingHref(base, 'new-receipt')}>
                  <Banknote size={16} /> Receipt voucher
                </a>
              </Button>
            )}
          </>
        }
      />
      <Panel title="Filter documents">
        <form
          className="report-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setCursors([]);
            setFilter({
              ...(draftSearch.trim() && { search: draftSearch.trim() }),
              ...(draftFrom && { from: draftFrom }),
              ...(draftTo && { to: draftTo }),
              ...(kind && { kind }),
            });
          }}
        >
          <label>
            Search
            <input
              placeholder="Agent, PNR, ticket, carrier, flight or reference"
              value={draftSearch}
              onChange={(e) => {
                setDraftSearch(e.target.value);
              }}
            />
          </label>
          <label>
            Accounting from
            <input
              type="date"
              value={draftFrom}
              onChange={(e) => {
                setDraftFrom(e.target.value);
              }}
            />
          </label>
          <label>
            Accounting to
            <input
              type="date"
              value={draftTo}
              onChange={(e) => {
                setDraftTo(e.target.value);
              }}
            />
          </label>
          <label>
            Document type
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as typeof kind);
              }}
            >
              <option value="">All</option>
              <option value="sale">Ticket sale</option>
              <option value="receipt">Receipt voucher</option>
            </select>
          </label>
          <Button type="submit">
            <Filter size={15} /> Apply filters
          </Button>
        </form>
      </Panel>
      {list.error && <Failure error={list.error} />}
      {list.isPending && <Notice title="Loading ticket register" />}
      {list.data && (
        <Panel
          title="Documents"
          aside={
            <Button variant="outline" onClick={print}>
              <Printer size={16} /> Print
            </Button>
          }
        >
          {list.data.items.length === 0 ? (
            <Notice title="No documents found" />
          ) : (
            <div className="table-region" tabIndex={0} aria-label="Ticket register rows">
              <table>
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Accounting date</th>
                    <th>Billed customer</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Tickets</th>
                    <th className="amount">Amount</th>
                    <th className="amount">Customer balance</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <a className="text-link" href={ticketingHref(base, row.id)}>
                          {row.documentNumber ?? 'Draft ' + row.id.slice(-6)}
                        </a>
                      </td>
                      <td>{accountingDay(row.accountingDate)}</td>
                      <td>{row.customer}</td>
                      <td>{row.kind === 'sale' ? 'Ticket sale' : 'Voucher'}</td>
                      <td>
                        <Status value={row.status} />
                      </td>
                      <td>
                        {row.kind === 'sale' && row.status === 'posted' ? row.ticketCount : '—'}
                      </td>
                      <td className="amount">
                        {row.amount ? row.currency + ' ' + exact(row.amount) : '—'}
                      </td>
                      <td className="amount">
                        {row.outstanding !== null
                          ? row.currency + ' ' + exact(row.outstanding)
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="pagination">
            <Button
              variant="outline"
              disabled={!cursors.length}
              onClick={() => {
                setCursors((old) => old.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!list.data.nextCursor}
              onClick={() => {
                const cursor = list.data.nextCursor;
                if (cursor) setCursors([...cursors, cursor]);
              }}
            >
              Next
            </Button>
          </div>
        </Panel>
      )}
    </div>
  );
}

function TicketDocumentPage({ base, id }: { base: string; id: string }) {
  const { caps, generation, profile, timezone } = useCompany();
  const queryClient = useQueryClient();
  const detail = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + id);
  const command = useTicketCommand(id);
  const [editing, setEditing] = useState(false);
  const [voucher, setVoucher] = useState(false);
  const [showMfa, setShowMfa] = useState(false);
  const [executor, setExecutor] = useState<'preparer' | 'approver'>('preparer');
  const [notice, setNotice] = useState('');
  if (detail.error) return <Failure error={detail.error} />;
  if (!detail.data) return <Notice title="Loading ticket document" />;
  const {
    document: doc,
    draft,
    review,
    terms,
    saleItem,
    canCheck,
    canApprove,
    canPost,
    executorChoices,
    history,
  } = detail.data;
  const owns = profile.id === doc.preparedBy;
  const draftAccess =
    doc.kind === 'sale'
      ? caps.permissions.includes('travel.ticketing.draft') &&
        caps.permissions.includes('travel.ticketing.cost')
      : caps.permissions.includes('travel.ticketing.collect');
  const aal2 = caps.mfaLevel === 'aal2';
  const unresolved = Boolean(command.pending && !command.pending.absent);
  const disabled = (action: string) =>
    command.working ||
    unresolved ||
    Boolean(command.pending?.absent && command.pending.action !== action);
  const canCollect = Boolean(
    saleItem &&
    /[1-9]/.test(saleItem.remaining) &&
    caps.permissions.includes('travel.ticketing.collect'),
  );
  const parsed = ticketDraftSchema.safeParse(draft);
  if (editing && owns && doc.status === 'draft' && parsed.success)
    return (
      <TicketEditor
        base={base}
        kind={doc.kind}
        initial={parsed.data}
        documentId={id}
        version={doc.version}
      />
    );
  async function send(action: string, body: object = {}, sensitive = false) {
    if (sensitive && !aal2) {
      setShowMfa(true);
      return;
    }
    setNotice('');
    await command.run(action, ticketPath + '/documents/' + doc.id + '/' + action, {
      expectedVersion: doc.version,
      ...body,
    });
  }
  const choice = executorChoices.find((item) => item.value === executor) ?? executorChoices[0];
  const paid = saleItem && (saleItem.remaining === '0.0000' || !/[1-9]/.test(saleItem.remaining));
  const saleTotal =
    draft.kind === 'sale'
      ? totalMoney(draft.lines.map((row) => row.sell))
      : totalMoney(draft.payments.map((row) => row.amount));
  return (
    <div className="stack">
      <a className="text-link" href={base + '/ticketing'}>
        ← Ticket register
      </a>
      <PageHeading
        title={doc.documentNumber ?? (doc.kind === 'sale' ? 'Ticket sale' : 'Receipt voucher')}
        subtitle={doc.customer + ' · ' + doc.currency + ' · ' + accountingDay(doc.accountingDate)}
        actions={
          <>
            <Status value={doc.status} />
            <Button variant="outline" onClick={() => void detail.refetch()}>
              <RefreshCw size={15} /> Refresh
            </Button>
            {doc.status === 'posted' && (
              <Button variant="outline" onClick={print}>
                <Printer size={15} /> Print
              </Button>
            )}
            {canCollect && (
              <Button
                onClick={() => {
                  setVoucher(true);
                }}
              >
                <Banknote size={15} /> Receipt voucher
              </Button>
            )}
          </>
        }
      />
      <TicketFeedback command={command} />
      {notice && <Notice title={notice} />}
      <Panel title="Document and posting details">
        <dl className="summary-grid ticket-summary">
          <div className="summary-cell">
            <dt>Billed customer</dt>
            <dd>{doc.customer}</dd>
          </div>
          <div className="summary-cell">
            <dt>Accounting date</dt>
            <dd>{accountingDay(doc.accountingDate)}</dd>
          </div>
          <div className="summary-cell">
            <dt>Entered</dt>
            <dd>{eventTime(doc.createdAt, timezone)}</dd>
          </div>
          <div className="summary-cell">
            <dt>
              {doc.kind === 'sale' ? 'Selling amount' : 'Received'} · {doc.currency}
            </dt>
            <dd className="amount">{exact(doc.amount ?? saleTotal)}</dd>
          </div>
          {saleItem && (
            <div className="summary-cell">
              <dt>Remaining customer balance · {doc.currency}</dt>
              <dd className="amount" data-testid="sale-balance">
                {exact(saleItem.remaining)}
              </dd>
            </div>
          )}
          {doc.kind === 'sale' && (
            <div className="summary-cell">
              <dt>Customer payment</dt>
              <dd>
                {doc.status !== 'posted'
                  ? 'Awaiting finalisation'
                  : paid
                    ? 'Settled'
                    : saleItem?.remaining === doc.amount
                      ? 'Outstanding'
                      : 'Partially paid'}
              </dd>
            </div>
          )}
          {doc.kind === 'sale' && (
            <div className="summary-cell">
              <dt>Supplier settlement</dt>
              <dd>{doc.status === 'posted' ? 'Payable recorded' : 'Supplier credit pending'}</dd>
            </div>
          )}
          {doc.supplierAmount && (
            <div className="summary-cell">
              <dt>Supplier amount · {doc.currency}</dt>
              <dd className="amount">{exact(doc.supplierAmount)}</dd>
            </div>
          )}
          <div className="summary-cell">
            <dt>Journal</dt>
            <dd>
              {doc.journalId && caps.permissions.includes('accounting.ledger.read') ? (
                <a className="text-link" href={base + '/posted/' + doc.journalId}>
                  Posted journal
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div className="summary-cell">
            <dt>Preparer</dt>
            <dd className="mono">{doc.preparedBy}</dd>
          </div>
          <div className="summary-cell">
            <dt>Independent approver</dt>
            <dd className="mono">{doc.approvedBy ?? '—'}</dd>
          </div>
          <div className="summary-cell">
            <dt>Nominated executor</dt>
            <dd className="mono">{doc.executorId ?? '—'}</dd>
          </div>
        </dl>
        {terms && caps.permissions.includes('travel.reporting.read') && (
          <div className="workflow-tools">
            <a className="text-link" href={base + '/ticket-dashboard/' + terms.id}>
              Customer statement
            </a>
          </div>
        )}
      </Panel>
      {draft.kind === 'sale' ? (
        <Panel title="Issued tickets" aside={<span>{draft.lines.length} tickets</span>}>
          <div className="ticket-customer-strip">
            <span>
              PNR <b>{draft.pnr}</b>
            </span>
            {draft.route && (
              <span>
                Route <b>{draft.route}</b>
              </span>
            )}
            <span>
              Sector <b>{draft.sector}</b>
            </span>
            <span>
              Purchase source <b>{draft.purchaseSource}</b>
            </span>
            <span>
              Settlement reference <b>{draft.settlementReference}</b>
            </span>
            <span>
              Travel date <b>{accountingDay(draft.travelDate)}</b>
            </span>
            {draft.salesperson && (
              <span>
                Salesperson <b>{draft.salesperson}</b>
              </span>
            )}
            {caps.permissions.includes('travel.reporting.read') && (
              <a className="text-link" href={base + '/ticket-dashboard/' + draft.supplierId}>
                Supplier statement
              </a>
            )}
          </div>
          <div className="table-region" tabIndex={0} aria-label="Recorded ticket rows">
            <table>
              <thead>
                <tr>
                  <th>Passenger</th>
                  <th>Category</th>
                  <th>Ticket number</th>
                  <th>Issuer</th>
                  <th>Carrier / flight</th>
                  <th className="amount">Selling amount</th>
                  {draft.lines.some((l) => l.cost !== undefined) && (
                    <>
                      <th className="amount">Supplier cost</th>
                      <th className="amount">Supplier tax</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {draft.lines.map((l, index) => (
                  <tr key={index}>
                    <td>{l.passenger}</td>
                    <td>{l.category}</td>
                    <td className="mono">{l.ticketNumber}</td>
                    <td>{l.issuer}</td>
                    <td>
                      {l.carrier} {l.flight}
                    </td>
                    <td className="amount">{exact(l.sell)}</td>
                    {l.cost !== undefined && (
                      <>
                        <td className="amount">{exact(l.cost)}</td>
                        <td className="amount">{exact(l.supplierTax ?? '0')}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : (
        <Panel
          title="Collection evidence"
          aside={
            <span className="muted">
              {doc.status === 'posted'
                ? 'Bank-statement matching pending for bank rows'
                : 'Collection not yet recorded'}
            </span>
          }
        >
          <div className="ticket-customer-strip">
            <span>
              Actual payer <b>{draft.payer ?? doc.customer}</b>
            </span>
            <span>
              Payment date <b>{accountingDay(draft.businessDate)}</b>
            </span>
            <span>
              Allocated{' '}
              <b>{exact(totalMoney(draft.allocations.map((allocation) => allocation.amount)))}</b>
            </span>
          </div>
          <div className="table-region" tabIndex={0} aria-label="Recorded payment rows">
            <table>
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Receiving account</th>
                  <th>Value date</th>
                  <th>Reference</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {draft.payments.map((p, index) => (
                  <tr key={index}>
                    <td>{p.method === 'cash' ? 'Cash' : 'Bank'}</td>
                    <td className="mono">{p.accountId}</td>
                    <td>{accountingDay(p.valueDate)}</td>
                    <td>{p.reference ?? '—'}</td>
                    <td className="amount">
                      {p.currency} {exact(p.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ticket-customer-strip">
            {draft.allocations.map((a) => (
              <a key={a.itemId} className="text-link" href={ticketingHref(base, a.itemId)}>
                Allocated {doc.currency} {exact(a.amount)} · open sale
              </a>
            ))}
          </div>
        </Panel>
      )}
      {review && (
        <Panel
          title="Resolved accounting review"
          aside={
            <span>
              Period <span className="mono">{review.periodId}</span>
            </span>
          }
        >
          <div className="table-region" tabIndex={0} aria-label="Ticketing posting effects">
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Side</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {review.lines.map((item, index) => (
                  <tr key={index}>
                    <td>{item.account}</td>
                    <td>{item.direction}</td>
                    <td className="amount">
                      {doc.currency} {exact(item.transaction_amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Panel title="Workflow actions">
        <div className="ticket-action-row">
          {owns && draftAccess && doc.status === 'draft' && (
            <Button
              variant="outline"
              onClick={() => {
                setEditing(true);
              }}
              disabled={unresolved}
            >
              <FilePlus2 size={16} /> Edit draft
            </Button>
          )}
          {canCheck && (
            <Button
              variant="outline"
              disabled={disabled('check')}
              onClick={() => void send('check')}
            >
              Check
            </Button>
          )}
          {owns && draftAccess && doc.status === 'draft' && (
            <Button disabled={disabled('submit')} onClick={() => void send('submit')}>
              Submit
            </Button>
          )}
          {canApprove && choice && (
            <>
              <label>
                Nominated executor
                <select
                  value={choice.value}
                  onChange={(event) => {
                    setExecutor(event.target.value as typeof executor);
                  }}
                >
                  {executorChoices.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                disabled={disabled('approve')}
                onClick={() =>
                  void send('approve', { executor: choice.value, digest: doc.reviewDigest }, true)
                }
              >
                <ShieldCheck size={15} />
                {aal2 ? 'Approve' : 'Verify to approve'}
              </Button>
            </>
          )}
          {canPost && (
            <Button disabled={disabled('post')} onClick={() => void send('post', {}, true)}>
              <CircleCheck size={15} />
              {aal2 ? 'Finalise' : 'Verify to finalise'}
            </Button>
          )}
          {owns && draftAccess && ['draft', 'submitted', 'approved'].includes(doc.status) && (
            <Button
              variant="outline"
              disabled={disabled('cancel')}
              onClick={() => {
                if (window.confirm('Cancel this ticketing document?'))
                  void send('cancel', {}, doc.status === 'approved');
              }}
            >
              Cancel document
            </Button>
          )}
          {doc.status === 'posted' && (
            <span className="muted">
              Posted source document. Commercial refunds and reversals require a separate workflow.
            </span>
          )}
          {doc.status === 'submitted' && owns && (
            <span className="muted">A separate checker must review this revision.</span>
          )}
        </div>
      </Panel>
      <Panel title="Action history">
        <div className="table-region" tabIndex={0} aria-label="Ticketing action history">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Actor</th>
              </tr>
            </thead>
            <tbody>
              {history.map((entry, index) => (
                <tr key={index}>
                  <td>{eventTime(entry.occurredAt, timezone)}</td>
                  <td>
                    <Status value={entry.action} />
                  </td>
                  <td className="mono">{entry.actorId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {voucher && saleItem && (
        <TicketEditor
          base={base}
          kind="receipt"
          customerId={doc.customerId}
          itemId={saleItem.id}
          onClose={() => {
            setVoucher(false);
          }}
        />
      )}
      {showMfa && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setShowMfa(false);
          }}
          onVerified={async () => {
            await queryClient.invalidateQueries({ queryKey: ['permissions'] });
            await detail.refetch();
            setShowMfa(false);
            setNotice('Authenticator verified. Confirm the financial action again.');
          }}
        />
      )}
    </div>
  );
}
