'use client';

import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { useState, type SubmitEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowDownToLine, CodeXml, Link2, RefreshCw, Search } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  sabreListQuerySchema,
  sabreLookupSchema,
  sabreObservationIdSchema,
  type SabreDetail,
  type SabreDiagnostics,
  type SabreIndex,
  type SabreLookup,
  type SabreObservation,
  type TicketSaleDraft,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay, eventTime, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketEditor } from './ticket-editor';
import { SabreReceiptInbox } from './sabre-receipt-inbox';
import { IurInbox } from './sabre-iur';
import { RuntimePanel } from './runtime-panel';
import { ticketPath } from './ticketing-data';

const path = ticketPath + '/sabre';
const explanations: Record<string, string> = {
  CERT_PREVIEW_ONLY: 'CERT observations are for verification and preview.',
  ACCOUNTING_PERMISSION_REQUIRED: 'Sale preparation and cost access are required.',
  ISSUANCE_NOT_CONFIRMED: 'The response does not confirm an issued ticket.',
  BOOKING_REFERENCE_REQUIRED: 'A supported booking reference is required for the sale.',
  CONTENT_REVIEW_REQUIRED: 'This content requires an approved accounting mapping.',
  DOCUMENT_GROUP_REVIEW_REQUIRED: 'Review repeated ticket numbers or an oversized ticket group.',
  ISSUE_EVIDENCE_REQUIRED: 'An original issue status and issue date are required.',
  ISSUING_OWNERSHIP_REQUIRED: 'The issuing PCC needs an explicit ownership mapping.',
  SOURCE_AMOUNT_REQUIRED: 'The source currency or issued amount is missing.',
  FOREIGN_CURRENCY_REVIEW_REQUIRED: 'The source currency differs from the company currency.',
  TICKET_ASSOCIATION_REQUIRED: 'Review the passenger, ticket and carrier association.',
  ADJUSTMENT_REVIEW_REQUIRED: 'An exchange, refund or void requires adjustment review.',
  SABRE_AUTH_FAILED: 'Sabre did not accept the configured credentials or token.',
  SABRE_ACCESS_DENIED: 'Sabre denied access to this service or record.',
  SABRE_NOT_FOUND: 'Sabre reported that this reference was unavailable.',
  SABRE_RATE_LIMITED: 'The request was rate limited. Retry after the limit clears.',
  SABRE_TIMEOUT: 'Sabre did not respond within the request limit.',
  SABRE_UNAVAILABLE: 'The Sabre service could not complete this request.',
  SABRE_PARTIAL: 'Sabre returned an incomplete response.',
  SABRE_RESPONSE_UNRECOGNISED: 'The response did not match the supported contract.',
  PROVIDER_PARTIAL: 'Sabre reported an error alongside the booking.',
  PROVIDER_WARNING: 'Review the provider warning before using the booking.',
  RESPONSE_LIMIT: 'The response exceeded the supported record count.',
  INVALID_DOCUMENT_NUMBER: 'Review the unsupported or missing source document number.',
};
const messageFor = (issue: string) => explanations[issue] ?? issue.replaceAll('_', ' ');
const docLink = (base: string, id: string) => base + '/ticketing/' + id;
const searchValues = (form: HTMLFormElement) =>
  Object.fromEntries(
    [...new FormData(form)].flatMap(([key, value]) =>
      typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [],
    ),
  );

export function SabreImports({ base, developer = false }: { base: string; developer?: boolean }) {
  const { caps, generation, scope, timezone } = useCompany();
  const params = useSearchParams();
  const canFetch = caps.permissions.includes('travel.ticketing.draft');
  const canDiagnose = canFetch && caps.permissions.includes('travel.ticketing.cost');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState(
    () => sabreObservationIdSchema.safeParse({ id: params.get('observation') }).data?.id ?? '',
  );
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState('');
  const [error, setError] = useState<unknown>();
  const [noBookingNotice, setNoBookingNotice] = useState('');
  const cursor = cursors.at(-1);
  const list = useCompanyQuery<SabreIndex>(
    path + '/search',
    {},
    !developer || canDiagnose,
    undefined,
    { ...filters, ...(cursor && { cursor }) },
  );
  const detail = useCompanyQuery<SabreDetail>(path + '/' + selected, {}, !!selected && !developer);
  const trace = useCompanyQuery<SabreDiagnostics>(
    path + '/' + selected + '/diagnostic',
    {},
    !!selected && developer && canDiagnose,
  );
  const connection = list.data?.capabilities.connection;
  const selectedObservation = developer ? trace.data?.observation : detail.data;
  const records = list.data?.items ?? [];

  async function retrieve(inputReference: string, kind: SabreLookup['kind'] = 'booking') {
    if (!connection || busy) return;
    const input = sabreLookupSchema.safeParse({
      connectionId: connection.id,
      pcc: connection.pcc,
      kind,
      reference: inputReference,
    });
    setValidation('');
    setError(undefined);
    setNoBookingNotice('');
    if (!input.success) {
      setValidation('Enter a valid Sabre PNR or order reference.');
      return;
    }
    setBusy(true);
    try {
      const observation = await erp<SabreObservation>(
        generation,
        path + '/retrieve',
        scope,
        {},
        { method: 'POST', body: input.data },
      );
      setSelected(observation.id);
      if (observation.error) setNoBookingNotice(messageFor(observation.error));
      await list.refetch();
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }

  async function link(documentId: string) {
    setError(undefined);
    setBusy(true);
    try {
      await erp(
        generation,
        path + '/' + selected + '/link',
        scope,
        {},
        { method: 'POST', body: { documentId } },
      );
      await Promise.all([list.refetch(), detail.refetch()]);
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }

  function search(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation('');
    const next = searchValues(event.currentTarget);
    if (!sabreListQuerySchema.safeParse(next).success) {
      setValidation('Check the reference or dates.');
      return;
    }
    setCursors([]);
    setFilters(next);
  }

  if (developer && !canDiagnose)
    return (
      <Notice title="Access restricted" tone="error">
        Preparing sales and viewing costs are required to open Sabre diagnostics.
      </Notice>
    );

  return (
    <div className="stack sabre-workspace">
      <PageHeading
        title={developer ? 'Developer Hub' : 'Sabre Imports'}
        subtitle={
          developer
            ? 'Service health and redacted Sabre responses for this company.'
            : 'Retrieve a known booking and review its issued tickets before creating a sale.'
        }
        actions={
          <>
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/settings#sabre'}>Sabre settings</WorkspaceLink>
            </Button>
            <Button asChild variant="outline">
              <WorkspaceLink href={docLink(base, developer ? 'sabre' : 'new-sale')}>
                {developer ? 'Sabre Imports' : 'New Receipt'}
              </WorkspaceLink>
            </Button>
          </>
        }
      />
      {developer && (
        <RuntimePanel
          base={base}
          sabre={
            list.error
              ? 'Unavailable'
              : !list.data
                ? 'Checking…'
                : connection
                  ? connection.environment + ' configured'
                  : 'Not configured'
          }
        />
      )}
      {developer && <SabreReceiptInbox base={base} diagnostics />}
      {developer && <IurInbox base={base} diagnostics />}
      {list.error && <Failure error={list.error} />}
      {error !== undefined && <Failure error={error} />}
      {validation && <Notice title={validation} tone="error" />}
      {noBookingNotice && <Notice title={noBookingNotice} tone="warning" />}
      {list.isPending && <Notice title="Loading Sabre connection" />}
      {list.data && !connection && (
        <Notice title="Sabre connection unavailable">
          {list.data.capabilities.missingFields.length
            ? 'Check ' +
              list.data.capabilities.missingFields.join(', ') +
              ' in the backend configuration.'
            : 'Configure a Sabre connection for this legal company.'}
        </Notice>
      )}
      {connection && (
        <>
          {!developer && canFetch && (
            <Panel
              title="Retrieve a known booking"
              aside={
                <span className="mono">
                  {connection.environment} · {connection.pcc}
                </span>
              }
            >
              <form
                className="report-filters sabre-filters"
                onSubmit={(event) => {
                  event.preventDefault();
                  void retrieve(reference);
                }}
              >
                <label>
                  PNR or order reference
                  <input
                    value={reference}
                    maxLength={70}
                    required
                    autoComplete="off"
                    onChange={(event) => {
                      setReference(event.target.value);
                    }}
                  />
                </label>
                <Button type="submit" disabled={busy || connection.restMode === 'DISABLED'}>
                  <ArrowDownToLine size={16} /> {busy ? 'Working…' : 'Fetch booking'}
                </Button>
              </form>
            </Panel>
          )}
          <Panel title={developer ? 'Response history' : 'Import history'}>
            <form className="report-filters sabre-filters" onSubmit={search}>
              <label>
                Reference
                <input name="reference" maxLength={70} />
              </label>
              <label>
                Retrieved from (UTC)
                <DateInput type="date" name="from" timeZone="UTC" />
              </label>
              <label>
                Retrieved to (UTC)
                <DateInput type="date" name="to" timeZone="UTC" />
              </label>
              <label>
                Outcome
                <select name="status">
                  <option value="">All</option>
                  <option value="observed">Retrieved</option>
                  <option value="failed">Needs attention</option>
                </select>
              </label>
              <Button type="submit" variant="outline">
                <Search size={15} /> Filter
              </Button>
            </form>
            <div className="table-region" tabIndex={0} aria-label="Sabre observations">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">PCC</th>
                    <th scope="col">Retrieved</th>
                    <th scope="col">Documents</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((row) => (
                    <tr key={row.id}>
                      <td className="mono">{row.reference}</td>
                      <td>{row.pcc}</td>
                      <td>{eventTime(row.fetchedAt, timezone)}</td>
                      <td>{row.booking?.documents.length ?? '—'}</td>
                      <td>
                        {row.error
                          ? messageFor(row.error)
                          : !developer && row.linkedSaleId
                            ? 'Linked'
                            : row.booking?.ticketed
                              ? 'Retrieved'
                              : 'Issuance unconfirmed'}
                      </td>
                      <td>
                        <Button
                          type="button"
                          variant="outline"
                          aria-pressed={selected === row.id}
                          onClick={() => {
                            setSelected(row.id);
                            setNoBookingNotice('');
                            setError(undefined);
                          }}
                        >
                          {developer ? 'View response' : 'Review'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!records.length && (
              <div className="panel-body">
                <Notice title="No observations match these filters" />
              </div>
            )}
            <div className="pagination">
              <Button
                variant="outline"
                disabled={!cursors.length || list.isFetching}
                onClick={() => {
                  setCursors(cursors.slice(0, -1));
                }}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                disabled={!list.data?.nextCursor || list.isFetching}
                onClick={() => {
                  if (list.data?.nextCursor) setCursors([...cursors, list.data.nextCursor]);
                }}
              >
                Next
              </Button>
            </div>
          </Panel>
        </>
      )}
      {(detail.error ?? trace.error) && <Failure error={detail.error ?? trace.error} />}
      {selected && !selectedObservation && (developer ? trace.isPending : detail.isPending) && (
        <Notice title="Loading observation" />
      )}
      {developer && trace.data && (
        <Panel title="Sabre response" aside={<CodeXml size={17} aria-hidden="true" />}>
          <div className="panel-body stack">
            <p>
              {trace.data.observation.service} · {trace.data.observation.environment} ·{' '}
              {eventTime(trace.data.observation.fetchedAt, timezone)} ·{' '}
              {trace.data.observation.mappingVersion}
            </p>
            {trace.data.observation.error && (
              <Notice title={messageFor(trace.data.observation.error)} tone="warning">
                {trace.data.observation.providerCode}
              </Notice>
            )}
            {trace.data.response ? (
              <pre className="sabre-json" tabIndex={0} aria-label="Redacted Sabre JSON">
                {JSON.stringify(trace.data.response, null, 2)}
              </pre>
            ) : (
              <Notice title="No provider response body is available" />
            )}
          </div>
        </Panel>
      )}
      {!developer && detail.data && (
        <ObservationReview
          base={base}
          observation={detail.data}
          busy={busy}
          onFetch={
            canFetch
              ? () => {
                  void retrieve(detail.data.reference, detail.data.kind);
                }
              : undefined
          }
          onLink={(id) => {
            void link(id);
          }}
        />
      )}
      {list.data && (
        <Panel title="Connection capabilities">
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last check</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {list.data.capabilities.services.map((service) => (
                  <tr key={service.name}>
                    <td>{service.name}</td>
                    <td className="sabre-state">{service.state}</td>
                    <td>{service.checkedAt ? eventTime(service.checkedAt, timezone) : '—'}</td>
                    <td>{messageFor(service.detail)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

function ObservationReview({
  base,
  observation,
  busy,
  onFetch,
  onLink,
}: {
  base: string;
  observation: SabreDetail;
  busy: boolean;
  onFetch?: () => void;
  onLink: (id: string) => void;
}) {
  const booking = observation.booking;
  return (
    <Panel
      title={'Review ' + observation.reference}
      aside={
        onFetch && (
          <Button variant="outline" onClick={onFetch} disabled={busy}>
            <RefreshCw size={15} /> {observation.error ? 'Retry' : 'Refresh'}
          </Button>
        )
      }
    >
      <div className="panel-body stack">
        {observation.linkedSaleId && (
          <Notice title="Existing sale linked" tone="success">
            <WorkspaceLink className="text-link" href={docLink(base, observation.linkedSaleId)}>
              Open linked sale
            </WorkspaceLink>
          </Notice>
        )}
        {observation.review.length > 0 && (
          <Notice title="Review required" tone="warning">
            <ul>
              {observation.review.map((issue) => (
                <li key={issue}>{messageFor(issue)}</li>
              ))}
            </ul>
          </Notice>
        )}
        {booking && (
          <>
            <div className="sabre-meta">
              <span>Booking {booking.locator ?? '—'}</span>
              <span>Booking PCC {booking.bookingPcc ?? '—'}</span>
              {booking.agencyCustomerNumber && (
                <span>Agency DK {booking.agencyCustomerNumber}</span>
              )}
              {observation.ensCustomer && (
                <span>
                  {observation.ensCustomer.kind === 'agent' ? 'Agent' : 'Cash customer'} ·{' '}
                  {observation.ensCustomer.code} · {observation.ensCustomer.name}
                </span>
              )}
              {observation.ensCustomer === null && <span>Customer code needs review</span>}
              <span>
                {booking.content} · {booking.travelers.length} passenger
                {booking.travelers.length === 1 ? '' : 's'}
              </span>
            </div>
            {booking.flights.length > 0 && (
              <ul className="sabre-segments">
                {booking.flights.map((flight) => (
                  <li key={flight.index}>
                    {flight.origin ?? '—'} → {flight.destination ?? '—'} · {flight.marketingCarrier}{' '}
                    {flight.flightNumber} ·{' '}
                    {flight.departureDate ? accountingDay(flight.departureDate) : '—'}
                  </li>
                ))}
              </ul>
            )}
            <div className="table-region" tabIndex={0} aria-label="Observed Sabre documents">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Document</th>
                    <th scope="col">Passenger</th>
                    <th scope="col">Type</th>
                    <th scope="col">Issue date</th>
                    <th scope="col">Issuing PCC</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="amount">
                      Source total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {booking.documents.map((doc, index) => (
                    <tr key={doc.number + '-' + String(index)}>
                      <td className="mono">{doc.number}</td>
                      <td>
                        {doc.travelerIndex === null
                          ? '—'
                          : (booking.travelers[doc.travelerIndex]?.name ?? '—')}
                      </td>
                      <td>{doc.kind}</td>
                      <td>{doc.issueDate ? accountingDay(doc.issueDate) : '—'}</td>
                      <td>{doc.issuingPcc ?? '—'}</td>
                      <td>{doc.status ?? 'Unconfirmed'}</td>
                      <td className="amount">
                        {doc.total && doc.currency ? doc.currency + ' ' + exact(doc.total) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {!observation.linkedSaleId && observation.candidates.length > 0 && (
          <div className="stack">
            <h3>Existing sale candidates</h3>
            {observation.candidates.map((candidate) => (
              <div className="actions" key={candidate.id}>
                <WorkspaceLink className="text-link" href={docLink(base, candidate.id)}>
                  {candidate.documentNumber ?? 'Draft ' + candidate.id.slice(-6)}
                </WorkspaceLink>
                <span>
                  {candidate.pnr} · {candidate.status} ·{' '}
                  {candidate.exact ? 'Verified ticket and booking match' : 'Possible match'}
                </span>
                {candidate.exact && observation.canApply && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      onLink(candidate.id);
                    }}
                  >
                    <Link2 size={15} /> Link Existing Sale
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {observation.readyForDraft && (
          <div className="actions">
            <Button asChild>
              <WorkspaceLink href={docLink(base, 'sabre-draft-' + observation.id)}>
                Review in New Receipt
              </WorkspaceLink>
            </Button>
            <span className="muted">
              Select the billed customer, supplier, source and route, then enter selling and cost
              amounts.
            </span>
          </div>
        )}
      </div>
    </Panel>
  );
}

export function SabreSaleEditor({ base, observationId }: { base: string; observationId: string }) {
  const { timezone, company } = useCompany();
  const result = useCompanyQuery<SabreDetail>(path + '/' + observationId);
  if (result.error) return <Failure error={result.error} />;
  const observation = result.data;
  if (!observation) return <Notice title="Loading Sabre observation" />;
  if (!observation.readyForDraft || !observation.booking?.locator)
    return (
      <Notice title="Sabre review is required">
        <WorkspaceLink className="text-link" href={docLink(base, 'sabre')}>
          Return to Sabre Imports
        </WorkspaceLink>
      </Notice>
    );
  const today = localDay(timezone);
  const draft: TicketSaleDraft = {
    kind: 'sale',
    settlement: 'supplier_credit',
    customerId: observation.suggestedCustomerId ?? '',
    supplierId: '',
    currency: company.baseCurrency,
    accountingDate: today,
    businessDate: today,
    travelDate:
      observation.booking.flights.find((flight) => flight.departureDate)?.departureDate ?? '',
    pnr: observation.booking.locator,
    sector: '',
    purchaseSource: '',
    settlementReference: '',
    lines: observation.draftLines.map((line) => ({ ...line, sell: '', cost: '', supplierTax: '' })),
  };
  return (
    <div className="stack">
      <Notice title={'Sabre booking ' + observation.booking.locator}>
        Review the linked ticket identities and select the company accounting details before saving.
      </Notice>
      <TicketEditor base={base} kind="sale" initial={draft} sabreObservationId={observationId} />
    </div>
  );
}
