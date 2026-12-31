'use client';

import { useEffect, useState, type SubmitEvent } from 'react';
import {
  allowsSection,
  receiptLimitsSchema,
  receiptUserSaveSchema,
  type PaymentApprovalSettings,
  type ReceiptUserPolicy,
  type ReceiptUserSave,
  type UserSummaryDto,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DecimalInput } from '@/shared/decimal-input';
import { SearchSelect } from '@/shared/search-select';
import { DateInput } from '@/shared/date-input';
import { registerWorkspaceDirtyCheck } from '@/shared/dirty-navigation';
import { accountingDay, eventTime } from '@/shared/format';
import { Failure, Notice, Panel, Status } from '@/shared/ui';
import { paymentApprovalsPath } from '../finance-review/approval-notifications';
import { AccessTable, useAccessAction } from './controls';

const path = 'travel/ticketing/receipt-permissions';
type Mode = ReceiptUserPolicy['mode'];
const labels = {
  today: 'Today only',
  limited: 'Days before and after today',
  range: 'Custom date range',
  full: 'All dates',
} satisfies Record<Mode, string>;

interface Dates {
  mode: Mode;
  pastDays: string;
  futureDays: string;
  from: string;
  to: string;
}

function initial(policy: ReceiptUserPolicy): Dates {
  return {
    mode: policy.owner ? 'full' : policy.mode,
    pastDays: String(policy.pastDays),
    futureDays: String(policy.futureDays),
    from: policy.from ?? policy.today,
    to: policy.to ?? policy.today,
  };
}

function days(value: string) {
  if (!/^\d{1,3}$/.test(value) || Number(value) > 365) return null;
  return Number(value);
}

function dayOffset(today: string, delta: number) {
  const date = new Date(today + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function receiptDateChange(
  policy: ReceiptUserPolicy,
  draft: Dates,
  userId: string,
  operationId: string,
  losses = policy.losses,
) {
  const active = new Set(policy.sources.map((source) => source.id));
  if (losses.some((row) => !active.has(row.sourceId))) return null;
  const mode = policy.owner ? 'full' : draft.mode;
  const pastDays = mode === 'limited' ? days(draft.pastDays) : 0;
  const futureDays = mode === 'limited' ? days(draft.futureDays) : 0;
  if (pastDays === null || futureDays === null) return null;
  const request: ReceiptUserSave = {
    userId,
    operationId,
    version: policy.version,
    mode,
    pastDays,
    futureDays,
    from: mode === 'range' ? draft.from : null,
    to: mode === 'range' ? draft.to : null,
    losses,
  };
  return receiptUserSaveSchema.safeParse(request).success ? request : null;
}

export function ReceiptDateFields({
  policy,
  draft = initial(policy),
  change,
  disabled,
}: {
  policy: ReceiptUserPolicy;
  draft?: Dates;
  change: (next: Dates) => void;
  disabled: boolean;
}) {
  const { mode, from, to } = draft;
  const past = days(draft.pastDays);
  const future = days(draft.futureDays);
  const invalid = mode === 'range' && from && to && from > to;
  const preview =
    mode === 'limited' && past !== null && future !== null
      ? [dayOffset(policy.today, -past), dayOffset(policy.today, future)]
      : mode === 'range' && from && to && !invalid
        ? [from, to]
        : [];
  return (
    <>
      {policy.owner ? (
        <p>Company owner · All receipt entry dates</p>
      ) : (
        <div className="access-options">
          <label>
            Receipt entry dates
            <select
              disabled={disabled}
              value={mode}
              onChange={(event) => {
                const selected = event.target.value;
                if (
                  selected === 'limited' ||
                  selected === 'today' ||
                  selected === 'range' ||
                  selected === 'full'
                )
                  change({ ...draft, mode: selected });
              }}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {mode === 'limited' &&
            (['pastDays', 'futureDays'] as const).map((field) => (
              <label key={field}>
                {field === 'pastDays' ? 'Past days' : 'Future days'} (0–365)
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={365}
                  step={1}
                  required
                  disabled={disabled}
                  value={draft[field]}
                  aria-invalid={days(draft[field]) === null}
                  onChange={(event) => {
                    change({ ...draft, [field]: event.target.value });
                  }}
                />
                {days(draft[field]) === null && (
                  <span role="alert" className="field-error">
                    Enter a whole number from 0 to 365.
                  </span>
                )}
              </label>
            ))}
          {mode === 'range' &&
            (['from', 'to'] as const).map((field) => (
              <label key={field}>
                {field === 'from' ? 'From date' : 'To date'}
                <DateInput
                  required
                  disabled={disabled}
                  value={draft[field]}
                  min={field === 'to' ? from : undefined}
                  aria-invalid={field === 'to' && Boolean(invalid)}
                  onChange={(event) => {
                    change({ ...draft, [field]: event.target.value });
                  }}
                />
                {field === 'to' && invalid && (
                  <span role="alert" className="field-error">
                    Choose an end date on or after the start date.
                  </span>
                )}
              </label>
            ))}
        </div>
      )}
      {!!preview.length && (
        <p aria-live="polite">
          Allowed dates · <strong>{preview.map(accountingDay).join(' – ')}</strong>
          {mode === 'limited' && ' · Updates daily'}
        </p>
      )}
      <p className="muted">
        Closed periods stay locked. Future receipts cannot post before their entry date. Backdating
        still requires permission and a reason.
      </p>
    </>
  );
}

type Loss = ReceiptUserPolicy['losses'][number];
const checks = receiptLimitsSchema.shape.losses.element.shape;

function sourcePeriod(row: Loss, today: string) {
  if (
    !checks.from.safeParse(row.from).success ||
    !checks.to.safeParse(row.to).success ||
    row.to < row.from ||
    row.to > dayOffset(row.from, 364)
  )
    return null;
  if (today < row.from) return 'Scheduled';
  if (today > row.to) return 'Expired';
  return 'Active';
}

export function ReceiptLossFields({
  policy,
  losses,
  currency,
  disabled,
  change,
}: {
  policy: ReceiptUserPolicy;
  losses: Loss[];
  currency: string;
  disabled: boolean;
  change: (next: Loss[]) => void;
}) {
  const sources = new Map(policy.sources.map((s) => [s.id, s]));
  const used = new Set(losses.map((row) => row.sourceId));
  const available = policy.sources.filter((s) => !used.has(s.id));
  const canAdd = available.length > 0 && losses.length < 250;
  function update(row: Loss, patch: Partial<Loss>) {
    change(losses.map((item) => (item === row ? { ...item, ...patch } : item)));
  }
  return (
    <fieldset>
      <legend>Below-cost sales by source</legend>
      <p className="muted">
        Only listed sources are allowed. Both the receipt entry date and posting day must fall
        within the selected dates (1–365 days). No extra approval is needed.
      </p>
      {!disabled && canAdd && (
        <div className="access-bar">
          <SearchSelect
            label="Add source"
            placeholder="Search by name or code"
            value=""
            options={available.map((s) => ({ id: s.id, label: s.name, detail: s.code }))}
            onSelect={(sourceId) => {
              if (sources.has(sourceId) && !used.has(sourceId)) {
                change([
                  {
                    sourceId,
                    from: policy.today,
                    to: policy.today,
                    maxAmount: null,
                    maxPercent: null,
                  },
                  ...losses,
                ]);
              }
            }}
          />
        </div>
      )}
      {!losses.length && <p>No exceptions. Selling below cost is blocked.</p>}
      {!disabled && !canAdd && !policy.sources.length && (
        <p className="muted">Add an active source in Master Entry → Sources Info first.</p>
      )}
      {losses.length > 0 && (
        <p className="muted">
          Limits are optional per ticket. Leave both blank for no cap. If both are set, the lower
          limit applies.
        </p>
      )}
      {losses.map((row) => {
        const source = sources.get(row.sourceId);
        const period = sourcePeriod(row, policy.today);
        const last = checks.from.safeParse(row.from).success ? dayOffset(row.from, 364) : undefined;
        const title = source ? source.name + ' · ' + source.code : 'Unavailable source';
        return (
          <section className="ticket-inset stack" key={row.sourceId} aria-label={title}>
            <div className="access-bar">
              <strong>{title}</strong>
              {source && period && <Status value={period} />}
              {source && row.maxAmount === null && row.maxPercent === null && (
                <span className="muted">No cap</span>
              )}
              {!disabled && (
                <Button
                  type="button"
                  variant="outline"
                  aria-label={'Remove ' + title}
                  onClick={() => {
                    change(losses.filter((item) => item.sourceId !== row.sourceId));
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
            {!source ? (
              <p role="alert" className="field-error">
                This source is no longer active. Remove it before saving.
              </p>
            ) : (
              <div className="access-options">
                <label>
                  Valid from
                  <DateInput
                    required
                    disabled={disabled}
                    value={row.from}
                    aria-invalid={!last}
                    onChange={(e) => {
                      const from = e.target.value;
                      update(row, { from, ...(row.from === row.to && from ? { to: from } : {}) });
                    }}
                  />
                  {!last && (
                    <span role="alert" className="field-error">
                      Choose a start date.
                    </span>
                  )}
                </label>
                <label>
                  Valid through
                  <DateInput
                    required
                    disabled={disabled}
                    min={row.from}
                    max={last}
                    aria-invalid={!!last && !period}
                    value={row.to}
                    onChange={(e) => {
                      update(row, { to: e.target.value });
                    }}
                  />
                  {last && !period && (
                    <span role="alert" className="field-error">
                      Choose {accountingDay(row.from)} to {accountingDay(last)} inclusive.
                    </span>
                  )}
                </label>
                {(['maxAmount', 'maxPercent'] as const).map((field) => {
                  const valid = checks[field].safeParse(row[field]).success;
                  const label =
                    field === 'maxAmount' ? 'Max loss (' + currency + ')' : 'Max loss (% of cost)';
                  return (
                    <label key={field}>
                      {label}
                      <DecimalInput
                        value={row[field] ?? ''}
                        placeholder="Optional"
                        disabled={disabled}
                        pattern={'(?:0|[1-9][0-9]{0,15})(?:\\.[0-9]{1,4})?'}
                        aria-invalid={!valid}
                        aria-label={label + ' · ' + title}
                        onChange={(e) => {
                          update(row, { [field]: e.target.value || null });
                        }}
                      />
                      {!valid && (
                        <span role="alert" className="field-error">
                          {field === 'maxAmount'
                            ? 'Enter a positive amount with up to four decimal places.'
                            : 'Enter a percentage above zero and up to 100 with up to four decimal places.'}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </fieldset>
  );
}

interface Edit {
  losses: Loss[];
  dates: Dates;
  operationId: string;
  version: number;
}

function Editor({
  policy,
  user,
  canEdit,
}: {
  policy: ReceiptUserPolicy;
  user: UserSummaryDto;
  canEdit: boolean;
}) {
  const { timezone, company } = useCompany();
  const mutation = useAccessAction();
  const [edit, setEdit] = useState<Edit>();
  const changed = !!edit;
  useEffect(() => {
    return changed ? registerWorkspaceDirtyCheck(() => true) : undefined;
  }, [changed]);
  const stale = edit && edit.version !== policy.version;
  const request =
    edit && !stale
      ? receiptDateChange(policy, edit.dates, user.id, edit.operationId, edit.losses)
      : null;
  function change(dates: Dates, losses = edit?.losses ?? policy.losses) {
    setEdit({ dates, losses, operationId: crypto.randomUUID(), version: policy.version });
    mutation.setNotice('');
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request || !canEdit || mutation.working) return;
    const result = await mutation.submit<ReceiptUserPolicy>(path, request);
    if (!result) return;
    setEdit(undefined);
    mutation.setNotice('Receipt permissions saved for ' + user.displayName + '.');
  }
  return (
    <Panel
      title={'Receipt permissions · ' + user.displayName}
      aside={<span className="access-badge">Today · {accountingDay(policy.today)}</span>}
    >
      <form
        className="section-editor"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <ReceiptDateFields
          policy={policy}
          draft={edit?.dates ?? initial(policy)}
          change={change}
          disabled={!canEdit || mutation.working || !!stale}
        />
        <ReceiptLossFields
          policy={policy}
          losses={edit?.losses ?? policy.losses}
          currency={company.baseCurrency}
          disabled={!canEdit || mutation.working || !!stale}
          change={(losses) => {
            change(edit?.dates ?? initial(policy), losses);
          }}
        />
        {mutation.feedback}
        {stale && !mutation.working && (
          <Notice title="Receipt permissions changed in another session">
            Discard your edits and check the latest permissions before saving.
          </Notice>
        )}
        {canEdit && (
          <div className="access-footer">
            <Button type="submit" disabled={!request || mutation.working}>
              Save receipt permissions
            </Button>
            {changed && (
              <Button
                type="button"
                variant="outline"
                disabled={mutation.working}
                onClick={() => {
                  setEdit(undefined);
                }}
              >
                Discard changes
              </Button>
            )}
          </div>
        )}
        {policy.history.length > 0 && (
          <details>
            <summary>Receipt permission history</summary>
            <AccessTable
              title="Receipt permission history"
              columns={['Version', 'Changed', 'Changed by', 'Entry dates', 'Below-cost sources']}
            >
              {policy.history.map((row) => (
                <tr key={row.version}>
                  <td>{row.version}</td>
                  <td>{eventTime(row.at, timezone)}</td>
                  <td>{row.by}</td>
                  <td>{labels[row.mode]}</td>
                  <td>{row.lossCount}</td>
                </tr>
              ))}
            </AccessTable>
          </details>
        )}
      </form>
    </Panel>
  );
}

export function ReceiptPermissions({ user }: { user: UserSummaryDto }) {
  const { caps } = useCompany();
  const eligible =
    caps.branchView?.companyWide !== false &&
    !caps.branchView?.id &&
    caps.permissions.includes('identity.role.assign') &&
    caps.permissions.includes('accounting.configuration.read') &&
    (!caps.sectionAccess ||
      allowsSection(caps.sectionAccess, '/settings#approval-rules', 'view')) &&
    !caps.roles.includes('external_auditor');
  const settings = useCompanyQuery<PaymentApprovalSettings>(
    paymentApprovalsPath + '/settings',
    {},
    eligible,
  );
  const owner = eligible && settings.data?.ownership?.isOwner === true;
  const permissions = useCompanyQuery<ReceiptUserPolicy>(path, { userId: user.id }, owner);
  if (!owner) return null;
  if (permissions.error) return <Failure error={permissions.error} />;
  if (!permissions.data) return <Notice title="Loading receipt permissions" />;
  const canEdit =
    !caps.sectionAccess || allowsSection(caps.sectionAccess, '/user-access/accessibility', 'edit');
  return <Editor policy={permissions.data} user={user} canEdit={canEdit} />;
}
