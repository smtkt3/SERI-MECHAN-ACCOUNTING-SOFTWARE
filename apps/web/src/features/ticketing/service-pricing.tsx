'use client';

import { useState } from 'react';
import { AgencyFeeField, useFeePrice } from '@/shared/agency-fee-field';
import { difference, withFee, isPrice, type Price } from '@/shared/agency-fee';
import { DecimalInput } from '@/shared/decimal-input';
import { displayAmount } from '@/shared/format';
import { totalMoney } from './ticketing-data';

export function AncillaryCorrection({
  value,
  apply,
  locked,
}: {
  value: Price;
  apply: (price: Required<Price>) => void;
  locked: boolean;
}) {
  const pricing = useFeePrice(value, ({ cost, sell, agencyFee }) => {
    apply({ cost, sell, agencyFee: agencyFee ?? '0' });
  });
  return (
    <>
      <label>
        Cost
        <DecimalInput
          data-validation-field="charge.cost"
          readOnly={locked}
          value={value.cost}
          onChange={(e) => {
            pricing.change('cost', e.target.value);
          }}
        />
      </label>
      <label>
        Selling price
        <DecimalInput
          data-validation-field="charge.sell"
          value={pricing.gross}
          onChange={(e) => {
            pricing.change('sell', e.target.value);
          }}
        />
      </label>
      <AgencyFeeField {...pricing.field} validation="charge.agencyFee" />
    </>
  );
}

export function reissueQuote(fare: string, tax: string, penalty: string, agency: boolean) {
  const cost = totalMoney([fare, tax, penalty]);
  return { cost, base: agency ? totalMoney([fare, tax]) : cost };
}

// Only the part borne by the customer belongs in the billable base. Passing
// the airline penalty to the agency must never quietly turn it into a fee.
export function ReissuePrice({
  cost,
  base,
  fee,
  onChange,
  correction = false,
  named = false,
}: {
  cost: string;
  base: string;
  fee: string;
  onChange: (fee: string) => void;
  correction?: boolean;
  named?: boolean;
}) {
  const [typed, setTyped] = useState<{ gross: string; base: string; fee: string }>();
  const [custom, setCustom] = useState(/[1-9]/.test(fee));
  const active = typed?.base === base && typed.fee === fee;
  const gross = active ? typed.gross : withFee(base, fee || '0');
  const invalid = active && (!isPrice(gross) || fee.startsWith('-'));
  const manual = (v: string) => {
    setTyped(undefined);
    setCustom(!!v);
    onChange(v || '0');
  };
  if (base.startsWith('-') || cost.startsWith('-'))
    return (
      <label>
        Agency fee
        <DecimalInput
          name={named ? 'agencyFee' : undefined}
          value={fee}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          required
        />
      </label>
    );
  return (
    <>
      <label>
        Selling price
        <DecimalInput
          aria-label="Reissue selling price"
          value={gross}
          aria-invalid={invalid}
          required
          data-validation-field={correction ? 'charge.sell' : 'sell'}
          onChange={(e) => {
            const gross = e.target.value;
            const next = difference(gross, base) || '-';
            setTyped({ gross, fee: next, base });
            setCustom(false);
            onChange(next);
          }}
        />
        {invalid && (
          <small role="alert">
            Enter at least {displayAmount(base)} to cover the customer’s fare, tax and penalty.
          </small>
        )}
      </label>
      <AgencyFeeField
        fee={invalid ? '' : fee || '0'}
        margin={difference(gross, cost)}
        custom={custom}
        onFee={manual}
        onAuto={() => {
          setTyped(undefined);
          setCustom(false);
          onChange(fee);
        }}
        validation={correction ? 'charge.agencyFee' : 'agencyFee'}
      />
      {named && <input type="hidden" name="agencyFee" value={fee} />}
    </>
  );
}
