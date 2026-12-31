'use client';

import type { TicketLookups } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';

export interface Purchase {
  purchaseSourceId?: string;
  merchant?: string;
}

export function PurchaseSource({
  value,
  onChange,
}: {
  value: Purchase;
  onChange: (next: Purchase) => void;
}) {
  const query = useCompanyQuery<TicketLookups>(
    'travel/ticketing/lookups',
    { supplierDirectory: 'true' },
    true,
  );
  const suppliers =
    query.data?.supplierSources?.filter((source) => source.active && source.approved) ?? [];
  const cards = query.data?.cardSources?.filter((card) => card.active) ?? [];
  const id = value.purchaseSourceId ?? '';
  const unavailable = id && ![...cards, ...suppliers].some((s) => s.id === id);
  return (
    <>
      <label>
        Purchase source
        <select
          data-validation-field="purchaseSourceId"
          value={id}
          onChange={(event) => {
            onChange({
              purchaseSourceId: event.target.value || undefined,
              merchant: event.target.value ? value.merchant : undefined,
            });
          }}
        >
          <option value="">Same as ticket</option>
          {unavailable && (
            <option value={id}>
              {query.isFetching ? 'Loading source…' : 'Existing source · unavailable'}
            </option>
          )}
          {suppliers.length > 0 && (
            <optgroup label="Suppliers">
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.supplierName}
                </option>
              ))}
            </optgroup>
          )}
          {cards.length > 0 && (
            <optgroup label="Company credit cards">
              {cards.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {query.isError && <small role="alert">Could not load purchase sources.</small>}
      </label>
      {id && (
        <label>
          Purchased from
          <input
            placeholder="Airline or website"
            maxLength={120}
            data-validation-field="merchant"
            value={value.merchant ?? ''}
            onChange={(e) => {
              onChange({ ...value, merchant: e.target.value || undefined });
            }}
          />
        </label>
      )}
    </>
  );
}
