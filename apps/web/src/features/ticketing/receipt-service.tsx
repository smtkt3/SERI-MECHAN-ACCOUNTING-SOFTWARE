'use client';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';
import { AgencyFeeField, useFeePrice } from '@/shared/agency-fee-field';
import { ReissuePrice, reissueQuote } from './service-pricing';
import { showFormIssues, unmatchedSchemaMessage } from '@/shared/form-validation';

import { useState, type SubmitEvent } from 'react';
import { BaggageClaim, Repeat2, Check } from 'lucide-react';
import {
  receiptServiceSchema,
  type ReceiptService,
  type TicketSaleView,
  type TicketDetail,
} from '@erp/contracts';
import { PurchaseSource, type Purchase } from './purchase-source';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { LinkedTicket } from './linked-ticket';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, localDay, summaryMoney } from '@/shared/format';
import { Panel, Notice } from '@/shared/ui';
import { totalMoney } from './ticketing-data';
import { ancillaryTypes } from '@erp/contracts';
import { ReceiptSlip } from './receipt-slip';
import './receipt-service.css';

interface Props {
  kind: ReceiptService['kind'];
  sale: TicketSaleView;
  detail: TicketDetail;
  disabled: boolean;
  close: () => void;
  post: (change: ReceiptService) => Promise<void>;
}

export function ReceiptServiceForm({ kind, sale, detail, disabled, close, post }: Props) {
  const approvalMode = useApprovalInbox().data?.mode;
  const { timezone } = useCompany();
  const { document: doc, saleItem } = detail;
  const ancillary = kind === 'ancillary';
  const [purchase, setPurchase] = useState<Purchase>({});
  const [ticket, setTicket] = useState(sale.lines[0]?.ticketNumber ?? '');
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [agency, setAgency] = useState(false);
  const [error, setError] = useState('');
  const [day] = useState(() => localDay(timezone));
  const title = ancillary ? 'Ancillary' : 'Reissue';
  const price = (key: string) => (prices[key] === '' ? '0' : (prices[key] ?? '0'));
  const pricing = useFeePrice(
    { cost: prices.cost ?? '', sell: prices.sell ?? '', agencyFee: prices.agencyFee ?? '' },
    ({ cost, sell, agencyFee }) => {
      setPrices({ ...prices, cost, sell, agencyFee: agencyFee ?? '0' });
    },
  );
  const money = (name: string, label: string, required = false) => (
    <label>
      {label}
      <DecimalInput
        name={name}
        placeholder="0.00"
        required={required}
        pattern="(?:0|[1-9][0-9]{0,15})(?:[.][0-9]{1,2})?"
        title="Enter a non-negative amount with up to two decimal places. Use Refund for a credit."
        value={name === 'sell' ? pricing.gross : (prices[name] ?? '')}
        onChange={(e) => {
          if (name === 'cost' || name === 'sell') pricing.change(name, e.currentTarget.value);
          else setPrices({ ...prices, [name]: e.currentTarget.value });
        }}
      />
    </label>
  );
  const quote = reissueQuote(
    price('fareDifference'),
    price('taxDifference'),
    price('airlinePenalty'),
    agency,
  );
  const cost = ancillary ? price('cost') : quote.cost;
  const charge = totalMoney([ancillary ? price('sell') : quote.base, price('agencyFee')]);
  const due = totalMoney([saleItem?.remaining ?? '0', charge]);
  const previous = detail.receiptEdit?.changes.find(
    (x) => x.service?.kind === 'reissue' && x.service.linkedTicket === ticket,
  )?.service;
  const itinerary = previous?.kind === 'reissue' ? previous : sale;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const rawNote = values.get('note');
    const note = typeof rawNote === 'string' ? rawNote.trim() : '';
    const result = receiptServiceSchema.shape.change.safeParse({
      kind,
      changeDate: day,
      originalTicket: ticket,
      agencyFee: price('agencyFee'),
      ...(note && { note }),
      ...(ancillary
        ? {
            service: values.get('service'),
            reference: values.get('reference'),
            ...purchase,
            cost,
            sell: price('sell'),
          }
        : {
            linkedTicket: values.get('linkedTicket'),
            travelDate: values.get('travelDate'),
            pnr: values.get('pnr'),
            fareDifference: price('fareDifference'),
            taxDifference: price('taxDifference'),
            airlinePenalty: price('airlinePenalty'),
            penaltyBearer: agency ? 'agency' : 'customer',
          }),
    });
    if (!result.success) {
      setError(unmatchedSchemaMessage(event.currentTarget, result.error.issues));
      return;
    }
    if (
      result.data.kind === 'reissue' &&
      sale.lines.some((x) => x.ticketNumber === values.get('linkedTicket'))
    ) {
      setError('');
      showFormIssues(event.currentTarget, [
        { field: 'linkedTicket', message: 'Enter a different ticket number for the reissue.' },
      ]);
      return;
    }
    if (ancillary && !/[1-9]/.test(cost + charge)) {
      setError('');
      showFormIssues(
        event.currentTarget,
        ['cost', 'sell'].map((field) => ({
          field,
          message: 'Enter a supplier cost or customer charge.',
        })),
      );
      return;
    }
    setError('');
    await post(result.data);
  }

  return (
    <div className="receipt-service">
      <Panel
        title={title + ' · ' + (doc.documentNumber ?? 'Receipt') + ' · ' + accountingDay(day)}
        icon={ancillary ? <BaggageClaim size={17} /> : <Repeat2 size={17} />}
      >
        <form onSubmit={(event) => void submit(event)} aria-label={title}>
          <fieldset disabled={disabled} className="service-grid">
            <label className="service-wide">
              Issued ticket
              <select
                required
                data-validation-field="originalTicket"
                value={ticket}
                onChange={(event) => {
                  setTicket(event.target.value);
                }}
              >
                {sale.lines.map((line) => (
                  <option key={line.ticketNumber} value={line.ticketNumber}>
                    {line.ticketNumber} · {line.passenger}
                  </option>
                ))}
              </select>
            </label>
            {ancillary ? (
              <>
                <label>
                  Service
                  <select name="service">
                    {ancillaryTypes.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <PurchaseSource value={purchase} onChange={setPurchase} />
                <label>
                  EMD / reference
                  <input name="reference" required maxLength={80} />
                </label>
                {money('cost', 'Supplier cost', true)}
                {money('sell', 'Selling price', true)}
              </>
            ) : (
              <>
                <label>
                  New ticket number
                  <LinkedTicket />
                </label>
                <label>
                  PNR
                  <input
                    key={ticket}
                    name="pnr"
                    required
                    defaultValue={itinerary.pnr}
                    maxLength={6}
                    pattern="[A-Za-z0-9]{1,6}"
                  />
                </label>
                <label>
                  New travel date
                  <DateInput
                    key={ticket}
                    name="travelDate"
                    required
                    defaultValue={itinerary.travelDate}
                    timeZone={timezone}
                  />
                </label>
                {money('fareDifference', 'Fare difference')}
                {money('taxDifference', 'Tax difference')}
                {money('airlinePenalty', 'Airline penalty')}
                <label>
                  Penalty paid by
                  <select
                    data-validation-field="penaltyBearer"
                    value={agency ? 'agency' : 'customer'}
                    onChange={(event) => {
                      setAgency(event.target.value === 'agency');
                    }}
                  >
                    <option value="customer">Customer</option>
                    <option value="agency">Agency</option>
                  </select>
                </label>
              </>
            )}
            {ancillary ? (
              <AgencyFeeField {...pricing.field} name="agencyFee" />
            ) : (
              <ReissuePrice
                {...quote}
                fee={price('agencyFee')}
                onChange={(agencyFee) => {
                  setPrices({ ...prices, agencyFee });
                }}
              />
            )}
            <label className="service-note">
              Note
              <input name="note" maxLength={240} />
            </label>
          </fieldset>
          {error && <Notice title={error} />}
          <div className="service-check">
            <span>
              Additional cost <strong>{summaryMoney(totalMoney([cost]), doc.currency)}</strong>
            </span>
            <span>
              Customer charge <strong>{summaryMoney(charge, doc.currency)}</strong>
            </span>
            <span>
              Balance after posting · {doc.currency}{' '}
              <strong>{summaryMoney(due, doc.currency)}</strong>
            </span>
            <div className="actions">
              <Button type="button" variant="outline" disabled={disabled} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={disabled}>
                <Check size={15} />{' '}
                {approvalMode === 'strict'
                  ? 'Submit for approval'
                  : approvalMode === 'custom'
                    ? 'Submit'
                    : 'Save & Post'}
              </Button>
            </div>
          </div>
        </form>
      </Panel>
    </div>
  );
}

export function currentFlight(detail: TicketDetail, ticket: string) {
  const last = detail.receiptEdit?.changes.find(
    (x) => x.service?.kind === 'reissue' && x.service.linkedTicket === ticket,
  )?.service;
  return last?.kind === 'reissue' ? last : undefined;
}

export function ReceiptServices({
  detail,
  customerCopy = false,
  hideNumbers = false,
}: {
  detail: TicketDetail;
  customerCopy?: boolean;
  hideNumbers?: boolean;
}) {
  const { document: doc, draft, receiptEdit } = detail;
  if (draft.kind !== 'sale') return null;
  const format = (amount?: string) => (amount ? summaryMoney(amount, doc.currency) : '—');
  const added = (receiptEdit?.changes ?? [])
    .flatMap((row) => (row.service ? [row.service] : []))
    .reverse();
  const services = [
    ...draft.lines.flatMap((line, index) =>
      (line.ancillaries ?? []).map((a) => ({
        line: index,
        when: doc.accountingDate,
        service: a.service,
        description: a.details,
        reference: a.reference,
        merchant: a.merchant,
        amount: totalMoney([a.sell, a.agencyFee]),
        fee: a.agencyFee,
        cost: a.cost,
        stage: 'At issue',
      })),
    ),
    ...added.flatMap((s) =>
      s.kind === 'ancillary'
        ? [
            {
              line: s.lineIndex,
              when: s.changeDate,
              service: s.service,
              description: undefined,
              reference: s.reference,
              merchant: s.merchant,
              amount: s.sellDelta,
              fee: s.agencyFee,
              cost: s.costDelta,
              stage: 'Added',
            },
          ]
        : [],
    ),
  ];
  const exchanges = added.filter((s) => s.kind === 'reissue');
  if (!services.length && !exchanges.length) return null;
  const showCost = !customerCopy && typeof doc.supplierAmount === 'string';
  const serviceTable = services.length > 0 && (
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Passenger</th>
          <th>Ancillary</th>
          {!customerCopy && <th>EMD / reference</th>}
          {showCost && <th className="amount">Cost</th>}
          <th className="amount">Fee included</th>
          <th className="amount">Charge · {doc.currency}</th>
          {!customerCopy && <th className="receipt-actions-column">Actions</th>}
        </tr>
      </thead>
      <tbody>
        {services.map((s, i) => {
          const pax = draft.lines[s.line]?.passenger ?? '—';
          return (
            <tr key={i}>
              <td>
                {accountingDay(s.when)} <small className="receipt-stage">{s.stage}</small>
              </td>
              <td>{pax}</td>
              <td>
                <strong>{s.service}</strong> {s.description}
              </td>
              {!customerCopy && (
                <td>{[s.reference, s.merchant].filter(Boolean).join(' · ') || '—'}</td>
              )}
              {showCost && <td className="amount">{format(s.cost)}</td>}
              <td className="amount">{format(s.fee)}</td>
              <td className="amount">
                <strong>{format(s.amount)}</strong>
              </td>
              {!customerCopy && (
                <td className="receipt-actions-column">
                  <ReceiptSlip
                    title="Ancillary receipt"
                    receipt={doc.documentNumber}
                    label={'Print ancillary ' + String(i + 1) + ' · ' + s.service}
                    fields={[
                      ['Passenger', pax],
                      ['Date', accountingDay(s.when)],
                      ['Service', [s.service, s.description].filter(Boolean).join(' · ')],
                      ...(!hideNumbers && s.reference
                        ? [['Reference', s.reference] as [string, string]]
                        : []),
                      ['Fee included', format(s.fee)],
                      ['Charge at issue', doc.currency + ' ' + format(s.amount)],
                    ]}
                  />
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  const exchangeTable = exchanges.length > 0 && (
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Passenger</th>
          <th>Reissue</th>
          <th className="amount">Fare / tax</th>
          <th className="amount">Penalty</th>
          <th className="amount">Fee</th>
          {showCost && <th className="amount">Cost change</th>}
          <th className="amount">Charge · {doc.currency}</th>
          {!customerCopy && <th className="receipt-actions-column">Actions</th>}
        </tr>
      </thead>
      <tbody>
        {exchanges.map((s, i) => (
          <tr key={i}>
            <td>{accountingDay(s.changeDate)}</td>
            <td>{draft.lines[s.lineIndex]?.passenger}</td>
            <td>
              {!hideNumbers && (
                <div>
                  {s.originalTicket} → {s.linkedTicket} · {s.pnr}
                </div>
              )}
              Travel {accountingDay(s.travelDate)}
            </td>
            <td className="amount">
              {format(s.fareDifference)} / {format(s.taxDifference)}
            </td>
            <td className="amount">
              {customerCopy && s.penaltyBearer === 'agency'
                ? '—'
                : format(s.airlinePenalty) + ' · ' + s.penaltyBearer}
            </td>
            <td className="amount">{format(s.agencyFee)}</td>
            {showCost && <td className="amount">{format(s.costDelta)}</td>}
            <td className="amount">
              <strong>{format(s.sellDelta)}</strong>
            </td>
            {!customerCopy && (
              <td className="receipt-actions-column">
                <ReceiptSlip
                  title="Reissue receipt"
                  receipt={doc.documentNumber}
                  label={'Print reissue ' + String(i + 1)}
                  fields={[
                    ['Passenger', draft.lines[s.lineIndex]?.passenger ?? '—'],
                    ['Reissued', accountingDay(s.changeDate)],
                    ...(!hideNumbers
                      ? ([
                          ['Ticket change', s.originalTicket + ' → ' + s.linkedTicket],
                          ['PNR', s.pnr],
                        ] as [string, string][])
                      : []),
                    ['Travel date', accountingDay(s.travelDate)],
                    ['Fare difference', format(s.fareDifference)],
                    ['Tax difference', format(s.taxDifference)],
                    ...(s.penaltyBearer === 'customer'
                      ? [['Airline penalty', format(s.airlinePenalty)] as [string, string]]
                      : []),
                    ['Fee included', format(s.agencyFee)],
                    ['Charge', doc.currency + ' ' + format(s.sellDelta)],
                  ]}
                />
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (customerCopy)
    return (
      <>
        <h3>Services included in the selling total</h3>
        {serviceTable}
        {exchangeTable}
      </>
    );
  return (
    <>
      {serviceTable && (
        <Panel title={'Ancillaries · ' + String(services.length)} icon={<BaggageClaim size={17} />}>
          <div className="table-region">{serviceTable}</div>
        </Panel>
      )}
      {exchangeTable && (
        <Panel title="Reissue history" icon={<Repeat2 size={17} />}>
          <div className="table-region">{exchangeTable}</div>
        </Panel>
      )}
    </>
  );
}
