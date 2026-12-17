'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  accountLedgerQuerySchema,
  SaveBankReviewSchema,
  ticketCompareDatesSchema,
  type AccountDto,
  type AccountLedgerReport,
  type BankMatch,
  type BankReviewRevision,
  type LedgerMovement,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { Authenticator } from '@/features/auth/authenticator';
import { DateFields } from '@/features/reports/report-controls';
import { ApiError, erp } from '@/shared/api';
import { accountingDay, eventTime, localDay, summaryMoney } from '@/shared/format';
import { SearchSelect } from '@/shared/search-select';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';
import { reconcileBank } from './matching';
import { EvidenceExport, EvidenceList, StatementInput } from './review-controls';
import { bankRow, sha256, type BankRow, type Statement } from './statement-files';

const bankColumns = Object.keys(bankRow.shape);
const source = 'accounting/bank-reconciliations';

export function BankReview({ base }: { base: string }) {
  const { company, timezone, caps, scope, generation } = useCompany();
  const today = localDay(timezone);
  const [dates, setDates] = useState({ from: today.slice(0, 7) + '-01', to: today });
  const [account, setAccount] = useState<AccountDto>();
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const [bank, setBank] = useState<Statement<BankRow> | null>(null);
  const [run, setRun] = useState(0);
  const [edits, setEdits] = useState<Record<string, boolean>>({});
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [verify, setVerify] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    isPostingAccount: 'true',
    ...(term && { search: term }),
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
  const currencyMismatch = Boolean(account && bank?.rows.some((row) => row.currency !== currency));

  const enabled = Boolean(run && queryValid && bank && !dateMismatch && !currencyMismatch);
  const path = source + '/' + accountId;
  const ledger = useQuery({
    queryKey: [source, generation, scope.tenantId, scope.companyId, accountId, dates, run],
    enabled,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const items: LedgerMovement[] = [];
      let result: AccountLedgerReport | undefined;
      let cursor: string | null = null;
      do {
        const page: AccountLedgerReport = await erp(
          generation,
          path + '/ledger',
          scope,
          { ...dates, limit: '100', ...(cursor && { cursor }) },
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
  const hashes = useQuery({
    queryKey: [
      'bank-statement-row-hashes',
      generation,
      scope.tenantId,
      scope.companyId,
      bank?.sha256,
    ],
    enabled: enabled && Boolean(bank),
    staleTime: Infinity,
    queryFn: async () => {
      const encoder = new TextEncoder();
      return new Map(
        await Promise.all(
          (bank?.rows ?? []).map(
            async (row) =>
              [
                row.reference,
                await sha256(
                  encoder.encode(
                    JSON.stringify([
                      row.reference,
                      row.date,
                      row.currency,
                      parseFinancialDecimal(row.amount).toFixed(4),
                    ]),
                  ),
                ),
              ] as const,
          ),
        ),
      );
    },
  });
  const latest = useCompanyQuery<{ review: BankReviewRevision | null }>(
    path,
    { statementHash: bank?.sha256 ?? '' },
    enabled,
  );
  const saved = latest.data?.review;
  const movements = ledger.data?.items;
  const confirmed = useMemo(
    () => new Map(saved?.matches.map(({ rowHash, lineIds }) => [rowHash, lineIds])),
    [saved],
  );
  const matched = useMemo(() => {
    if (!bank || !movements || !enabled) return [];
    const rows = bank.rows.map((row) => {
      const lineIds = confirmed.get(hashes.data?.get(row.reference) ?? '');
      return lineIds ? { ...row, ledger_references: lineIds.join('|') } : row;
    });
    return reconcileBank(rows, movements);
  }, [bank, movements, enabled, confirmed, hashes.data]);
  function isConfirmed(match: (typeof matched)[number]) {
    if (!match.eligible) return false;
    const reference = match.row.reference;
    const ids = confirmed.get(hashes.data?.get(reference) ?? '');
    const sameLines =
      ids?.length === match.candidates.length &&
      match.candidates.every(({ id }) => ids.includes(id));
    return edits[reference] ?? sameLines;
  }
  const decisions = matched.filter(isConfirmed);
  const confirmedLines = new Set(
    decisions.flatMap(({ candidates }) => candidates.map(({ id }) => id)),
  );
  const unmatchedLedger = movements?.filter(({ id }) => !confirmedLines.has(id)) ?? [];
  const outstandingBank = matched.length - decisions.length;
  const dirty = Object.keys(edits).length > 0;
  const current = Boolean(
    saved &&
    saved.ledgerVersion === ledger.data?.ledgerVersion &&
    saved.from === dates.from &&
    saved.to === dates.to &&
    saved.matches.length === decisions.length,
  );
  const canSave =
    caps.permissions.includes('accounting.configuration.manage') && caps.mfaLevel !== 'unknown';
  const reviewReady = latest.isSuccess && !latest.isFetching;

  function reset() {
    setRun(0);
    setEdits({});
    setError(null);
  }

  async function save(assured = false) {
    if (!canSave || !bank || !ledger.data || !hashes.data || !reviewReady || saving) return;
    if (!assured && !workspaceAssuranceSatisfied(caps)) {
      setVerify(true);
      return;
    }
    const keys = hashes.data;
    const matches: BankMatch[] = decisions.map(({ row, candidates }) => ({
      rowHash: keys.get(row.reference) ?? '',
      date: row.date,
      amount: parseFinancialDecimal(row.amount).toFixed(4),
      lineIds: candidates.map(({ id }) => id),
    }));
    const input = SaveBankReviewSchema.safeParse({
      statementHash: bank.sha256,
      ...dates,
      currency,
      ledgerVersion: ledger.data.ledgerVersion,
      expectedRevision: saved?.revision ?? 0,
      matches,
    });
    if (!input.success) {
      setError(new Error(input.error.issues[0]?.message ?? 'Review the bank match selections.'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await erp<BankReviewRevision>(
        generation,
        path,
        scope,
        {},
        { method: 'POST', body: input.data },
      );
      const refreshed = await latest.refetch();
      if (!refreshed.error) setEdits({});
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'MFA_ASSURANCE_REQUIRED') setVerify(true);
      else setError(failure);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <PageHeading
        title="Bank Reconciliation"
        subtitle="Match statement movements to posted bank entries."
      />
      <Panel title="Bank ledger scope">
        <form
          className="panel-body finance-review-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              !bank ||
              !queryValid ||
              dateMismatch ||
              currencyMismatch ||
              ledger.isFetching ||
              saving
            )
              return;
            setEdits({});
            setError(null);
            setRun(Date.now());
            if (enabled) void latest.refetch();
          }}
        >
          <fieldset disabled={saving} className="finance-review-filters">
            <DateFields
              dates={dates}
              onChange={(value) => {
                setDates(value);
                reset();
              }}
            />
            <SearchSelect
              label="Bank account"
              placeholder="Select bank account"
              searchHint="Account code or name"
              value={accountId}
              selectedLabel={account && account.code + ' · ' + account.name}
              options={banks.map(({ id, code, name }) => ({ id, label: code + ' · ' + name }))}
              pending={accounts.isFetching || search.trim() !== term}
              onSearch={setSearch}
              onSelect={(id) => {
                setAccount(banks.find((item) => item.id === id));
                reset();
              }}
            />
          </fieldset>
          <Button
            type="submit"
            disabled={
              !bank ||
              !queryValid ||
              Boolean(dateMismatch) ||
              currencyMismatch ||
              ledger.isFetching ||
              saving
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
        {currencyMismatch && (
          <Notice
            title={'Use a statement in ' + currency + ' for this bank account'}
            tone="error"
          />
        )}
        {accounts.error && <Failure error={accounts.error} />}
        {ledger.error && <Failure error={ledger.error} retry={() => void ledger.refetch()} />}
        {hashes.error && <Failure error={hashes.error} retry={() => void hashes.refetch()} />}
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
        disabled={saving}
        help="Use positive deposits and negative withdrawals. Reopen an existing review with the same statement file. For explicit matches, separate journal numbers or ledger line IDs with |."
      />
      {enabled && bank && ledger.data && hashes.data && (
        <>
          <Panel
            title="Bank match review"
            aside={
              current &&
              !dirty &&
              saved && (
                <EvidenceExport
                  name="bank-review"
                  period={dates}
                  payload={{
                    reviewId: saved.id,
                    revision: saved.revision,
                    account: ledger.data.account,
                    ledgerVersion: saved.ledgerVersion,
                    currency,
                    statement: { name: bank.name, sha256: bank.sha256 },
                    matched,
                    confirmations: saved.matches,
                    unmatchedLedger,
                    outstanding: outstandingBank + unmatchedLedger.length,
                  }}
                />
              )
            }
          >
            <div className="panel-body stack">
              <p>
                {decisions.length} of {matched.length} statement rows confirmed ·{' '}
                {unmatchedLedger.length} unconfirmed ledger entries
              </p>
              {saved && (
                <p>
                  Saved review {saved.revision} · {eventTime(saved.recordedAt, timezone)}
                </p>
              )}
              {saved && !current && !dirty && (
                <Notice title="Review the current ledger before exporting" tone="warning">
                  Check the restored matches and save the current revision.
                </Notice>
              )}
              {latest.isPending && <Notice title="Loading saved confirmations" />}
              {latest.error && <Failure error={latest.error} retry={() => void latest.refetch()} />}
              {error !== null && (
                <Failure
                  error={error}
                  retry={
                    error instanceof ApiError && error.status === 409
                      ? () => {
                          setError(null);
                          void Promise.all([latest.refetch(), ledger.refetch()]);
                        }
                      : undefined
                  }
                />
              )}
              <div className="actions">
                {canSave && (
                  <Button
                    type="button"
                    disabled={saving || !reviewReady || (current && !dirty)}
                    onClick={() => void save()}
                  >
                    {saving ? 'Saving reconciliation' : 'Save reconciliation'}
                  </Button>
                )}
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
              </div>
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
                      rows={matched.filter((match) => !onlyOpen || !isConfirmed(match))}
                      render={(match) => (
                        <tr key={match.row.reference}>
                          <td>
                            {match.row.reference}
                            <br />
                            {accountingDay(match.row.date)} · {match.row.evidence}
                          </td>
                          <td className="amount">
                            {summaryMoney(match.row.amount, currency)} {currency}
                          </td>
                          <td>
                            {match.candidates.map((item) => (
                              <div key={item.id}>
                                <WorkspaceLink href={base + '/posted/' + item.journalId}>
                                  {item.journalNumber}
                                </WorkspaceLink>
                                {' · '}
                                {accountingDay(item.accountingDate)} · {item.direction}{' '}
                                {summaryMoney(item.transactionAmount, currency)} {currency}
                                <br />
                                <small>{item.id}</small>
                              </div>
                            ))}
                          </td>
                          <td>
                            {match.explanation}
                            {match.eligible && (
                              <label className="finance-review-check">
                                <input
                                  type="checkbox"
                                  aria-label={'Confirm ' + match.row.reference}
                                  checked={isConfirmed(match)}
                                  disabled={!canSave || saving || !reviewReady}
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    setEdits((previous) => ({
                                      ...previous,
                                      [match.row.reference]: checked,
                                    }));
                                  }}
                                />{' '}
                                Confirm match
                              </label>
                            )}
                          </td>
                        </tr>
                      )}
                    />
                  </tbody>
                </table>
              </div>
            </div>
          </Panel>
          {unmatchedLedger.length > 0 && (
            <Panel title="Unconfirmed posted bank entries">
              <div className="panel-body stack">
                <EvidenceList
                  rows={unmatchedLedger}
                  render={(item) => (
                    <p key={item.id}>
                      <WorkspaceLink href={base + '/posted/' + item.journalId}>
                        {item.journalNumber}
                      </WorkspaceLink>
                      {' · '}
                      {accountingDay(item.accountingDate)} · {item.direction}{' '}
                      {summaryMoney(item.transactionAmount, currency)} {currency} · {item.id}
                    </p>
                  )}
                />
              </div>
            </Panel>
          )}
        </>
      )}
      {verify && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setVerify(false);
          }}
          onVerified={async () => {
            setVerify(false);
            await save(true);
          }}
        />
      )}
    </div>
  );
}
