'use client';
import { PriceCalculator, type CalculatorProps } from './price-calculator';
import { routeCommission, pricingForTicket } from './ticket-pricing';
import { AgencyFeeField } from '@/shared/agency-fee-field';
import { autoFee, withFee, difference } from '@/shared/agency-fee';
import { ReadableChoice } from '@/shared/readable-choice';
import { useState, type ReactNode } from 'react';
import { Calculator, Layers } from 'lucide-react';
import {
  ticketSaleDraftSchema,
  type TicketSaleDraft,
  type TicketReceiptOptions,
} from '@erp/contracts';
import {
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { exact, summaryMoney } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { input } from './entry-field';
import { serviceTotals } from './ancillary-pricing';
import { totalMoney } from './ticketing-data';
type SaleLine = TicketSaleDraft['lines'][number];

type TicketPrices = Pick<SaleLine, 'sell' | 'cost' | 'supplierTax'>;
const ticketPriceSchema = ticketSaleDraftSchema.shape.lines.element.pick({
  sell: true,
  cost: true,
  supplierTax: true,
});

export function SaleEntryRail({
  calculator,
  draft,
  planned,
  credit,
  showProfit,
  showFee,
  frozenPrices,
  posted,
  displayTotal,
  displayCurrency,
  manualFees,
  bookingRoutes,
  receivingAccount,
  children,
  currency,
  sell,
  cost,
  apply,
  applyAll,
}: {
  calculator?: CalculatorProps;
  draft: TicketSaleDraft;
  planned: string;
  credit?: string;
  showProfit: boolean;
  showFee?: boolean;
  frozenPrices?: boolean;
  posted?: {
    extras: NonNullable<SaleLine['ancillaries']>;
    reissueSell?: string;
    reissueFee?: string;
    taxDifference: string;
  };
  displayTotal?: string;
  displayCurrency?: string;
  bookingRoutes: TicketReceiptOptions['routes'];
  manualFees: ReadonlyMap<number, string>;
  receivingAccount?: ReactNode;
  children?: ReactNode;
  currency: string;
  sell: string;
  cost: string;
  apply: (index: number, prices: TicketPrices, manualFee?: string) => void;
  applyAll?: (prices: TicketPrices, manualFee?: string) => void;
}) {
  const [ticket, setTicket] = useState('0');
  const services = [...draft.lines.flatMap((l) => l.ancillaries ?? []), ...(posted?.extras ?? [])];
  const extras = serviceTotals(services);
  const [priceInputs, setPriceInputs] = useState<Partial<Omit<TicketPrices, 'cost'>>>({});
  const [enteredFee, setCustomFee] = useState<string | null>();
  const [enteredFare, setFare] = useState<string>();
  const [enteredCommission, setCommission] = useState<string>();
  const [issue, setIssue] = useState('');
  const [applied, setApplied] = useState('');
  const index = draft.lines[Number(ticket)] ? Number(ticket) : 0;
  const selectedTicket = draft.lines[index];
  const { booking, route: routePrices, source } = pricingForTicket(draft, index, bookingRoutes);
  const customFee = enteredFee === undefined ? manualFees.get(index) : (enteredFee ?? undefined);
  const [previous, remember] = useState({ index, source, routeId: booking?.routeId });
  if (
    previous.index !== index ||
    previous.source !== source ||
    previous.routeId !== booking?.routeId
  ) {
    remember({ index, source, routeId: booking?.routeId });
    const passengerChanged = previous.index !== index;
    if (passengerChanged) {
      setFare(undefined);
      setPriceInputs({});
      setCustomFee(undefined);
    }
    setCommission(undefined);
    setIssue('');
    setApplied('');
  }
  const fare = enteredFare ?? '';
  const commission = enteredCommission ?? (routePrices ? routeCommission(routePrices, source) : '');
  const saved = Boolean(selectedTicket?.sell) || Boolean(posted);
  const prices = {
    sell: priceInputs.sell ?? selectedTicket?.sell ?? '',
    supplierTax:
      priceInputs.supplierTax ??
      (!saved ? routePrices?.taxAmount : undefined) ??
      selectedTicket?.supplierTax ??
      '0',
  };
  let quote: { net: string; cost: string } | undefined;
  if (fare && commission && prices.supplierTax) {
    try {
      const gross = parseFinancialDecimal(fare);
      const discount = parseFinancialDecimal(commission);
      const tax = parseFinancialDecimal(prices.supplierTax);
      if (
        gross.greaterThan('0') &&
        discount.greaterThanOrEqualTo('0') &&
        discount.lessThanOrEqualTo('100') &&
        tax.greaterThanOrEqualTo('0')
      ) {
        const net = gross.minus(gross.times(discount).dividedBy('100'));
        const cost = net.plus(tax);
        if (cost.decimalPlaces() <= 4)
          quote = {
            net: formatFixedDecimal(net, 4),
            cost: formatFixedDecimal(cost, 4),
          };
      }
    } catch {
      // The editable quote is validated when applying it to a ticket.
    }
  }
  const shownCost = quote?.cost ?? selectedTicket?.cost ?? '';
  if (customFee !== undefined) prices.sell = withFee(shownCost, customFee);
  function resetFee() {
    setCustomFee(null);
    setPriceInputs((current) => ({ ...current, sell: prices.sell }));
  }
  function applyTicketPrices(value: TicketPrices, manualFee: string | undefined, all: boolean) {
    if (all) {
      if (!applyAll) return;
      const replacing = draft.lines.some(
        (row, i) =>
          i !== index &&
          (row.cost ||
            row.sell ||
            row.supplierTax ||
            manualFees.has(i) ||
            row.category !== selectedTicket?.category ||
            (row.bookingIndex ?? 0) !== (selectedTicket.bookingIndex ?? 0)),
      );
      if (
        replacing &&
        !window.confirm(
          'Apply this cost, selling price, tax and fee to every ticket? This replaces existing ticket prices.',
        )
      )
        return;
      applyAll(value, manualFee);
    } else apply(index, value, manualFee);
    setPriceInputs({});
    setFare(undefined);
    setCustomFee(undefined);
    setIssue('');
    setApplied(
      all
        ? 'Prices applied to all ' + String(draft.lines.length) + ' tickets.'
        : 'Prices applied to ticket ' + String(index + 1) + '.',
    );
  }
  function applyPrices(all: boolean) {
    setApplied('');
    if (
      !quote &&
      !fare &&
      selectedTicket?.cost &&
      (all || customFee !== undefined || priceInputs.sell !== undefined)
    ) {
      const existing = ticketPriceSchema.safeParse({
        ...prices,
        supplierTax: prices.supplierTax || '0',
        cost: selectedTicket.cost,
      });
      if (
        existing.success &&
        parseFinancialDecimal(existing.data.supplierTax).lte(existing.data.cost)
      ) {
        applyTicketPrices(existing.data, customFee, all);
        return;
      }
    }
    if (!quote) {
      setIssue(
        'Enter a valid fare, commission from 0 to 100%, and tax with an exact cost of up to four decimal places.',
      );
      return;
    }
    const parsed = ticketPriceSchema.safeParse({ ...prices, cost: quote.cost });
    if (!draft.lines[index] || !parsed.success) {
      setIssue('Select a ticket and enter exact cost, tax and selling amounts.');
      return;
    }
    if (parseFinancialDecimal(parsed.data.supplierTax).greaterThan(parsed.data.cost)) {
      setIssue('Supplier tax must fit within the recorded supplier cost.');
      return;
    }
    applyTicketPrices(parsed.data, customFee, all);
  }
  return (
    <aside className="ticket-sale-rail" aria-label="Sale totals and collection">
      {calculator && !frozenPrices && (
        <PriceCalculator config={calculator} draft={draft} showFee={Boolean(showFee)} />
      )}
      {!calculator && !frozenPrices && (
        <Panel
          title="Route cost &amp; sell calculator"
          icon={<Calculator size={17} aria-hidden />}
          aside={<span className="receipt-currency">{currency}</span>}
        >
          <div className="ticket-rail-fields">
            <label className="price-wide">
              Passenger
              <ReadableChoice>
                <select
                  aria-label="Calculator ticket line"
                  value={index}
                  onChange={(event) => {
                    setTicket(event.target.value);
                  }}
                >
                  {draft.lines.map((line, i) => (
                    <option key={i} value={i}>
                      {i + 1} · {line.passenger || line.ticketNumber || 'Passenger'}
                    </option>
                  ))}
                </select>
              </ReadableChoice>
            </label>
            {input('Fare', fare, setFare, { money: true, caption: 'Fare' })}
            <div className="ticket-commission-field">
              {input('Commission (%)', commission, setCommission, {
                money: true,
                caption: 'Commission',
                placeholder: !routePrices && !booking?.sector ? 'Select route' : '0',
              })}
              <span className="ticket-commission-unit" aria-hidden="true">
                %
              </span>
            </div>
            <label>
              Net
              <input aria-label="Net fare" readOnly value={quote ? exact(quote.net) : ''} />
            </label>
            {input(
              'Calculator included tax',
              prices.supplierTax,
              (supplierTax) => {
                setPriceInputs((current) => ({ ...current, supplierTax }));
              },
              { money: true, caption: 'Tax' },
            )}
            <label>
              Cost
              <input
                aria-label="Calculator supplier cost"
                readOnly
                value={shownCost ? exact(shownCost) : ''}
              />
            </label>
            {input(
              'Calculator selling amount',
              prices.sell,
              (sell) => {
                setCustomFee(null);
                setPriceInputs((current) => ({ ...current, sell }));
              },
              { money: true, caption: 'Sell' },
            )}
            {showFee && (
              <AgencyFeeField
                label="Calculator agency fee"
                margin={difference(prices.sell, shownCost)}
                custom={customFee !== undefined}
                fee={customFee ?? autoFee(shownCost, prices.sell)}
                onFee={(v) => {
                  if (v) setCustomFee(v);
                  else resetFee();
                }}
                onAuto={resetFee}
              />
            )}
          </div>
          <div className="ticket-rail-actions">
            <Button
              type="button"
              variant="outline"
              aria-label="Apply to ticket"
              className="ticket-price-apply"
              onClick={() => {
                applyPrices(false);
              }}
            >
              <Calculator size={14} aria-hidden /> Update cost and sell price
            </Button>
            {applyAll && draft.lines.length > 1 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  applyPrices(true);
                }}
              >
                Apply prices to all {draft.lines.length} tickets
              </Button>
            )}
            {issue && <p role="alert">{issue}</p>}
            {applied && <p role="status">{applied}</p>}
          </div>
        </Panel>
      )}
      <Panel
        title="Subtotal"
        icon={<Layers size={18} aria-hidden />}
        aside={<span className="receipt-currency">{currency}</span>}
      >
        <dl className="ticket-sale-subtotals" aria-live="polite">
          {calculator && showFee && (
            <>
              <div>
                <dt>Commission incl.</dt>
                <dd>
                  {summaryMoney(
                    totalMoney(draft.lines.map((l) => l.pricing?.commission ?? '0')),
                    currency,
                  )}
                </dd>
              </div>
              <div>
                <dt>Sales excl. ticket tax</dt>
                <dd>
                  {summaryMoney(
                    formatFixedDecimal(
                      subtractFinancialDecimals(
                        sell,
                        totalMoney([
                          ...draft.lines.map((row) => row.supplierTax),
                          posted?.taxDifference ?? '0',
                        ]),
                      ),
                      4,
                    ),
                    currency,
                  )}
                </dd>
              </div>
              {calculator.rule.aitBasis !== 'off' && (
                <div>
                  <dt>Estimated AIT</dt>
                  <dd>
                    {summaryMoney(
                      totalMoney(draft.lines.map((l) => l.pricing?.ait ?? '0')),
                      currency,
                    )}
                  </dd>
                </div>
              )}
            </>
          )}
          <div>
            <dt>Tax</dt>
            <dd>
              {summaryMoney(
                totalMoney([
                  ...draft.lines.map((row) => row.supplierTax),
                  posted?.taxDifference ?? '0',
                ]),
                currency,
              )}
            </dd>
          </div>
          <div>
            <dt>Ticket cost</dt>
            <dd>{summaryMoney(totalMoney(draft.lines.map((l) => l.cost)), currency)}</dd>
          </div>
          <div>
            <dt>Ticket sales</dt>
            <dd>{summaryMoney(totalMoney(draft.lines.map((l) => l.sell)), currency)}</dd>
          </div>
          <div>
            <dt>Ancillaries ({services.length})</dt>
            <dd>{summaryMoney(extras.charge, currency)}</dd>
          </div>
          {posted?.reissueSell && (
            <div>
              <dt>Reissue</dt>
              <dd>{summaryMoney(posted.reissueSell, currency)}</dd>
            </div>
          )}
          {(services.length > 0 || posted) && (
            <>
              <div>
                <dt>Ancillary cost</dt>
                <dd>{summaryMoney(extras.cost, currency)}</dd>
              </div>
              <div>
                <dt>Total cost</dt>
                <dd>{summaryMoney(cost, currency)}</dd>
              </div>
              {showProfit && (
                <div>
                  <dt>Profit</dt>
                  <dd>
                    {summaryMoney(
                      formatFixedDecimal(subtractFinancialDecimals(sell, cost), 4),
                      currency,
                    )}
                  </dd>
                </div>
              )}
            </>
          )}
          <div className="receipt-total-emphasis">
            <dt>Net Total</dt>
            <dd>{summaryMoney(sell, currency)}</dd>
          </div>
          <div>
            <dt>{posted ? 'Collected' : 'Receiving now'}</dt>
            <dd>{summaryMoney(planned, currency)}</dd>
          </div>
          {credit && (
            <div>
              <dt>Credit applied</dt>
              <dd>{summaryMoney(credit, currency)}</dd>
            </div>
          )}
          <div className="receipt-total-emphasis">
            <dt>Balance</dt>
            <dd>
              {summaryMoney(
                formatFixedDecimal(
                  subtractFinancialDecimals(sell, credit ? totalMoney([planned, credit]) : planned),
                  4,
                ),
                currency,
              )}
            </dd>
          </div>
          {receivingAccount && (
            <div className="sale-subtotal-wide">
              <dt>Account</dt>
              <dd>{receivingAccount}</dd>
            </div>
          )}
          {displayCurrency && (
            <div className="sale-subtotal-wide sale-subtotal-bdt">
              <dt>Total {displayCurrency}</dt>
              <dd>{displayTotal === undefined ? '—' : exact(displayTotal)}</dd>
            </div>
          )}
        </dl>
      </Panel>
      {children}
    </aside>
  );
}
