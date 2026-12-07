'use client';
import WorkspaceLink from '@/shared/workspace-link';

import { useRef, useState } from 'react';
import { z } from 'zod';
import {
  ticketCompareDatesSchema,
  type TicketCompareDatabase,
  type TicketRefundCompareDatabase,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { DateFields } from '@/features/reports/report-controls';
import { reconcileAirline } from './matching';
import { BspEvidencePanel } from './bsp-evidence';
import { BspImport } from './bsp-import';
import type { AirlineStatement } from './bsp-report';
import { EvidenceExport, EvidenceList, StatementInput } from './review-controls';
import { airlineRow, evidenceScope, readEvidence } from './statement-files';

const columns = Object.keys(airlineRow.shape);
const ticketing = 'travel/ticketing';
const memoSchema = z.strictObject({
  status: z.enum(['open', 'disputed', 'resolved']),
  evidence: z.string().max(160),
});
type Memo = z.output<typeof memoSchema>;
const savedReview = evidenceScope.extend({
  type: z.literal('airline-review'),
  source: z.string(),
  channel: z.enum(['bsp', 'direct']),
  statement: z.object({ sha256: z.string(), mappingDigest: z.string().optional() }),
  memo: z.record(z.string(), memoSchema),
});

export function AirlineReview({ base }: { base: string }) {
  const { timezone, company } = useCompany();
  const today = localDay(timezone);
  const [dates, setDates] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const [channel, setChannel] = useState('bsp');
  const [statement, setStatement] = useState<AirlineStatement | null>(null);
  const [applied, setApplied] = useState<typeof dates | null>(null);
  const [source, setSource] = useState('');
  const [memo, setMemo] = useState<Record<string, Memo>>({});
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const revision = useRef(0);
  const sales = useCompanyQuery<TicketCompareDatabase>(
    ticketing + '/compare',
    applied ?? {},
    Boolean(applied),
  );
  const refunds = useCompanyQuery<TicketRefundCompareDatabase>(
    ticketing + '/refunds/compare',
    applied ?? {},
    Boolean(applied),
  );
  const tickets = [
    ...(sales.data?.rows ?? []).map((row) => ({ ...row, kind: 'sale' as const })),
    ...(refunds.data?.rows ?? []).map((row) => ({ ...row, kind: 'refund' as const })),
  ];
  const sources = [...new Set(tickets.map((row) => row.source))].sort();
  const evidence =
    applied &&
    statement &&
    source &&
    sales.isSuccess &&
    refunds.isSuccess &&
    !sales.isFetching &&
    !refunds.isFetching
      ? reconcileAirline(
          statement.rows,
          tickets.filter((row) => source === '*' || row.source === source),
          today,
        )
      : null;
  const hasIssue = (result: NonNullable<typeof evidence>['results'][number]) =>
    result.row.kind === 'debit_memo'
      ? memo[result.row.reference]?.status !== 'resolved' ||
        !memo[result.row.reference]?.evidence.trim()
      : result.variance !== '0' ||
        [result.commission, result.override].some(
          (item) => item !== null && item.difference !== '0',
        );
  const outstanding = evidence
    ? evidence.unbilled.length +
      evidence.results.filter(hasIssue).length +
      (statement?.bsp?.unmapped.length ?? 0)
    : 0;
  const invalidDate = !ticketCompareDatesSchema.safeParse(dates).success;

  function clearMemos() {
    revision.current += 1;
    setMemo({});
    setRestoreError(false);
  }

  function reset() {
    setApplied(null);
    setSource('');
    clearMemos();
  }

  async function restoreMemos(file: File) {
    if (!applied || !statement) return;
    const version = revision.current;
    setRestoring(true);
    setRestoreError(false);
    try {
      const data = savedReview.parse((await readEvidence(file)).payload);
      if (
        data.companyId !== company.id ||
        data.tenantId !== company.tenantId ||
        data.channel !== channel ||
        data.source !== source ||
        data.period.from !== applied.from ||
        data.period.to !== applied.to ||
        data.statement.sha256 !== statement.sha256 ||
        data.statement.mappingDigest !== statement.bsp?.mappingDigest
      )
        throw new Error();
      const memoRefs = new Set(
        statement.rows
          .filter(({ kind }) => kind === 'debit_memo')
          .map(({ reference }) => reference),
      );
      if (revision.current === version) {
        setMemo(
          Object.fromEntries(
            Object.entries(data.memo).filter(([reference]) => memoRefs.has(reference)),
          ),
        );
      }
    } catch {
      if (revision.current === version) setRestoreError(true);
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="stack">
      <PageHeading
        title="BSP and airline reconciliation"
        subtitle="Compare billing against posted ticket costs and supplier refund drafts."
      />
      <Panel title="ERP comparison scope">
        <form
          className="panel-body finance-review-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (invalidDate) return;
            setApplied(dates);
            if (applied) {
              void sales.refetch();
              void refunds.refetch();
            }
          }}
        >
          <DateFields
            dates={dates}
            onChange={(value) => {
              setDates(value);
              reset();
            }}
          />
          <label>
            Settlement channel
            <select
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value);
                reset();
                setStatement(null);
              }}
            >
              <option value="bsp">IATA BSP</option>
              <option value="direct">Direct airline</option>
            </select>
          </label>
          <Button
            type="submit"
            disabled={invalidDate || (Boolean(applied) && (sales.isFetching || refunds.isFetching))}
          >
            Load ERP records
          </Button>
        </form>
        {invalidDate && (
          <Notice title="Choose a valid date range" tone="error">
            The range can span up to 366 days.
          </Notice>
        )}
        {(sales.error ?? refunds.error) && <Failure error={sales.error ?? refunds.error} />}
        {applied && sales.isSuccess && refunds.isSuccess && (
          <div className="panel-body">
            <label>
              ERP purchase source
              <select
                value={source}
                onChange={(event) => {
                  setSource(event.target.value);
                  clearMemos();
                }}
              >
                <option value="">Select the source for this billing file</option>
                {sources.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
                {!sources.length && <option value="*">No ERP records in this date range</option>}
              </select>
            </label>
          </div>
        )}
      </Panel>
      {channel === 'bsp' && <BspEvidencePanel />}
      {channel === 'bsp' && (
        <BspImport
          settingsHref={base + '/settings#bsplink'}
          statement={statement}
          onApply={(value) => {
            setStatement(value);
            clearMemos();
          }}
        />
      )}
      <StatementInput
        title="Airline billing"
        schema={airlineRow}
        columns={columns}
        statement={statement?.bsp ? null : statement}
        onChange={(value) => {
          setStatement(value);
          clearMemos();
        }}
        help="Use one file per settlement channel and source. Enter sale, refund or debit_memo and use the ERP ticket issuer code in the carrier column. Use unsigned amounts on the same basis as ERP supplier costs. Reference the billing line and any incentive agreement in the evidence column."
      />
      {evidence && applied && statement && (
        <>
          <Panel
            title="Billing review"
            aside={
              <EvidenceExport
                name="airline-review"
                period={applied}
                payload={{
                  channel,
                  source,
                  statement: {
                    name: statement.name,
                    sha256: statement.sha256,
                    mappingDigest: statement.bsp?.mappingDigest,
                  },
                  bspReport: statement.bsp,
                  ...evidence,
                  memo,
                  outstanding,
                }}
              />
            }
          >
            <div className="panel-body stack">
              <p>
                {evidence.results.length} billing lines · {outstanding} open exceptions
              </p>
              {evidence.results.some(({ row }) => row.kind === 'debit_memo') && (
                <label>
                  Restore debit memo evidence
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={restoring}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (file) void restoreMemos(file);
                    }}
                  />
                </label>
              )}
              {restoreError && (
                <Notice title="Debit memo evidence could not be restored" tone="error">
                  Use an export from the same company, date range, source and billing file.
                </Notice>
              )}
              <label className="finance-review-check">
                <input
                  type="checkbox"
                  checked={onlyOpen}
                  onChange={(event) => {
                    setOnlyOpen(event.target.checked);
                  }}
                />{' '}
                Show open exceptions only
              </label>
              <div className="table-region finance-review-table">
                <table aria-label="Airline billing review">
                  <thead>
                    <tr>
                      <th scope="col">Billing line</th>
                      <th scope="col">ERP evidence</th>
                      <th scope="col">Billed / variance</th>
                      <th scope="col">Commission / override</th>
                      <th scope="col">Review</th>
                    </tr>
                  </thead>
                  <tbody>
                    <EvidenceList
                      columns={5}
                      rows={evidence.results.filter((result) => !onlyOpen || hasIssue(result))}
                      render={(result) => {
                        const { row } = result;
                        const state = memo[row.reference] ?? { status: 'open', evidence: '' };
                        const updateMemo = (value: Memo) => {
                          setMemo((previous) => ({ ...previous, [row.reference]: value }));
                        };
                        return (
                          <tr key={row.reference}>
                            <td>
                              <strong>{row.reference}</strong>
                              <br />
                              {row.kind.replaceAll('_', ' ')} · {accountingDay(row.date)}
                              <br />
                              {row.carrier} {row.ticket}
                              <br />
                              <small>{row.evidence}</small>
                            </td>
                            <td>
                              {result.candidates.map((item) => (
                                <div
                                  key={'refundId' in item ? `${item.id}/${item.refundId}` : item.id}
                                >
                                  <WorkspaceLink href={base + '/ticketing/' + item.documentId}>
                                    {item.receiptNumber}
                                  </WorkspaceLink>
                                  {'refundReference' in item && (
                                    <> · {item.refundReference} (draft)</>
                                  )}
                                  <br />
                                  {item.cost ?? 'Amount unavailable'} {item.currency}
                                </div>
                              ))}
                            </td>
                            <td>
                              {row.amount} {row.currency}
                              <br />
                              {result.variance === null ? '—' : `${result.variance} variance`}
                            </td>
                            <td>
                              {result.commission && (
                                <>
                                  Commission {result.commission.difference ?? '—'} ·{' '}
                                  {result.commission.explanation}
                                  <br />
                                  <small>
                                    {row.expected_commission || '—'} expected /{' '}
                                    {row.billed_commission || '—'} billed
                                  </small>
                                  <br />
                                </>
                              )}
                              {result.override && (
                                <>
                                  Override {result.override.difference ?? '—'} ·{' '}
                                  {result.override.explanation}
                                  <br />
                                  <small>
                                    {row.expected_override || '—'} expected /{' '}
                                    {row.billed_override || '—'} billed
                                  </small>
                                </>
                              )}
                            </td>
                            <td>
                              {result.explanation}
                              {row.kind === 'debit_memo' && (
                                <div className="stack">
                                  <small>
                                    Dispute deadline {row.dispute_deadline || 'unverified'}
                                  </small>
                                  <label>
                                    Memo status
                                    <select
                                      disabled={restoring}
                                      value={state.status}
                                      onChange={(event) => {
                                        updateMemo({
                                          ...state,
                                          status: event.target.value as Memo['status'],
                                        });
                                      }}
                                    >
                                      <option value="open">Open</option>
                                      <option value="disputed">Disputed</option>
                                      <option value="resolved">Resolved</option>
                                    </select>
                                  </label>
                                  <label>
                                    Dispute or resolution evidence
                                    <input
                                      disabled={restoring}
                                      maxLength={160}
                                      value={state.evidence}
                                      onChange={(event) => {
                                        updateMemo({ ...state, evidence: event.target.value });
                                      }}
                                    />
                                  </label>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      }}
                    />
                  </tbody>
                </table>
              </div>
            </div>
          </Panel>
          {statement.bsp && statement.bsp.unmapped.length > 0 && (
            <Panel title="BSPlink rows requiring separate review">
              <div className="panel-body stack">
                <p>
                  {statement.bsp.unmapped.length} rows have an unsupported or missing transaction
                  type.
                </p>
                <EvidenceList
                  rows={statement.bsp.unmapped}
                  render={(row) => (
                    <p key={row.location}>
                      {row.location} · {row.kind || 'Type missing'}
                      {row.reference && <> · {row.reference}</>}
                    </p>
                  )}
                />
              </div>
            </Panel>
          )}
          {evidence.unbilled.length > 0 && (
            <Panel title="ERP records missing from billing">
              <div className="panel-body stack">
                <EvidenceList
                  rows={evidence.unbilled}
                  render={(row) => (
                    <p key={'refundId' in row ? `${row.id}/${row.refundId}` : row.id}>
                      <WorkspaceLink href={base + '/ticketing/' + row.documentId}>
                        {row.receiptNumber}
                      </WorkspaceLink>{' '}
                      · {row.issuer} {row.ticketNumber} ·{' '}
                      {row.kind === 'refund' ? 'Refund draft' : 'Sale'} · {accountingDay(row.date)}
                    </p>
                  )}
                />
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
