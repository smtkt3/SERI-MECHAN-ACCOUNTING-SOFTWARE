import type { MasterDetails, TicketMasterEntry } from '@erp/contracts';
import { DecimalInput } from '@/shared/decimal-input';
import './route-prices.css';

export function RouteRates({
  details,
  sources,
}: {
  details?: MasterDetails;
  sources: TicketMasterEntry[];
}) {
  const overrides = sources.filter((s) => details?.sourceCommissions?.[s.id] !== undefined);
  return (
    <>
      <label>
        Commission %
        <DecimalInput
          name="commissionRate"
          aria-label="Commission %"
          defaultValue={details?.commissionRate}
          placeholder="0"
        />
      </label>
      <label>
        Reference tax amount
        <DecimalInput name="taxAmount" defaultValue={details?.taxAmount} placeholder="0.00" />
      </label>
      {sources.length > 0 && (
        <details className="price-source-rates">
          <summary>
            Commission by source{overrides.length ? ' · ' + String(overrides.length) : ''}
          </summary>
          <small>Leave blank to use the route rate.</small>
          {sources.map((s) => (
            <label key={s.id}>
              {s.name} %
              <DecimalInput
                name={'rate-' + s.id}
                aria-label={s.name + ' %'}
                defaultValue={details?.sourceCommissions?.[s.id]}
                placeholder="Route rate"
              />
            </label>
          ))}
        </details>
      )}
    </>
  );
}
