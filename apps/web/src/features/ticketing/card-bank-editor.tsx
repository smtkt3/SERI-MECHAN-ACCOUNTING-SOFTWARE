'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import type { CardBank, CardOptions } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import { ticketPath, TicketFeedback, useTicketCommand } from './ticketing-data';
import { validRate } from './card-values';

const path = ticketPath + '/cards';
export function CardBankEditor({ bankId }: { bankId: string }) {
  const settings = useCompanyQuery<CardOptions>(path + '/settings', {}, true);
  const bank = settings.data?.banks.find((b) => b.bankId === bankId);
  return (
    <div className="ticket-inset">
      <h3>Credit card collections</h3>
      {settings.data ? (
        <CardSetup
          key={bankId + '-' + String(bank?.version ?? 0)}
          {...(bank ? { bank } : {})}
          bankId={bankId}
          accounts={settings.data.accounts ?? []}
          reload={() => void settings.refetch()}
        />
      ) : (
        <p>
          {settings.isLoading
            ? 'Loading card settings…'
            : 'Could not load card settings. Check your account setup permission.'}
        </p>
      )}
    </div>
  );
}
function CardSetup({
  bank,
  bankId,
  accounts,
  reload,
}: {
  bank?: CardBank;
  bankId: string;
  accounts: NonNullable<CardOptions['accounts']>;
  reload: () => void;
}) {
  const cmd = useTicketCommand('card-bank-' + bankId, path + '/operations/');
  const [enabled, setEnabled] = useState(bank?.enabled ?? false);
  const [feeRate, setRate] = useState(bank?.feeRate ?? '0');
  const [delay, setDelay] = useState(String(bank?.delayDays ?? 0));
  const [clearingId, setClearing] = useState(bank?.clearingId ?? '');
  const [expenseId, setExpense] = useState(bank?.expenseId ?? '');
  const validDelay = /^(0|[1-9]\d{0,2})$/.test(delay) && parseInt(delay, 10) <= 365;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!validRate(feeRate) || !validDelay || !clearingId || !expenseId) return;
        void cmd
          .run('configure', path, {
            action: 'configure',
            bankId,
            clearingId,
            expenseId,
            feeRate,
            delayDays: parseInt(delay, 10),
            enabled,
            version: bank?.version ?? 0,
          })
          .then((result) => {
            if (result) reload();
          });
      }}
    >
      <TicketFeedback command={cmd} recover={reload} />
      <label className="card-switch">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            setEnabled(e.target.checked);
          }}
        />
        Accept credit cards into this bank
      </label>
      <div className="ticket-fields">
        <label>
          Card clearing account
          <select
            required
            value={clearingId}
            onChange={(e) => {
              setClearing(e.target.value);
            }}
          >
            <option value="">Choose current asset</option>
            {accounts
              .filter((a) => a.type === 'asset')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
          </select>
        </label>
        <label>
          Bank service charge
          <select
            required
            value={expenseId}
            onChange={(e) => {
              setExpense(e.target.value);
            }}
          >
            <option value="">Choose expense</option>
            {accounts
              .filter((a) => a.type === 'expense')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
          </select>
        </label>
        <label>
          Default charge (%)
          <input
            required
            inputMode="decimal"
            value={feeRate}
            onChange={(e) => {
              setRate(e.target.value);
            }}
            aria-invalid={!validRate(feeRate)}
          />
          {!validRate(feeRate) && <small>Enter 0 to 99.9999%.</small>}
        </label>
        <label>
          Expected delay (days)
          <input
            required
            inputMode="numeric"
            value={delay}
            onChange={(e) => {
              setDelay(e.target.value);
            }}
            aria-invalid={!validDelay}
          />
          {!validDelay && <small>Enter 0 to 365 whole days.</small>}
        </label>
      </div>
      <p className="muted">
        Defaults apply to new card payments. Confirm the deposit only when it appears on your bank
        statement.
      </p>
      <Button type="submit" disabled={cmd.working || !validDelay || !validRate(feeRate)}>
        Save card settings
      </Button>
    </form>
  );
}
