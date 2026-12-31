import { transactionLabel } from '@erp/contracts';
import type { DebtAccountBalance, TicketDashboard } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { ChevronRight, ExternalLink, ListFilter } from 'lucide-react';
import { useId, useState } from 'react';
import WorkspaceLink from '@/shared/workspace-link';
import { accountFilter, controlAmount, isDormant, type AccountFilter } from './control-report';
import styles from './control-reconciliation.module.css';

const pageSize = 10;
type ReportDates = Pick<TicketDashboard, 'from' | 'asOf'>;

function AccountRow({
  account: row,
  base,
  dates,
}: {
  account: DebtAccountBalance;
  base: string;
  dates: ReportDates;
}) {
  const [open, expand] = useState(false);
  const detailsId = useId();
  const state = accountFilter(row);
  const conflict = state === 'unclassified';
  const name = row.code + ' · ' + row.name;
  const href =
    base +
    '/general-statement?' +
    new URLSearchParams({
      accountId: row.id,
      from: dates.from,
      to: dates.asOf,
    }).toString();
  return (
    <>
      <tr data-open={open}>
        <td>
          <div className={styles.account}>
            <button
              type="button"
              aria-label={'Account details for ' + name}
              aria-expanded={open}
              aria-controls={open ? detailsId : undefined}
              onClick={() => {
                expand(!open);
              }}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
            <div>
              <WorkspaceLink className={styles.link} href={href}>
                {name}
              </WorkspaceLink>
              <small>
                {conflict
                  ? 'Classification conflict'
                  : row.side === 'receivable'
                    ? 'Customer AR'
                    : 'Supplier AP'}
                {row.valuation && ' · Valuation'}
                {row.status !== 'active' && ' · ' + row.status}
              </small>
            </div>
          </div>
        </td>
        <td data-label="Closing balance">
          <WorkspaceLink
            href={href}
            className={styles.balance}
            aria-label={'Open ledger for ' + name + ', ' + controlAmount(row.closing)}
          >
            {controlAmount(row.closing)}
            <ExternalLink size={12} aria-hidden="true" />
          </WorkspaceLink>
        </td>
        <td data-label="Ticket balance">{row.ticket === null ? '—' : controlAmount(row.ticket)}</td>
        <td data-label="Difference" data-difference={state === 'differences'}>
          {row.difference === null ? '—' : controlAmount(row.difference)}
        </td>
        <td>
          <span className={styles.badge} data-tone={conflict ? 'warn' : row.matched ? 'ok' : 'bad'}>
            {conflict ? 'Unclassified' : row.matched ? 'Matched' : 'Review difference'}
          </span>
        </td>
      </tr>
      {open && (
        <tr id={detailsId} className={styles.details}>
          <td colSpan={5}>
            {conflict && (
              <p>
                Check account classification. The balance uses debits less credits and is excluded
                from both totals.
              </p>
            )}
            <dl>
              <div>
                <dt>Opening balance</dt>
                <dd>{controlAmount(row.opening)}</dd>
              </div>
              <div>
                <dt>Debits</dt>
                <dd>{controlAmount(row.debit)}</dd>
              </div>
              <div>
                <dt>Credits</dt>
                <dd>{controlAmount(row.credit)}</dd>
              </div>
              <div>
                <dt>Other supported</dt>
                <dd>{controlAmount(row.otherSupported)}</dd>
              </div>
              <div>
                <dt>Linked ticket difference</dt>
                <dd>{controlAmount(row.ticketDifference)}</dd>
              </div>
            </dl>
            {row.unsupported.length > 0 && (
              <div className={styles.sources}>
                <strong>Journal sources without a ticket link</strong>
                {row.unsupported.map((source) => (
                  <div key={source.source + '/' + source.documentType}>
                    <span>
                      {source.source.replaceAll('_', ' ')} · {transactionLabel(source.documentType)}
                    </span>
                    <strong>{controlAmount(source.balance)}</strong>
                  </div>
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

const filters = [
  ['all', 'All accounts'],
  ['differences', 'Differences only'],
  ['unclassified', 'Unclassified'],
] as const;

export function ControlAccounts({
  accounts,
  base,
  dates,
  counts,
}: {
  accounts: DebtAccountBalance[];
  base: string;
  dates: ReportDates;
  counts: Record<AccountFilter, number>;
}) {
  const [filter, setFilter] = useState<AccountFilter>('all');
  const [hideIdle, setHideIdle] = useState(false);
  const [page, setPage] = useState(0);
  const rows = accounts.filter(
    (row) => (filter === 'all' || accountFilter(row) === filter) && (!hideIdle || !isDormant(row)),
  );
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  function select(next: AccountFilter, hide = hideIdle) {
    setFilter(next);
    setHideIdle(hide);
    setPage(0);
  }

  return (
    <div className={styles.accounts}>
      <div className={styles.toolbar}>
        <div role="group" aria-label="Filter accounts" className={styles.filters}>
          {filters.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                select(key);
              }}
            >
              {label}
              <span>{counts[key]}</span>
            </button>
          ))}
        </div>
        <div className={styles.options}>
          <span role="status">
            {rows.length} of {accounts.length} accounts
          </span>
          <label title="Only hides matched accounts with no balance, movement or other journal evidence">
            <input
              type="checkbox"
              checked={hideIdle}
              onChange={(e) => {
                select(filter, e.target.checked);
              }}
            />
            Hide zero balances
          </label>
        </div>
      </div>
      <div className={styles.scroll} role="region" tabIndex={0} aria-label="Trade debt accounts">
        {rows.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Closing balance</th>
                <th scope="col">Ticket balance</th>
                <th scope="col">Difference</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(current * pageSize, (current + 1) * pageSize).map((account) => (
                <AccountRow key={account.id} account={account} base={base} dates={dates} />
              ))}
            </tbody>
          </table>
        ) : (
          <div className={styles.empty}>
            <ListFilter size={18} aria-hidden="true" />
            {accounts.length === 0 ? (
              'No control accounts for this period.'
            ) : (
              <>
                {filter === 'differences'
                  ? 'No differences in classified accounts.'
                  : filter === 'unclassified'
                    ? 'No unclassified accounts.'
                    : 'No accounts match these filters.'}
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    select('all', false);
                  }}
                >
                  Reset filters
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {lastPage > 0 && (
        <div className={styles.paging}>
          <Button
            variant="outline"
            disabled={!current}
            onClick={() => {
              setPage(current - 1);
            }}
          >
            Previous accounts
          </Button>
          <span aria-live="polite">
            Page {current + 1} of {lastPage + 1}
          </span>
          <Button
            variant="outline"
            disabled={current === lastPage}
            onClick={() => {
              setPage(current + 1);
            }}
          >
            Next accounts
          </Button>
        </div>
      )}
    </div>
  );
}
