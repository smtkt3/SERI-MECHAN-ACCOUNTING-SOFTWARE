'use client';
import WorkspaceLink from '@/shared/workspace-link';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  accountLedgerQuerySchema,
  ticketCompareDatesSchema,
  type AccountDto,
  type AccountLedgerReport,
  type LedgerMovement,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { DateFields } from '@/features/reports/report-controls';
import { reconcileBank, reconcileGateway } from './matching';
import { EvidenceExport, EvidenceList, StatementInput } from './review-controls';
import {
  bankRow,
  gatewayRow,
  type BankRow,
  type GatewayRow,
  type Statement,
} from './statement-files';

const bankColumns = Object.keys(bankRow.shape);
const gatewayColumns = Object.keys(gatewayRow.shape);

export function BankReview({ base }: { base: string }) {
  const { company, timezone, profile, scope, generation } = useCompany();
  const today = localDay(timezone);
  const [dates, setDates] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const [account, setAccount] = useState<AccountDto>();
  const [search, setSearch] = useState('');
  const [bank, setBank] = useState<Statement<BankRow> | null>(null);
  const [gateway, setGateway] = useState<Statement<GatewayRow> | null>(null);
  const [run, setRun] = useState(0);
  const [review, setReview] = useState<Record<string, string | undefined>>({});
  const [onlyOpen, setOnlyOpen] = useState(false);
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    isPostingAccount: 'true',
    ...(search.trim() && { search: search.trim() }),
  });
  const banks = (accounts.data?.items ?? []).filter(
    ({ accountSubtype, isControlAccount }) =>
      accountSubtype === 'bank_account' && !isControlAccount,
  );
  const accountId = account?.id ?? '';
  const currency = account?.currencyCode ?? company.baseCurrency;
  const dateValid = ticketCompareDatesSchema.safeParse(dates).success;
  const queryValid =
    dateValid && accountLedgerQuerySchema.safeParse({ ...dates, accountId }).success;
  const dateMismatch = bank?.rows.some(({ date }) => date < dates.from || date > dates.to);
  const currencyMismatch = bank?.rows.some((row) => row.currency !== currency);
  const ledger = useQuery({
    queryKey: [
      'bank-review',
      profile.id,
      generation,
      scope.tenantId,
      scope.companyId,
      accountId,
      dates,
      run,
    ],
    enabled: Boolean(run) && queryValid && Boolean(bank),
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      let result: AccountLedgerReport | undefined;
      let cursor: string | null = null;
      const items: LedgerMovement[] = [];
      do {
        const page: AccountLedgerReport = await erp(
          generation,
          ledgerPath + '/account',
          scope,
          {
            ...dates,
            accountId,
            limit: '100',
            ...(cursor && { cursor }),
          },
          { signal },
        );
        if (result && page.ledgerVersion !== result.ledgerVersion)
          throw new Error('The ledger changed during loading. Run the review again.');
        result = page;
        items.push(...page.items);
        cursor = page.nextCursor;
        if (cursor && items.length >= 5000)
          throw new Error('Choose a shorter range with at most 5,000 ledger entries.');
      } while (cursor);
      return { ...result, items };
    },
  });
  const movements = ledger.data?.items;
  const matched = useMemo(
    () => (bank && movements && run ? reconcileBank(bank.rows, movements) : []),
    [bank, movements, run],
  );
  const payouts = useMemo(
    () => (gateway && bank && movements && run ? reconcileGateway(gateway.rows, bank.rows) : []),
    [gateway, bank, movements, run],
  );
  const confirmation = (type: string, reference: string) => review[type + '/' + reference];
  const outstandingBank = matched.filter(({ row }) => !confirmation('bank', row.reference)).length;
  const outstandingPayouts = payouts.filter(
    ({ reference }) => !confirmation('payout', reference),
  ).length;
  const confirmedLines = new Set(
    matched.flatMap(({ row, candidates }) =>
      confirmation('bank', row.reference) ? candidates.map(({ id }) => id) : [],
    ),
  );
  const unmatchedLedger = ledger.data?.items.filter(({ id }) => !confirmedLines.has(id)) ?? [];
  const outstanding = outstandingBank + outstandingPayouts + unmatchedLedger.length;

  function reset() {
    setRun(0);
    setReview({});
  }
  function confirm(type: string, reference: string, checked: boolean) {
    setReview((previous) => ({
      ...previous,
      [type + '/' + reference]: checked ? new Date().toISOString() : undefined,
    }));
  }
  const reviewCheck = (type: string, reference: string, eligible: boolean) =>
    eligible && (
      <label className="finance-review-check">
        <input
          type="checkbox"
          aria-label={`Confirm ${reference}`}
          checked={Boolean(confirmation(type, reference))}
          onChange={(event) => {
            confirm(type, reference, event.target.checked);
          }}
        />{' '}
        Confirm match
      </label>
    );

  return (
    <div className="stack">
      <PageHeading
        title="Bank and gateway matching"
        subtitle="Compare statement movements with posted bank activity and review payment batches."
      />
      <Panel title="Bank ledger scope">
        <form
          className="panel-body finance-review-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (!bank || !queryValid || dateMismatch || currencyMismatch || ledger.isFetching)
              return;
            setReview({});
            setRun(Date.now());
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
            Find bank account
            <input
              maxLength={100}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
          <label>
            Bank account
            <select
              value={accountId}
              onChange={(event) => {
                setAccount(banks.find(({ id }) => id === event.target.value));
                reset();
              }}
            >
              <option value="">Select bank account</option>
              {account && !banks.some(({ id }) => id === account.id) && (
                <option value={account.id}>
                  {account.code} · {account.name}
                </option>
              )}
              {banks.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code} · {item.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="submit"
            disabled={
              !bank ||
              !queryValid ||
              Boolean(dateMismatch) ||
              Boolean(currencyMismatch) ||
              ledger.isFetching
            }
          >
            Find matches
          </Button>
        </form>
        {!dateValid && (
          <Notice title="Choose a valid date range" tone="error">
            The range can span up to 366 days.
          </Notice>
        )}
        {dateMismatch && (
          <Notice title="Statement dates are outside the selected period" tone="error" />
        )}
        {account && currencyMismatch && (
          <Notice title={`Use a statement in ${currency} for this bank account`} tone="error" />
        )}
        {accounts.error && <Failure error={accounts.error} />}
        {ledger.error && (
          <Notice title="Bank entries could not be loaded" tone="error">
            {ledger.error.message}
          </Notice>
        )}
        {ledger.isFetching && <Notice title="Loading posted bank entries" />}
      </Panel>
      <StatementInput
        title="Bank statement"
        schema={bankRow}
        columns={bankColumns}
        statement={bank}
        onChange={(value) => {
          setBank(value);
          reset();
        }}
        help="Use positive deposits and negative withdrawals. The review suggests unique same-day split deposits. To review larger splits or postings on a different date, enter posted journal numbers or ledger line IDs separated by |."
      />
      <details className="panel finance-review-disclosure">
        <summary className="panel-heading">Gateway payout matching (optional)</summary>
        <StatementInput
          title="Gateway payout"
          schema={gatewayRow}
          columns={gatewayColumns}
          statement={gateway}
          onChange={(value) => {
            setGateway(value);
            reset();
          }}
          optional
          help="Use one row per capture, refund, fee and payout. Group rows by payout reference, enter refunds and fees as negative movements, and link each payout to its bank statement reference."
        />
      </details>
      {run > 0 && bank && ledger.data && (
        <>
          <Panel
            title="Bank match review"
            aside={
              <EvidenceExport
                name="bank-review"
                period={dates}
                payload={{
                  account: ledger.data.account,
                  ledgerVersion: ledger.data.ledgerVersion,
                  currency,
                  statement: { name: bank.name, sha256: bank.sha256 },
                  gateway: gateway && { name: gateway.name, sha256: gateway.sha256 },
                  matched,
                  payouts,
                  unmatchedLedger,
                  confirmations: review,
                  outstanding,
                }}
              />
            }
          >
            <div className="panel-body stack">
              <p>
                {matched.length - outstandingBank} of {matched.length} statement rows confirmed ·{' '}
                {unmatchedLedger.length} unconfirmed ledger entries
              </p>
              <label className="finance-review-check">
                <input
                  type="checkbox"
                  checked={onlyOpen}
                  onChange={(event) => {
                    setOnlyOpen(event.target.checked);
                  }}
                />{' '}
                Show unconfirmed items only
              </label>
              <div className="table-region finance-review-table">
                <table aria-label="Bank match review">
                  <thead>
                    <tr>
                      <th scope="col">Statement evidence</th>
                      <th scope="col">Amount</th>
                      <th scope="col">Journal evidence</th>
                      <th scope="col">Match review</th>
                    </tr>
                  </thead>
                  <tbody>
                    <EvidenceList
                      columns={4}
                      rows={matched.filter(
                        ({ row }) => !onlyOpen || !confirmation('bank', row.reference),
                      )}
                      render={({ row, candidates, explanation, eligible }) => (
                        <tr key={row.reference}>
                          <td>
                            {row.reference}
                            <br />
                            {row.date ? accountingDay(row.date) : 'Unavailable'} · {row.evidence}
                          </td>
                          <td>
                            {row.amount} {row.currency}
                          </td>
                          <td>
                            {candidates.map((item) => (
                              <div key={item.id}>
                                <WorkspaceLink href={base + '/posted/' + item.journalId}>
                                  {item.journalNumber}
                                </WorkspaceLink>{' '}
                                ·{' '}
                                {item.accountingDate
                                  ? accountingDay(item.accountingDate)
                                  : 'Unavailable'}{' '}
                                · {item.direction} {item.transactionAmount}{' '}
                                {item.transactionCurrency}
                                <br />
                                <small>{item.id}</small>
                              </div>
                            ))}
                          </td>
                          <td>
                            {explanation}
                            {reviewCheck('bank', row.reference, eligible)}
                          </td>
                        </tr>
                      )}
                    />
                  </tbody>
                </table>
              </div>
            </div>
          </Panel>
          {payouts.length > 0 && (
            <Panel title="Gateway payouts">
              <div className="panel-body stack">
                <p>{outstandingPayouts} unconfirmed payouts</p>
                <div className="table-region finance-review-table">
                  <table aria-label="Gateway payouts">
                    <thead>
                      <tr>
                        <th scope="col">Payout</th>
                        <th scope="col">Movement evidence</th>
                        <th scope="col">Net</th>
                        <th scope="col">Review</th>
                      </tr>
                    </thead>
                    <tbody>
                      <EvidenceList
                        columns={4}
                        rows={payouts.filter(
                          ({ reference }) => !onlyOpen || !confirmation('payout', reference),
                        )}
                        render={({ reference, rows, statement, net, explanation, eligible }) => (
                          <tr key={reference}>
                            <td>
                              {reference}
                              <br />
                              {statement?.reference}
                            </td>
                            <td>
                              <details>
                                <summary>{rows.length} source rows</summary>
                                {rows.map((row) => (
                                  <div key={row.reference}>
                                    {row.kind} · {row.amount} {row.currency} · {row.evidence}
                                  </div>
                                ))}
                              </details>
                            </td>
                            <td>{net ?? '—'}</td>
                            <td>
                              {explanation}
                              {reviewCheck('payout', reference, eligible)}
                            </td>
                          </tr>
                        )}
                      />
                    </tbody>
                  </table>
                </div>
              </div>
            </Panel>
          )}
          {unmatchedLedger.length > 0 && (
            <Panel title="Unconfirmed posted bank entries">
              <div className="panel-body stack">
                <EvidenceList
                  rows={unmatchedLedger}
                  render={(item) => (
                    <p key={item.id}>
                      <WorkspaceLink href={base + '/posted/' + item.journalId}>
                        {item.journalNumber}
                      </WorkspaceLink>{' '}
                      · {item.accountingDate ? accountingDay(item.accountingDate) : 'Unavailable'} ·{' '}
                      {item.direction} {item.transactionAmount} {item.transactionCurrency} ·{' '}
                      {item.id}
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
