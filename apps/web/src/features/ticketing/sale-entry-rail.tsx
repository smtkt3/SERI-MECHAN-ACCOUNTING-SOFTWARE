'use client';
import { ReadableChoice } from '@/shared/readable-choice';
import { useState, type ReactNode } from 'react';
import { Calculator, ChevronDown, Layers } from 'lucide-react';
import { ticketSaleDraftSchema, type MasterDetails, type TicketSaleDraft } from '@erp/contracts';
import {
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { exact, summaryMoney } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { input } from './entry-field';
import { totalMoney } from './ticketing-data';
type SaleLine = TicketSaleDraft['lines'][number];

type TicketPrices = Pick<SaleLine, 'sell' | 'cost' | 'supplierTax'>;
const ticketPriceSchema = ticketSaleDraftSchema.shape.lines.element.pick({
  sell: true,
  cost: true,
  supplierTax: true,
});

export function SaleEntryRail({
  draft,
  planned,
  totalBdt,
  routePrices,
  collectionAccount,
  collectionOpen,
  openCollection,
  children,
  currency,
  sell,
  cost,
  apply,
}: {
  draft: TicketSaleDraft;
  planned: string;
  totalBdt?: string;
  routePrices?: Pick<MasterDetails, 'costPrice' | 'sellPrice' | 'taxAmount'>;
  collectionAccount?: string;
  collectionOpen?: boolean;
  openCollection?: () => void;
  children?: ReactNode;
  currency: string;
  sell: string;
  cost: string;
  apply: (index: number, prices: TicketPrices) => void;
}) {
  const [ticket, setTicket] = useState('0');
  const [priceInputs, setPriceInputs] = useState<Partial<Omit<TicketPrices, 'cost'>>>({});
  const [fare, setFare] = useState('');
  const [commission, setCommission] = useState('');
  const [issue, setIssue] = useState('');
  const [applied, setApplied] = useState('');
  const index = draft.lines[Number(ticket)] ? Number(ticket) : 0;
  const selectedTicket = draft.lines[index];
  const prices = {
    sell: priceInputs.sell ?? selectedTicket?.sell ?? '',
    supplierTax: priceInputs.supplierTax ?? selectedTicket?.supplierTax ?? '',
  };
  const routeQuote = ticketPriceSchema.safeParse({
    cost: routePrices?.costPrice,
    sell: routePrices?.sellPrice,
    supplierTax: routePrices?.taxAmount,
  });
  const usableRouteQuote =
    routeQuote.success &&
    parseFinancialDecimal(routeQuote.data.supplierTax).lessThanOrEqualTo(routeQuote.data.cost)
      ? routeQuote.data
      : undefined;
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
  function applyTicketPrices(value: TicketPrices) {
    apply(index, value);
    setIssue('');
    setApplied('Prices applied to ticket ' + String(index + 1) + '.');
  }
  function applyPrices() {
    setApplied('');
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
    applyTicketPrices(parsed.data);
  }
  return (
    <aside className="ticket-sale-rail" aria-label="Sale totals and collection">
      <Panel
        title="Route cost &amp; sell calculator"
        icon={<Calculator size={17} aria-hidden />}
        aside={<span className="receipt-currency">{currency}</span>}
      >
        <div className="ticket-rail-fields">
          {input('Fare', fare, setFare, { money: true })}
          <div className="ticket-commission-field">
            {input('Commission (%)', commission, setCommission, {
              money: true,
              caption: 'Commission',
            })}
            <span className="ticket-commission-unit" aria-hidden="true">
              %
            </span>
          </div>
          <label>
            Net
            <input aria-label="Net fare" readOnly value={quote?.net ?? ''} />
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
              value={quote?.cost ?? selectedTicket?.cost ?? ''}
            />
          </label>
          {input(
            'Calculator selling amount',
            prices.sell,
            (sell) => {
              setPriceInputs((current) => ({ ...current, sell }));
            },
            { money: true, caption: 'Sell' },
          )}
        </div>
        <div className="ticket-rail-actions">
          {draft.lines.length > 1 && (
            <label>
              Apply to
              <ReadableChoice>
                <select
                  aria-label="Calculator ticket line"
                  value={draft.lines[Number(ticket)] ? ticket : '0'}
                  onChange={(event) => {
                    setTicket(event.target.value);
                    setFare('');
                    setCommission('');
                    setPriceInputs({});
                    setIssue('');
                    setApplied('');
                  }}
                >
                  {draft.lines.map((_, index) => (
                    <option key={index} value={String(index)}>
                      Ticket {index + 1}
                    </option>
                  ))}
                </select>
              </ReadableChoice>
            </label>
          )}
          <Button
            type="button"
            variant="outline"
            aria-label="Apply to ticket"
            className="ticket-price-apply"
            onClick={applyPrices}
          >
            <Calculator size={14} aria-hidden /> Update cost and sell price
          </Button>
          {usableRouteQuote && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setFare('');
                setCommission('');
                setPriceInputs({});
                applyTicketPrices(usableRouteQuote);
              }}
            >
              Use configured route prices
            </Button>
          )}
          {issue && <p role="alert">{issue}</p>}
          {applied && <p role="status">{applied}</p>}
        </div>
      </Panel>
      <Panel
        title="Subtotal"
        icon={<Layers size={18} aria-hidden />}
        aside={<span className="receipt-currency">{currency}</span>}
      >
        <dl className="ticket-sale-subtotals" aria-live="polite">
          <div>
            <dt>Tax</dt>
            <dd>{summaryMoney(totalMoney(draft.lines.map((row) => row.supplierTax)), currency)}</dd>
          </div>
          <div>
            <dt>Costing</dt>
            <dd>{summaryMoney(cost, currency)}</dd>
          </div>
          <div>
            <dt>Selling</dt>
            <dd>{summaryMoney(sell, currency)}</dd>
          </div>
          <div>
            <dt>Luggage Fare</dt>
            <dd title="Luggage fare policy required">&mdash;</dd>
          </div>
          <div>
            <dt>Reissue</dt>
            <dd title="Reissue policy required">&mdash;</dd>
          </div>
          <div className="receipt-total-emphasis">
            <dt>Net Total</dt>
            <dd>{summaryMoney(sell, currency)}</dd>
          </div>
          <div>
            <dt>Advance</dt>
            <dd title="Advance application policy required">&mdash;</dd>
          </div>
          <div className="receipt-total-emphasis">
            <dt>Balance</dt>
            <dd>
              {summaryMoney(
                formatFixedDecimal(subtractFinancialDecimals(sell, planned), 4),
                currency,
              )}
            </dd>
          </div>
          {openCollection && (
            <div className="sale-subtotal-wide">
              <dt>Account</dt>
              <dd>
                <Button
                  type="button"
                  variant="outline"
                  className="sale-subtotal-account"
                  aria-label="Choose receiving accounts"
                  aria-controls="sale-payment-plan"
                  aria-expanded={collectionOpen}
                  onClick={openCollection}
                >
                  {collectionAccount ?? 'Choose receiving account'}
                  <ChevronDown size={13} aria-hidden />
                </Button>
              </dd>
            </div>
          )}
          <div className="sale-subtotal-wide sale-subtotal-bdt">
            <dt>Total BDT</dt>
            <dd>{totalBdt === undefined ? '\u2014' : exact(totalBdt)}</dd>
          </div>
        </dl>
      </Panel>
      {children}
    </aside>
  );
}
