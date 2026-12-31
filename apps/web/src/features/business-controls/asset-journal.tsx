'use client';
import { useState } from 'react';
import { type ControlRow, type ControlResult, type JournalDraft } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { useCompany } from '@/entities/company-session';
import { JournalEditor } from '@/features/journals/journal-editor';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { exact } from '@/shared/format';

export function AssetJournal({
  asset: r,
  data,
  base,
}: {
  asset: ControlRow<'fixed-assets'>;
  data: Extract<ControlResult, { area: 'fixed-assets' }>;
  base: string;
}) {
  const { company } = useCompany();
  const [date, day] = useState(data.today),
    [expense, debit] = useState(''),
    [reserve, credit] = useState(r.accumulated ?? '');
  const [amount, price] = useState(r.monthly),
    [draft, review] = useState<JournalDraft>();
  const [proceeds, setProceeds] = useState('0'),
    [destination, receive] = useState(''),
    [gain, setGain] = useState('');
  const hasProceeds = /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(proceeds);
  const difference = decimal(r.book).minus(hasProceeds ? proceeds : '0');
  const [op, operation] = useState(
    r.state === 'Registered' ? 'purchase' : r.state === 'Depreciated' ? 'dispose' : 'depreciate',
  );
  if (r.state === 'Disposed' || r.state === 'Pending') return null;
  const accounts = data.accounts,
    currency = company.baseCurrency;
  const asset = accounts.find((a) => a.id === r.debit),
    funding = accounts.find((a) => a.id === r.credit);
  const occupied = r.entries.some(
    (e) =>
      e.state === 'posted' && e.kind === 'depreciate' && e.day.slice(0, 7) === date.slice(0, 7),
  );
  const monthly = op === 'depreciate',
    purchase = op === 'purchase',
    fully = decimal(r.book).isZero();
  const valid =
    date >= r.purchased &&
    date <= data.today &&
    (!r.last || date >= r.last) &&
    !!asset &&
    (purchase
      ? !!funding
      : monthly
        ? !!expense &&
          !!reserve &&
          !occupied &&
          /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(amount) &&
          decimal(amount).gt(0) &&
          decimal(amount).lte(r.book)
        : hasProceeds &&
          (decimal(proceeds).isZero() || !!destination) &&
          (difference.isZero() || (difference.gt(0) ? !!expense : !!gain)));
  function prepare() {
    if (!valid) return;
    const lines: JournalDraft['lines'] = [];
    function add(accountId: string, direction: 'debit' | 'credit', v: string) {
      const account = accounts.find((a) => a.id === accountId);
      if (!account || account.classification === 'revenue') return;
      lines.push({
        accountId,
        currency,
        direction,
        amount: v,
        classification: account.classification,
        ...(!lines.length
          ? { description: ['FA', r.id, String(r.assetVersion), op].join('/') }
          : {}),
      });
    }
    if (purchase) {
      add(r.debit, 'debit', r.cost);
      add(r.credit, 'credit', r.cost);
    } else if (monthly) {
      add(expense, 'debit', amount);
      add(reserve, 'credit', amount);
    } else {
      if (difference.gt(0)) add(expense, 'debit', difference.toFixed());
      if (decimal(proceeds).gt(0)) add(destination, 'debit', proceeds);
      if (r.accumulated) add(r.accumulated, 'debit', r.depreciated);
      add(r.debit, 'credit', r.cost);
      if (difference.lt(0)) add(gain, 'credit', difference.abs().toFixed());
    }
    review({ businessDate: date, accountingDate: date, description: r.name + ' · ' + op, lines });
  }
  if (draft)
    return (
      <div className="stack">
        <Button
          variant="outline"
          onClick={() => {
            review(undefined);
          }}
        >
          Back to asset
        </Button>
        <JournalEditor draft={draft} base={base} />
      </div>
    );
  return (
    <div className="ctl-journal">
      <b>{purchase ? 'Record purchase' : monthly ? 'Monthly depreciation' : 'Disposal'}</b>
      <div className="ctl-fields">
        {!purchase && (
          <label>
            Movement
            <select
              value={op}
              onChange={(e) => {
                operation(e.target.value);
              }}
            >
              {!fully && <option value="depreciate">Depreciation</option>}
              <option value="dispose">Sell or retire</option>
            </select>
          </label>
        )}
        <label>
          Journal date
          <DateInput
            type="date"
            value={date}
            min={r.purchased}
            max={data.today}
            onChange={(e) => {
              day(e.target.value);
            }}
          />
        </label>
        {purchase ? (
          <span>
            {asset?.name} · {funding?.name} · {exact(r.cost)}
          </span>
        ) : (
          <>
            {!monthly && (
              <>
                <label>
                  Proceeds
                  <DecimalInput
                    value={proceeds}
                    onChange={(e) => {
                      setProceeds(e.target.value);
                    }}
                  />
                </label>
                {hasProceeds && decimal(proceeds).gt(0) && (
                  <label>
                    Receive into
                    <select
                      value={destination}
                      onChange={(e) => {
                        receive(e.target.value);
                      }}
                    >
                      <option value="">Choose cash or bank</option>
                      {accounts
                        .filter((a) => a.cash && a.id !== r.debit)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                {difference.lt(0) && (
                  <label>
                    Gain account
                    <select
                      value={gain}
                      onChange={(e) => {
                        setGain(e.target.value);
                      }}
                    >
                      <option value="">Choose account</option>
                      {accounts
                        .filter((a) => a.classification === 'income')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {(monthly || difference.gt(0)) && (
              <label>
                Expense account
                <select
                  value={expense}
                  onChange={(e) => {
                    debit(e.target.value);
                  }}
                >
                  <option value="">Choose account</option>
                  {accounts
                    .filter((a) => a.classification === 'expense')
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {monthly && (
              <>
                <label>
                  Accumulated depreciation
                  <select
                    disabled={!!r.accumulated}
                    value={reserve}
                    onChange={(e) => {
                      credit(e.target.value);
                    }}
                  >
                    <option value="">Choose account</option>
                    {accounts
                      .filter((a) => a.classification === 'asset' && !a.cash && a.id !== r.debit)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Amount
                  <DecimalInput
                    value={amount}
                    onChange={(e) => {
                      price(e.target.value);
                    }}
                  />
                </label>
              </>
            )}
          </>
        )}
        <Button onClick={prepare} disabled={!valid}>
          Review journal
        </Button>
      </div>
      <small>
        {purchase
          ? 'Only record purchases that have not already been posted.'
          : monthly
            ? occupied
              ? 'Already depreciated this month.'
              : 'Estimate uses cost × annual rate ÷ 12. Confirm the approved amount.'
            : 'Enter zero proceeds for retirement. Gain / loss · ' +
              exact(difference.negated().toFixed())}
      </small>
    </div>
  );
}
