'use client';

import { useState } from 'react';
import { useCompany } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { Notice, Panel } from '@/shared/ui';
import { EvidenceExport, StatementInput } from './review-controls';
import {
  checkOpeningBalances,
  openingItemColumns,
  openingItemRow,
  trialBalanceColumns,
  trialBalanceRow,
  type CutoverBalance,
  type CutoverItem,
} from './opening-balance-data';
import type { Statement } from './statement-files';

export function OpeningBalanceReview() {
  const { company, timezone } = useCompany();
  const [date, setDate] = useState('');
  const [balance, setBalance] = useState<Statement<CutoverBalance> | null>(null);
  const [items, setItems] = useState<Statement<CutoverItem> | null>(null);
  const currency = company.baseCurrency;
  const result =
    date && balance ? checkOpeningBalances(balance.rows, items?.rows ?? [], date, currency) : null;

  return (
    <details className="panel finance-review-disclosure">
      <summary>Opening balance check</summary>
      <div className="panel-body stack">
        <label>
          Cutover date
          <DateInput
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
            }}
            timeZone={timezone}
          />
        </label>
        <p className="muted">
          Compare legacy trial balances and supporting schedules in {currency} before requesting a
          cutover. Files are processed in this browser. Use references in place of customer and
          account details.
        </p>
        <StatementInput
          title="Opening trial balance"
          columns={trialBalanceColumns}
          schema={trialBalanceRow}
          statement={balance}
          onChange={setBalance}
          help={
            <>
              Use one row per account. Set kind to ledger, receivable, payable, advance,
              airline_deposit or bank. Enter 0 on the unused debit or credit side.
            </>
          }
        />
        <StatementInput
          title="Opening balance schedules"
          columns={openingItemColumns}
          schema={openingItemRow}
          statement={items}
          onChange={setItems}
          help={
            <>
              Include outstanding customer and supplier items, advances, airline deposits and bank
              balances. Use the trial balance account code and kind for each item and a unique
              supporting reference.
            </>
          }
        />
        {balance && !date && <Notice title="Choose the cutover date to compare the files" />}
        {result && (
          <Panel title={'Cutover comparison · ' + currency}>
            <div className="panel-body stack">
              <Notice
                title={
                  result.reconciled ? 'The files reconcile' : 'Review differences before cutover'
                }
                tone={result.reconciled ? 'info' : 'warning'}
              >
                Debits {result.debit} · Credits {result.credit} · Difference {result.difference}
              </Notice>
              {result.issues.length > 0 && (
                <ul>
                  {result.issues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              )}
              <div className="table-region finance-review-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Kind</th>
                      <th scope="col">Trial balance</th>
                      <th scope="col">Schedule</th>
                      <th scope="col">Difference</th>
                      <th scope="col">Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.accounts.map((row) => (
                      <tr key={row.account}>
                        <th scope="row">{row.account}</th>
                        <td>{row.kind.replaceAll('_', ' ')}</td>
                        <td className="money">{row.balance}</td>
                        <td className="money">{row.detail ?? '—'}</td>
                        <td className="money">{row.difference ?? '—'}</td>
                        <td>
                          {row.detail === null
                            ? 'Ledger only'
                            : row.matched
                              ? 'Matched'
                              : 'Review schedule'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="actions">
                <EvidenceExport
                  name="opening-balance-review"
                  label="Export cutover check"
                  period={{ from: date, to: date }}
                  payload={{
                    currency,
                    balanceHash: balance?.sha256,
                    scheduleHash: items?.sha256,
                    ...result,
                  }}
                />
              </div>
            </div>
          </Panel>
        )}
      </div>
    </details>
  );
}
