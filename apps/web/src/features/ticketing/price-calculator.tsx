'use client';
import { useState } from 'react';
import type { TicketReceiptOptions, TicketSaleDraft, ReceiptPricing } from '@erp/contracts';
import { Calculator } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { DecimalInput } from '@/shared/decimal-input';
import { Panel } from '@/shared/ui';
import { exact } from '@/shared/format';
import { AgencyFeeField } from '@/shared/agency-fee-field';
import { difference, autoFee } from '@/shared/agency-fee';
import {
  defaultsFor,
  pricingForTicket,
  routeCommission,
  quoteTicket,
  type Quote,
  type QuoteInput,
} from './ticket-pricing';
import './ticket-pricing.css';

export interface CalculatorProps {
  rule: ReceiptPricing;
  active: number;
  select: (n: number) => void;
  inputs?: QuoteInput;
  edit: (v?: QuoteInput) => void;
  apply: (prices: ReadonlyMap<number, Quote>, fee?: string) => void;
  fees: ReadonlyMap<number, string>;
  routes: TicketReceiptOptions['routes'];
}
export function PriceCalculator({
  draft,
  config,
  showFee,
}: {
  draft: TicketSaleDraft;
  config: CalculatorProps;
  showFee: boolean;
}) {
  const { rule, select, edit, inputs } = config;
  const [selection, choose] = useState('one');
  const multiple = draft.lines.length > 1;
  const scope = multiple ? selection : 'one';
  const [checked, check] = useState<number[]>([]);
  const [message, notify] = useState('');
  const [confirm, review] = useState('');
  const [attempted, attempt] = useState(false);
  const index = draft.lines[config.active] ? config.active : 0;
  const row = draft.lines[index];
  if (!row) return null;
  const { booking, route, source } = pricingForTicket(draft, index, config.routes);
  const initial = defaultsFor(row, route, source, rule);
  const v = inputs ?? { ...initial, customFee: config.fees.get(index) };
  const { quote, error } = quoteTicket(v, rule);
  const markup = quote ? difference(quote.sell, v.fare) : '';
  const list = draft.lines.flatMap((r, i) =>
    scope === 'all' ||
    (scope === 'one' && index === i) ||
    (scope === 'selected' && checked.includes(i)) ||
    (scope === 'booking' && (r.bookingIndex ?? 0) === (row.bookingIndex ?? 0))
      ? [i]
      : [],
  );
  const warning = list.some((i) => {
    const r = draft.lines[i];
    return (
      r &&
      i !== index &&
      (!!r.pricing ||
        r.category !== row.category ||
        (r.bookingIndex ?? 0) !== (row.bookingIndex ?? 0))
    );
  });
  const identity = JSON.stringify([list, v, draft.lines.length, scope, index]);
  const active = confirm === identity;
  const clear = () => {
    review('');
    notify('');
    attempt(false);
  };
  const input = (key: keyof QuoteInput, label: string, caption = label) => (
    <label>
      {caption}
      <DecimalInput
        aria-label={label}
        placeholder={
          key === 'commissionRate' && !route && !booking?.sector ? 'Select route' : '0.00'
        }
        value={
          key === 'sell' && v.customFee !== undefined ? (quote?.sell ?? '') : String(v[key] ?? '')
        }
        onChange={(e) => {
          clear();
          edit({
            ...v,
            [key]: e.target.value,
            ...(key === 'sell' && { customFee: undefined, sellOverride: true }),
            ...(key === 'tax' && { taxEdited: true }),
          });
        }}
      />
    </label>
  );
  const read = (label: string, amount?: string, caption = label, wide = false) => (
    <label className={wide ? 'price-wide' : undefined}>
      {caption}
      <input readOnly aria-label={label} value={amount ? exact(amount) : '—'} />
    </label>
  );
  const context = [
    booking?.purchaseSource,
    booking?.route?.trim() ? booking.route : booking?.sector,
  ]
    .filter(Boolean)
    .join(' · ');
  const baseFare = difference(v.fare, v.tax);
  const margin = quote ? difference(quote.sell, quote.cost) : '';
  return (
    <Panel
      title="Route cost & sell calculator"
      icon={<Calculator size={17} />}
      aside={<span className="receipt-currency">{draft.currency}</span>}
    >
      <div className="ticket-rail-fields price-rail">
        <label className="price-wide">
          Passenger
          <select
            aria-label="Passenger"
            title={context || undefined}
            value={index}
            disabled={!!inputs}
            onChange={(e) => {
              select(parseInt(e.target.value, 10));
              clear();
              choose('one');
              check([]);
            }}
          >
            {draft.lines.map((r, i) => (
              <option key={i} value={i}>
                {i + 1} · {r.passenger || r.ticketNumber || 'Passenger'}
                {r.pricing ? ' ✓' : ''}
              </option>
            ))}
          </select>
        </label>
        {input('fare', 'Fare')}
        <div className="ticket-commission-field">
          {input('commissionRate', 'Commission %', 'Commission')}
          <span className="ticket-commission-unit" aria-hidden="true">
            %
          </span>
        </div>
        {read('Net fare', quote ? difference(quote.cost, v.tax) : undefined, 'Net')}
        {input('tax', 'Ticket tax', 'Tax')}
        {read('Supplier cost', quote?.cost, 'Cost')}
        {input('sell', 'Selling price', 'Sell')}
        {draft.currency === 'BDT' && rule.aitBasis !== 'off' && (
          <>
            {input('aitRate', 'AIT %')}
            {rule.aitBasis === 'eligible'
              ? input('aitBase', 'Eligible ticket value')
              : read('AIT basis · commission', quote?.pricing.aitBase)}
            <small className="price-wide">
              Estimated AIT · {quote ? exact(quote.pricing.ait) : '—'} · For review only
            </small>
          </>
        )}
        {showFee && (
          <AgencyFeeField
            label="Agency fee incl."
            margin={margin}
            custom={v.customFee !== undefined}
            fee={v.customFee ?? (quote ? autoFee(quote.cost, quote.sell) : '')}
            onFee={(amount) => {
              clear();
              edit({ ...v, customFee: amount || undefined, sell: quote?.sell ?? v.sell });
            }}
            onAuto={() => {
              clear();
              edit({ ...v, customFee: undefined, sell: quote?.sell ?? v.sell });
            }}
          />
        )}
        {multiple && (
          <label className="price-wide price-apply">
            Apply to
            <select
              aria-label="Apply pricing to"
              value={scope}
              onChange={(e) => {
                choose(e.target.value);
                clear();
              }}
            >
              <option value="one">This ticket</option>
              <option value="booking">Same booking</option>
              <option value="selected">Selected tickets</option>
              <option value="all">All tickets</option>
            </select>
          </label>
        )}
        {scope === 'selected' && (
          <div className="price-wide price-checks">
            {draft.lines.map((r, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={checked.includes(i)}
                  onChange={(e) => {
                    check(e.target.checked ? [...checked, i] : checked.filter((n) => n !== i));
                    clear();
                  }}
                />
                {i + 1} · {r.passenger || r.ticketNumber || 'Passenger'}
              </label>
            ))}
          </div>
        )}
        <details className="price-wide price-details">
          <summary>Calculation details</summary>
          <dl>
            <div>
              <dt>Base fare</dt>
              <dd>{baseFare ? exact(baseFare) : '—'}</dd>
            </div>
            <div>
              <dt>Commission amount</dt>
              <dd>{quote ? exact(quote.pricing.commission) : '—'}</dd>
            </div>
            {showFee && markup && (
              <div>
                <dt>Markup over fare</dt>
                <dd>{exact(markup)}</dd>
              </div>
            )}
            {route?.sourceCommissions?.[source] !== undefined && (
              <div>
                <dt>Source commission</dt>
                <dd>{route.sourceCommissions[source]}%</dd>
              </div>
            )}
          </dl>
          {context && <small>{context}</small>}
        </details>
        {attempted && (!!error || !list.length) && (
          <small className="price-wide price-alert" role="alert">
            {error ?? 'Select at least one ticket.'}
          </small>
        )}
        {active && (
          <small className="price-wide price-alert">
            This replaces prices across selected tickets, bookings or categories. Check their
            sources before confirming. Other bookings use their own route commission.
          </small>
        )}
        <Button
          className="price-wide"
          type="button"
          onClick={() => {
            attempt(true);
            if (error || !quote || !list.length) return;
            if (warning && !active) {
              review(identity);
              return;
            }
            const prices = new Map<number, Quote>();
            for (const i of list) {
              const target = pricingForTicket(draft, i, config.routes);
              if (target.booking === booking) prices.set(i, quote);
              else {
                const other = quoteTicket(
                  {
                    ...v,
                    commissionRate: target.route
                      ? routeCommission(target.route, target.source)
                      : v.commissionRate,
                  },
                  rule,
                );
                if (other.error || !other.quote) {
                  notify('Check pricing for ticket ' + String(i + 1) + '.');
                  return;
                }
                prices.set(i, other.quote);
              }
            }
            config.apply(prices, v.customFee);
            edit();
            clear();
            notify(
              'Applied to ' + String(list.length) + (list.length === 1 ? ' ticket' : ' tickets'),
            );
            check([]);
            choose('one');
          }}
        >
          {active ? (
            'Confirm replacement'
          ) : scope === 'one' ? (
            <>
              <Calculator size={14} aria-hidden /> Update cost and sell price
            </>
          ) : (
            'Apply to ' + String(list.length) + ' tickets'
          )}
        </Button>
        {(message || !!inputs || !!row.pricing) && (
          <div className="price-wide price-foot">
            <small role="status">
              {message || (inputs ? 'Apply or discard changes' : 'Price applied')}
            </small>
            {inputs ? (
              <button
                className="text-link"
                type="button"
                onClick={() => {
                  edit();
                  clear();
                }}
              >
                Discard
              </button>
            ) : route && row.pricing ? (
              <button
                className="text-link"
                type="button"
                onClick={() => {
                  clear();
                  edit({
                    ...v,
                    commissionRate: routeCommission(route, source),
                    tax: route.taxAmount ?? v.tax,
                    taxEdited: false,
                  });
                }}
              >
                Route defaults
              </button>
            ) : null}
          </div>
        )}
      </div>
    </Panel>
  );
}
