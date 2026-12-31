'use client';
import { playFeedback } from '@/shared/sound-feedback';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import type { TicketDashboard } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { accountingDay, exact } from '@/shared/format';
import { Panel } from '@/shared/ui';

const pageSize = 10;
const status = (a: TicketDashboard['cashAccounts'][number]) =>
  !a.active ? 'Inactive account' : a.mapped ? 'Ticket mapping in effect' : 'No ticket mapping';

export function CashBreakdown({
  data,
  base,
  company,
}: {
  data: TicketDashboard;
  base: string;
  company: string;
}) {
  const [page, setPage] = useState(0);
  const rows = data.cashAccounts;
  const params = new URLSearchParams({ from: data.from, to: data.asOf });
  function download() {
    // JSON preserves exact decimals, snapshot metadata and every account, including zero balances.
    const file = new Blob(
      [
        JSON.stringify(
          {
            company,
            companyId: data.companyId,
            currency: data.currency,
            from: data.from,
            through: data.asOf,
            version: data.version,
            closing: data.cashBankBalance,
            correctionTreatment: 'Included in posted debits',
            accounts: rows,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cash-bank-' + data.asOf + '.json';
    a.click();
    playFeedback('exported');
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
  if (data.cashBankBalance === null) return null;
  return (
    <Panel
      title="Cash and bank breakdown"
      aside={
        <Button variant="outline" onClick={download}>
          Export all accounts
        </Button>
      }
    >
      <p>
        {company} · {data.currency} · {accountingDay(data.from)} through {accountingDay(data.asOf)}
      </p>
      <p>
        Opening plus posted debits less posted credits gives the closing balance. Correction debits
        are included in posted debits.
      </p>
      <div className="table-region" tabIndex={0} aria-label="Cash and bank accounts">
        <table>
          <thead>
            <tr>
              {[
                'Account',
                'Account currency',
                'Ticket operations',
                'Opening',
                'Posted debits',
                'Posted credits',
                'Correction debits',
                'Closing',
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(page * pageSize, (page + 1) * pageSize).map((a) => (
              <tr key={a.id}>
                <td>
                  <WorkspaceLink
                    className="text-link"
                    href={base + '/general-statement?' + params.toString() + '&accountId=' + a.id}
                  >
                    {a.code} · {a.name}
                  </WorkspaceLink>
                </td>
                <td>{a.accountCurrency ?? 'Any enabled currency'}</td>
                <td>{status(a)}</td>
                {[a.opening, a.debit, a.credit, a.correction, a.balance].map((n, i) => (
                  <td key={i} className="amount">
                    {exact(n)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>No eligible posting accounts in this company.</p>}
      <div className="pagination">
        <Button
          variant="outline"
          disabled={!page}
          onClick={() => {
            setPage(page - 1);
          }}
        >
          Previous accounts
        </Button>
        <span>
          Page {page + 1} of {Math.max(1, Math.ceil(rows.length / pageSize))} · {rows.length}{' '}
          accounts
        </span>
        <Button
          variant="outline"
          disabled={(page + 1) * pageSize >= rows.length}
          onClick={() => {
            setPage(page + 1);
          }}
        >
          Next accounts
        </Button>
      </div>
      <p>
        Total closing balance · {data.currency} {exact(data.cashBankBalance)}
      </p>
      <WorkspaceLink className="text-link" href={base + '/cash-book?' + params.toString()}>
        Cash Book and posted journals
      </WorkspaceLink>
      <details>
        <summary>Report version</summary>
        <p>
          All pages and the export share this snapshot. A refreshed report opens on its first page.
        </p>
        <code>{data.version}</code>
      </details>
    </Panel>
  );
}
