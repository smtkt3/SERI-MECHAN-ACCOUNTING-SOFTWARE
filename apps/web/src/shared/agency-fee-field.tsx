'use client';
import { useState } from 'react';
import { DecimalInput } from './decimal-input';
import {
  autoFee,
  difference,
  editPrice,
  finalPrice,
  isPrice,
  type Price,
  type PriceEdit,
} from './agency-fee';
import './agency-fee.css';

export function useFeePrice(
  value: Price,
  apply: (price: Price) => void,
  override?: { fee?: string; set: (v: string | undefined) => void },
) {
  const [draft, setDraft] = useState<ReturnType<typeof editPrice>>();
  const current =
    draft?.price.cost === value.cost &&
    draft.price.sell === value.sell &&
    draft.price.agencyFee === value.agencyFee
      ? draft
      : undefined;
  const gross = current?.gross ?? finalPrice(value);
  const calculated = autoFee(value.cost, gross);
  const custom = override ? override.fee : current?.custom;
  const fee = custom ?? value.agencyFee ?? calculated;
  const legacy = !!fee && !!calculated && difference(fee, calculated) !== '0.00';
  function change(key: PriceEdit, raw = '') {
    const next = editPrice(value, custom, key, raw);
    if (custom !== next.custom) override?.set(next.custom);
    setDraft(next);
    apply(next.price);
  }
  return {
    gross,
    change,
    field: {
      fee,
      custom: custom !== undefined || legacy,
      margin: difference(gross, value.cost),
      onFee: (v: string) => {
        change('agencyFee', v);
      },
      onAuto: () => {
        change('auto');
      },
    },
  };
}
interface FeeProps {
  fee: string;
  custom: boolean;
  margin: string;
  onFee: (v: string) => void;
  onAuto: () => void;
  label?: string;
  caption?: string;
  name?: string;
  validation?: string;
  readOnly?: boolean;
  compact?: boolean;
}
export function AgencyFeeField({
  fee,
  custom,
  margin,
  onFee,
  onAuto,
  label = 'Agency fee',
  caption = 'Agency fee',
  name,
  validation = 'agencyFee',
  readOnly,
  compact,
}: FeeProps) {
  const loss = margin.startsWith('-');
  return (
    <div className={'agency-fee-field' + (compact ? ' fee-compact' : '')}>
      <label>
        {caption}
        <DecimalInput
          name={name}
          aria-label={label}
          value={fee}
          data-validation-field={validation}
          placeholder="0.00"
          readOnly={readOnly}
          pattern="(?:0|[1-9][0-9]{0,15})(?:[.][0-9]{1,4})?"
          title="Included in selling price. Enter a fee to update the selling price."
          onChange={(event) => {
            onFee(event.target.value);
          }}
        />
      </label>
      {custom && !readOnly ? (
        <button
          className="fee-mode"
          type="button"
          title="Reset to automatic fee"
          aria-label={'Reset to automatic fee · ' + label}
          onClick={onAuto}
        >
          Custom ↺
        </button>
      ) : (
        <span className="fee-mode" title="Selling price less cost, included in the total">
          {custom ? 'Custom' : 'Auto'}
        </span>
      )}
      {loss && <small role="status">Below cost · Loss {margin.slice(1)}</small>}
      {fee && !isPrice(fee) && <small role="alert">Enter a valid non-negative fee.</small>}
    </div>
  );
}
