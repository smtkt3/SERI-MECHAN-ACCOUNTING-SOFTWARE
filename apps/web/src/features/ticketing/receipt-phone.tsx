'use client';

import {
  callingCode,
  receiptPhone,
  receiptPhoneCountries,
  type PhoneCountry,
} from '@erp/contracts';
import { SearchSelect } from '@/shared/search-select';

const names = new Intl.DisplayNames('en', { type: 'region' });
const countries = receiptPhoneCountries
  .map((id) => ({
    id,
    label: '+' + callingCode(id),
    detail: (names.of(id) ?? id) + ' · ' + id,
  }))
  .sort((a, b) => a.detail.localeCompare(b.detail, 'en'));

export function ReceiptPhone({
  label,
  field,
  value,
  country,
  onChange,
}: {
  label: string;
  field: 'customerPhone' | 'secondaryPhone';
  value: string;
  country: PhoneCountry;
  onChange: (value: string | null, country: PhoneCountry) => void;
}) {
  const phone = receiptPhone(value, country);
  const current = phone.country;
  return (
    <div className="receipt-phone">
      <span>{label}</span>
      <div>
        <SearchSelect
          hideLabel
          label={label + ' country code'}
          searchHint="Country or calling code"
          allowClear={false}
          options={countries}
          value={current}
          onSelect={(id) => {
            const next = receiptPhoneCountries.find((code) => code === id);
            if (next && next !== current) onChange(null, next);
          }}
        />
        <input
          type="tel"
          aria-label={label}
          data-validation-field={field}
          autoComplete="off"
          placeholder={
            current === 'MY' ? '012-345 6789' : current === 'BD' ? '01XXX-XXXXXX' : 'Phone number'
          }
          value={phone.display}
          onChange={(event) => {
            let raw = event.target.value.trim();
            const parsed = receiptPhone(raw, country);
            if (raw && (!/^\+?[\d.\s()-]*$/.test(raw) || parsed.tooLong)) {
              event.target.setCustomValidity('Check the number and country code.');
              event.target.reportValidity();
              event.target.setCustomValidity('');
              return;
            }
            if (raw && parsed.display === phone.display && raw.length < phone.display.length)
              raw = raw.slice(0, -1);
            onChange(raw ? receiptPhone(raw, country).canonical : null, parsed.country);
          }}
        />
      </div>
    </div>
  );
}
