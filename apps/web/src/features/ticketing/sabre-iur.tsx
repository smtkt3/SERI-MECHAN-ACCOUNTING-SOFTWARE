'use client';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { iurCanPrepare, type IurItem, type IurPage, type TicketSaleDraft } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { eventTime, localDay } from '@/shared/format';
import { Failure, Notice, Panel } from '@/shared/ui';
import { Button } from '@erp/ui/button';
import { ticketPath } from './ticketing-data';
import { TicketEditor } from './ticket-editor';

const types: Record<string, string> = {
  '1': 'Ticket invoice',
  '2': 'Invoice only',
  '3': 'Itinerary',
  '4': 'Boarding pass',
  '5': 'Ticket void',
  A: 'EMD',
  B: 'Ticket and EMD',
  C: 'EMD void',
  F: 'Ticket void',
  G: 'EMD void',
  T: 'NDC ticket',
  E: 'NDC EMD',
  N: 'NDC ticket and EMD',
};
export function IurInbox({ base, diagnostics = false }: { base: string; diagnostics?: boolean }) {
  const { timezone } = useCompany();
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const result = useCompanyQuery<IurPage>(
    ticketPath + '/iur',
    cursor ? { cursor } : {},
    true,
    (data) => (data?.enabled && !cursor ? 2000 : false),
    undefined,
    (data) => (data?.enabled === false ? 15_000 : 0),
  );
  if (result.error) return <Failure error={result.error} />;
  if (!result.data || (!diagnostics && !result.data.enabled)) return null;
  const { items, enabled, nextCursor } = result.data;
  return (
    <Panel title="Sabre IUR deliveries">
      <div className="panel-body stack">
        {!enabled ? (
          <Notice title="IUR feed is unconfigured" />
        ) : !items.length ? (
          <p>Waiting for the first office IUR file.</p>
        ) : (
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Received</th>
                  <th>PNR</th>
                  <th>Document</th>
                  <th>Bill to</th>
                  <th>Receipt</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>{eventTime(item.receivedAt, timezone)}</td>
                    <td>{item.record.reference ?? 'Unknown'}</td>
                    <td>{types[item.record.transaction ?? ''] ?? 'Unrecognized record'}</td>
                    <td>
                      {item.customer
                        ? (item.customer.kind === 'agent' ? 'Agent' : 'Cash customer') +
                          ' · ' +
                          item.customer.code
                        : 'Needs review'}
                    </td>
                    <td>
                      <WorkspaceLink
                        className="text-link"
                        href={base + '/ticketing/' + (item.saleId ?? 'iur-' + item.id)}
                      >
                        {item.saleId ? 'Open receipt' : 'Review IUR'}
                      </WorkspaceLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(pages.length > 0 || nextCursor) && (
          <div className="actions">
            <Button
              variant="outline"
              disabled={!pages.length}
              onClick={() => {
                setPages(pages.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!nextCursor}
              onClick={() => {
                if (nextCursor) setPages([...pages, nextCursor]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}
const reasons: Record<string, string> = {
  layout: 'Unrecognized or incomplete record layout',
  counts: 'Declared record counts differ from the file',
  ticket: 'Incomplete or ambiguous ticket details',
  customer: 'Conflicting or unreadable customer codes',
  exchange: 'Exchange or original-issue reference present',
  conjunction: 'Conjunction tickets require review',
  reprint: 'Previously invoiced, reprinted or duplicate Sabre document',
  'mixed-documents': 'Contains an EMD',
};
export function IurReview({ base, id }: { base: string; id: string }) {
  const { company, timezone, caps } = useCompany();
  const result = useCompanyQuery<IurItem>(ticketPath + '/iur/' + id);
  const [confirmed, setConfirmed] = useState(false);
  if (result.error) return <Failure error={result.error} />;
  const item = result.data;
  if (!item) return <Notice title="Loading IUR delivery" />;
  const { record, customer } = item;
  const permitted =
    caps.permissions.includes('travel.ticketing.draft') &&
    caps.permissions.includes('travel.ticketing.cost');
  const today = localDay(timezone);
  const draft: TicketSaleDraft = {
    kind: 'sale',
    settlement: 'supplier_credit',
    currency: company.baseCurrency,
    customerId: customer?.id ?? '',
    supplierId: '',
    accountingDate: today,
    businessDate: today,
    travelDate: '',
    pnr: record.reference ?? '',
    sector: '',
    purchaseSource: '',
    settlementReference: '',
    lines: record.tickets.map((t) => ({
      passenger: t.passenger,
      category: t.category,
      issuer: '',
      carrier: t.carrier,
      ticketNumber: t.serial,
      sell: '',
      cost: '',
      supplierTax: '',
    })),
  };
  return (
    <div className="stack">
      <Panel title={'IUR review · ' + (record.reference ?? 'Unknown PNR')}>
        <div className="panel-body stack">
          <p>
            {item.environment} · {types[record.transaction ?? ''] ?? 'Unknown document'} ·{' '}
            {eventTime(item.receivedAt, timezone)}
          </p>
          <p>
            {customer
              ? (customer.kind === 'agent' ? 'Agent' : 'Cash customer') +
                ' · ' +
                customer.code +
                ' · ' +
                customer.name
              : 'Customer needs review'}
            {!customer && record.customerCodes.length
              ? ' · ' + record.customerCodes.join(', ')
              : ''}
          </p>
          {record.warnings.map((w) => (
            <p key={w}>{reasons[w]}</p>
          ))}
          {record.tickets.length > 0 && (
            <div className="table-region">
              <table>
                <thead>
                  <tr>
                    <th>Passenger</th>
                    <th>Carrier</th>
                    <th>Ticket serial</th>
                  </tr>
                </thead>
                <tbody>
                  {record.tickets.map((t, i) => (
                    <tr key={i}>
                      <td>{t.passenger}</td>
                      <td>{t.carrier}</td>
                      <td className="mono">{t.serial}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {item.saleId ? (
            <WorkspaceLink className="text-link" href={base + '/ticketing/' + item.saleId}>
              Open linked receipt
            </WorkspaceLink>
          ) : iurCanPrepare(item) && permitted ? (
            <label>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => {
                  setConfirmed(e.target.checked);
                }}
              />{' '}
              I verified this is an original ticket sale. Prepare receipt.
            </label>
          ) : (
            <p>
              {item.environment === 'CERT'
                ? 'CERT preview only.'
                : 'This delivery requires review before receipt preparation.'}
            </p>
          )}
        </div>
      </Panel>
      {confirmed && iurCanPrepare(item) && permitted && (
        <>
          <Notice title="Complete the ticket number and accounting details">
            Enter the verified three-digit issuer and full 13-digit ticket number for each serial.
            Confirm the billed party, selling price and supplier cost.
          </Notice>
          <TicketEditor key={item.id} base={base} kind="sale" initial={draft} iurFileId={id} />
        </>
      )}
    </div>
  );
}
