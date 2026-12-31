'use client';
import type { CardOptions, CardCapture } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { ticketPath } from './ticketing-data';
import { type Tender, cardIssue, dueDay, estimatedFee, netDeposit } from './card-values';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import './cards.css';
export { refreshCard } from './card-values';

export function CardFields({
  row,
  index,
  change,
}: {
  row: Tender;
  index: number;
  change: (v: CardCapture | undefined) => void;
}) {
  const opts = useCompanyQuery<CardOptions>(ticketPath + '/cards/options', {}, true);
  const bank = opts.data?.banks.find((x) => x.bankId === row.accountId);
  const c = row.card,
    prefix = 'payments.' + String(index) + '.card.';
  const issue = cardIssue(row);
  const net = c ? netDeposit(row.amount, c.fee) : '';
  const charge =
    c?.feeRate ?? (net && c ? dec(c.fee).times('100').dividedBy(row.amount).toFixed(4) : '');
  return (
    <div className="receipt-card-fields">
      <label className="card-switch">
        <input
          type="checkbox"
          checked={!!c}
          disabled={!c && !bank?.enabled}
          onChange={(e) => {
            if (e.target.checked && bank)
              change({
                expectedDate: dueDay(row.valueDate, bank.delayDays),
                feeRate: bank.feeRate,
                fee: estimatedFee(row.amount, bank.feeRate),
              });
            else change(undefined);
          }}
        />
        Credit card
      </label>
      {!bank?.enabled && (
        <small>
          {opts.isLoading
            ? 'Checking card settings…'
            : opts.isError
              ? 'Unable to load card settings.'
              : 'Enable cards for this bank in Master Entry → Account.'}
        </small>
      )}
      {c && (
        <>
          <label>
            Expected settlement
            <DateInput
              type="date"
              min={row.valueDate}
              value={c.expectedDate}
              data-validation-field={prefix + 'expectedDate'}
              onChange={(e) => {
                change({ ...c, expectedDate: e.target.value });
              }}
            />
          </label>
          <label>
            Card network
            <select
              value={c.brand ?? 'other'}
              onChange={(e) => {
                change({ ...c, brand: e.target.value as CardCapture['brand'] });
              }}
            >
              <option value="other">Unspecified</option>
              <option value="visa">Visa</option>
              <option value="mastercard">Mastercard</option>
              <option value="amex">Amex</option>
            </select>
          </label>
          <label>
            Charge (%)
            <input
              type="text"
              inputMode="decimal"
              value={charge}
              data-validation-field={prefix + 'feeRate'}
              onChange={(e) => {
                const feeRate = e.target.value;
                change({ ...c, feeRate, fee: estimatedFee(row.amount, feeRate) });
              }}
            />
          </label>
          <label>
            Charge ({row.currency})
            <input
              type="text"
              inputMode="decimal"
              value={c.fee}
              data-validation-field={prefix + 'fee'}
              onChange={(e) => {
                change({ ...c, fee: e.target.value, feeRate: undefined });
              }}
            />
          </label>
          <small>
            {bank?.expense ?? 'Bank Service Charge'} ·{' '}
            {c.feeRate === undefined ? 'Fixed fee' : 'Percentage fee'}
          </small>
          <div className="card-net">
            Net deposit{' '}
            <strong>
              {row.currency} {net || '—'}
            </strong>
          </div>
          <small>
            Captured payments only. Use the terminal reference. Confirm the deposit in Card
            Settlements when it arrives.
          </small>
          {issue && <small role="alert">{issue.message}</small>}
        </>
      )}
    </div>
  );
}
