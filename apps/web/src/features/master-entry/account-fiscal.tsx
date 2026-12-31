'use client';
import { CardBankEditor } from '@/features/ticketing/card-bank-editor';
import { allowsSection } from '@erp/contracts';

import { useEditorChanges } from '@/shared/use-editor-changes';

import { showFormIssues, unmatchedSchemaMessage } from '@/shared/form-validation';
import { DateInput } from '@/shared/date-input';

import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useState, type SubmitEvent } from 'react';
import { BookOpen, CalendarRange } from 'lucide-react';
import {
  AccountClassificationSchema,
  AccountReportingSubcategorySchema,
  CreateAccountRequestSchema,
  CreateFinancialYearRequestSchema,
  UpdateFinancialYearRequestSchema,
  MasterAssetAccountTypeSchema,
  UpdateAccountRequestSchema,
  type TicketLookups,
  type AccountDto,
  type AccountGroupDto,
  type AccountClassification,
  type AccountReportingSubcategory,
  type FinancialYearDto,
  type AccountingPeriodDto,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { label, PrintRegister, RegisterTable, useMasterSave } from './controls';
import { accountGroupPath, AccountSubgroups, subgroupName } from './account-groups';

const accounts = 'accounting/accounts';
const years = 'accounting/financial-years';
const subgroups: Record<AccountClassification, AccountReportingSubcategory[]> = {
  asset: ['current_asset', 'non_current_asset'],
  liability: ['current_liability', 'non_current_liability'],
  equity: ['share_capital_reserves', 'retained_earnings'],
  income: ['operating_revenue', 'other_income'],
  expense: ['direct_cost', 'operating_expense', 'finance_cost', 'other_expense', 'tax_expense'],
};

const assetTypes = {
  cash_in_hand: 'Cash',
  petty_cash: 'Petty cash',
  bank_account: 'Bank',
  fixed_asset: 'Fixed asset',
} satisfies Record<(typeof MasterAssetAccountTypeSchema.options)[number], string>;

function isReceivingCandidate(account: AccountDto, baseCurrency: string) {
  return (
    account.status === 'active' &&
    account.isPostingAccount &&
    !account.isControlAccount &&
    account.classification === 'asset' &&
    account.normalBalance === 'debit' &&
    ['cash_in_hand', 'petty_cash', 'bank_account'].includes(account.accountSubtype ?? '') &&
    (!account.currencyCode || account.currencyCode === baseCurrency)
  );
}

export function MasterAccounts() {
  const { caps, company, timezone, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const canMap = caps.permissions.includes('accounting.posting_config.manage');
  const mapping = useCompanyQuery<TicketLookups>(
    'travel/ticketing/lookups',
    {},
    caps.permissions.includes('travel.master.read'),
  );
  const [mappingAccount, setMappingAccount] = useState<AccountDto>();
  const mapped = mapping.data?.accounts.find((a) => a.id === mappingAccount?.id);
  const create = caps.permissions.includes('accounting.account.create');
  const update = caps.permissions.includes('accounting.account.update');
  const [deactivating, setDeactivating] = useState<AccountDto>();
  const [form, setForm] = useState<AccountDto | 'new'>();
  const [group, setGroup] = useState<AccountClassification>('asset');
  const [manageGroups, setManageGroups] = useState(false);
  const [assignment, setAssignment] = useState('');
  const groupQuery = useCompanyQuery<{ items: readonly AccountGroupDto[] }>(accountGroupPath, {});
  const groups = groupQuery.data?.items ?? [];
  const subgroupChoices = groups.filter(
    (item) => item.classification === group && (item.status === 'active' || item.id === assignment),
  );
  const [filters, setFilters] = useState({
    search: '',
    classification: '',
    reportingSubcategory: '',
    subgroupId: '',
  });
  const filterSubgroups = groups.filter(
    (item) => !filters.classification || item.classification === filters.classification,
  );
  const filteredSubgroup = filterSubgroups.find((item) => item.id === filters.subgroupId);
  const [page, setPage] = useState(1);
  const [issue, setIssue] = useState('');
  const mutation = useMasterSave();
  const nameQuery = useDebouncedValue(filters.search.trim());
  const list = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(accounts, {
    page: String(page),
    limit: '50',
    ...Object.fromEntries(
      Object.entries({
        ...filters,
        search: nameQuery,
        subgroupId: filteredSubgroup?.id,
      }).filter((entry): entry is [string, string] => Boolean(entry[1])),
    ),
  });
  const selected = form === 'new' ? undefined : form;
  const selectedType = selected?.accountSubtype ?? '';
  const selectedMapping = mapping.data?.accounts.find((a) => a.id === selected?.id);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const card = group === 'liability' && input.get('purchaseCard') === 'on';
    if (
      card &&
      (input.get('subgroup') !== 'current_liability' ||
        (selected
          ? !selected.isPostingAccount ||
            selected.normalBalance !== 'credit' ||
            selected.isControlAccount ||
            selected.isContra
          : input.get('balance') !== 'credit' || !input.has('posting')))
    ) {
      setIssue('Choose Current liability, Credit and Posting account for a company credit card.');
      return;
    }
    const subtype = card ? 'credit_card' : input.get('subtype');
    const accountSubtype = subtype === '' ? null : subtype;
    const common = {
      name: input.get('name'),
      description: input.get('description'),
      reportingSubcategory: input.get('subgroup'),
      ...(assignment !== (selected?.accountGroupId ?? '') && {
        accountGroupId: assignment || null,
      }),
    };
    const parsed = selected
      ? UpdateAccountRequestSchema.safeParse({
          ...common,
          version: selected.version,
          reason: input.get('reason'),
          ...((group === 'asset' || card) &&
            accountSubtype !== selected.accountSubtype && { accountSubtype }),
        })
      : CreateAccountRequestSchema.safeParse({
          ...common,
          classification: group,
          normalBalance: input.get('balance'),
          accountSubtype,
          isPostingAccount: input.get('posting') === 'on',
        });
    setIssue(
      parsed.success
        ? ''
        : unmatchedSchemaMessage(event.currentTarget, parsed.error.issues, {
            classification: 'group',
            reportingSubcategory: 'subgroup',
            normalBalance: 'balance',
            accountSubtype: 'subtype',
          }),
    );
    if (!parsed.success) return;
    const result = await mutation.saveAccount(
      selected ? accounts + '/' + selected.id : accounts,
      parsed.data,
      selected ? 'PATCH' : 'POST',
    );
    if (!result) return;
    if (
      canMap &&
      !mappingAccount &&
      isReceivingCandidate(result.saved, company.baseCurrency) &&
      !selectedMapping
    ) {
      setMappingAccount(result.saved);
    }
    setForm(undefined);
  }

  return (
    <div className="stack master-entry">
      <PageHeading
        title="Account"
        icon={<BookOpen size={21} />}
        subtitle={company.legalName}
        actions={
          <>
            {update && (
              <Button
                variant="outline"
                onClick={() => {
                  if (!manageGroups || edits.canReplace('category', 'category-action'))
                    setManageGroups(!manageGroups);
                }}
                aria-expanded={manageGroups}
              >
                {manageGroups ? 'Close category manager' : 'Manage Reporting Categories'}
              </Button>
            )}
            {create && (
              <Button
                onClick={() => {
                  if (form === 'new' || !edits.canReplace('account')) return;
                  setGroup('asset');
                  setAssignment('');
                  setIssue('');
                  setForm('new');
                }}
              >
                New account
              </Button>
            )}
          </>
        }
      />
      {manageGroups && (
        <AccountSubgroups
          edits={edits}
          subgroups={groups}
          initialClassification={form ? group : 'asset'}
          loading={groupQuery.isPending}
          error={groupQuery.error}
        />
      )}
      {mutation.feedback}
      {deactivating && (
        <Panel title={'Deactivate account · ' + deactivating.code}>
          <form
            key={deactivating.id}
            {...edits.bind('deactivation')}
            className="ticket-fields"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = new FormData(e.currentTarget).get('reason');
              void (async () => {
                if (
                  await mutation.save(accounts + '/' + deactivating.id + '/deactivate', {
                    reason,
                    version: deactivating.version,
                    targetStatus: 'inactive',
                  })
                )
                  setDeactivating(undefined);
              })();
            }}
          >
            <label>
              Reason for deactivation
              <input name="reason" required minLength={5} maxLength={500} />
            </label>
            <Button type="submit" disabled={mutation.working}>
              Confirm deactivation
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDeactivating(undefined);
              }}
            >
              Cancel
            </Button>
          </form>
        </Panel>
      )}
      {mappingAccount && (
        <Panel title={'Receiving account · ' + mappingAccount.code + ' · ' + mappingAccount.name}>
          <p className="ticket-inset muted">
            Save this setup to make the account available in New Receipt from the effective date.
          </p>
          <form
            key={mappingAccount.id + String(mapped?.mappingFrom)}
            {...edits.bind('mapping')}
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              void (async () => {
                if (
                  await mutation.save('travel/ticketing/receiving-accounts', {
                    operationId: crypto.randomUUID(),
                    accountId: mappingAccount.id,
                    effectiveFrom: mapped?.mappingFrom ?? fields.get('effectiveFrom'),
                    defaultCash: fields.get('defaultCash') === 'on',
                  })
                )
                  setMappingAccount(undefined);
              })();
            }}
          >
            <div className="ticket-fields">
              <label>
                Effective from
                <DateInput
                  name="effectiveFrom"
                  type="date"
                  required
                  readOnly={Boolean(mapped)}
                  defaultValue={mapped?.mappingFrom ?? localDay(timezone)}
                />
              </label>
              {mappingAccount.accountSubtype !== 'bank_account' && (
                <label>
                  <input name="defaultCash" type="checkbox" defaultChecked={mapped?.defaultCash} />{' '}
                  Default for Pay by cash
                </label>
              )}
              <Button type="submit" disabled={mutation.working}>
                Save receiving account
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setMappingAccount(undefined);
                }}
              >
                Close
              </Button>
            </div>
          </form>
          {canMap && mappingAccount.accountSubtype === 'bank_account' && (
            <CardBankEditor key={mappingAccount.id} bankId={mappingAccount.id} />
          )}
        </Panel>
      )}
      {issue && (
        <Notice title="Check the account details" tone="error">
          {issue}
        </Notice>
      )}
      {form && (
        <div className="master-entry-controls">
          <Panel title={selected ? 'Edit account' : 'New account'}>
            <form
              key={selected?.id ?? 'new'}
              {...edits.bind('account')}
              onSubmit={(event) => void save(event)}
            >
              <div className="ticket-fields master-account-fields">
                <label>
                  Account code
                  <input value={selected?.code ?? 'Assigned on save'} readOnly />
                </label>
                <label>
                  Account name
                  <input name="name" required maxLength={200} defaultValue={selected?.name} />
                </label>
                <label>
                  Group Type
                  <select
                    aria-label="Group Type"
                    name="group"
                    value={group}
                    disabled={Boolean(selected)}
                    onChange={(event) => {
                      setGroup(AccountClassificationSchema.parse(event.target.value));
                      setAssignment('');
                    }}
                  >
                    {AccountClassificationSchema.options.map((value) => (
                      <option key={value} value={value}>
                        {label(value)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="stack">
                  <label>
                    Reporting Category
                    <select
                      aria-label="Reporting Category"
                      name="accountGroupId"
                      value={assignment}
                      disabled={!groupQuery.data}
                      onChange={(event) => {
                        setAssignment(event.target.value);
                      }}
                    >
                      <option value="">No reporting category</option>
                      {subgroupChoices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {subgroupName(item)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {update && !manageGroups && (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => {
                        setManageGroups(true);
                      }}
                    >
                      Manage reporting categories
                    </button>
                  )}
                </div>
                <label>
                  Financial Statement Category
                  <select
                    aria-label="Financial Statement Category"
                    key={group}
                    name="subgroup"
                    defaultValue={selected?.reportingSubcategory}
                    required
                  >
                    {subgroups[group].map((value) => (
                      <option key={value} value={value}>
                        {label(value)}
                      </option>
                    ))}
                  </select>
                </label>
                {!selected && (
                  <>
                    <label>
                      Normal balance
                      <select
                        name="balance"
                        key={group}
                        defaultValue={group === 'asset' || group === 'expense' ? 'debit' : 'credit'}
                      >
                        <option value="debit">Debit</option>
                        <option value="credit">Credit</option>
                      </select>
                    </label>
                    <label className="master-check">
                      <input type="checkbox" name="posting" defaultChecked /> Posting account
                    </label>
                  </>
                )}
                {group === 'liability' && (
                  <label className="master-check">
                    <input
                      type="checkbox"
                      name="purchaseCard"
                      defaultChecked={selectedType === 'credit_card'}
                    />
                    Credit card · Use as purchase source
                    <small>
                      Current liability · Credit. Use a nickname and the last four digits only.
                    </small>
                  </label>
                )}
                {group === 'asset' && (
                  <label>
                    Asset account type
                    <select
                      name="subtype"
                      aria-label="Asset account type"
                      defaultValue={selectedType}
                    >
                      {selectedType &&
                        !MasterAssetAccountTypeSchema.safeParse(selectedType).success && (
                          <option value={selectedType}>{label(selectedType)}</option>
                        )}
                      <option value="" disabled={Boolean(selectedMapping)}>
                        General
                      </option>
                      {MasterAssetAccountTypeSchema.options.map((type) => (
                        <option
                          key={type}
                          value={type}
                          disabled={
                            Boolean(selectedMapping) &&
                            type !== selectedType &&
                            !(
                              selectedMapping?.method === 'cash' &&
                              (type === 'cash_in_hand' || type === 'petty_cash')
                            )
                          }
                        >
                          {assetTypes[type]}
                        </option>
                      ))}
                    </select>
                    {selectedMapping && (
                      <small>
                        This account is configured to receive {selectedMapping.method} payments.
                      </small>
                    )}
                  </label>
                )}
                <label>
                  Description
                  <textarea
                    name="description"
                    maxLength={500}
                    defaultValue={selected?.description ?? ''}
                  />
                </label>
                {selected && (
                  <label>
                    Reason for change
                    <input required minLength={5} maxLength={500} name="reason" />
                  </label>
                )}
              </div>
              <div className="ticket-action-row">
                <Button disabled={mutation.working} type="submit">
                  Save account
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={mutation.working}
                  onClick={() => {
                    setForm(undefined);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      <Panel title="Chart of accounts" aside={<PrintRegister />}>
        <div className="ticket-fields master-entry-controls">
          <label>
            Search by account code or name
            <input
              type="search"
              maxLength={100}
              value={filters.search}
              onChange={(event) => {
                setFilters({ ...filters, search: event.target.value });
                setPage(1);
              }}
            />
          </label>
          <label>
            Filter by group type
            <select
              aria-label="Filter by group type"
              value={filters.classification}
              onChange={(event) => {
                setFilters({
                  ...filters,
                  classification: event.target.value,
                  reportingSubcategory: '',
                  subgroupId: '',
                });
                setPage(1);
              }}
            >
              <option value="">All group types</option>
              {AccountClassificationSchema.options.map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Filter by reporting category
            <select
              aria-label="Filter by reporting category"
              value={filteredSubgroup?.id ?? ''}
              disabled={!groupQuery.data}
              onChange={(event) => {
                setFilters({ ...filters, subgroupId: event.target.value });
                setPage(1);
              }}
            >
              <option value="">All reporting categories</option>
              {AccountClassificationSchema.options.map((type) => {
                const choices = filterSubgroups.filter((item) => item.classification === type);
                return (
                  choices.length > 0 && (
                    <optgroup key={type} label={type.charAt(0).toUpperCase() + type.slice(1)}>
                      {choices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {subgroupName(item)}
                        </option>
                      ))}
                    </optgroup>
                  )
                );
              })}
            </select>
          </label>
          <label>
            Filter by financial statement category
            <select
              aria-label="Filter by financial statement category"
              value={filters.reportingSubcategory}
              onChange={(event) => {
                setFilters({ ...filters, reportingSubcategory: event.target.value });
                setPage(1);
              }}
            >
              <option value="">All financial statement categories</option>
              {(filters.classification
                ? subgroups[AccountClassificationSchema.parse(filters.classification)]
                : AccountReportingSubcategorySchema.options
              ).map((value) => (
                <option key={value} value={value}>
                  {label(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {list.error && <Failure error={list.error} />}
        {!manageGroups && groupQuery.error && <Failure error={groupQuery.error} />}
        {list.isPending && <Notice title="Loading accounts" />}
        {list.data?.items.length === 0 && (
          <p className="ticket-inset muted">
            {filteredSubgroup?.accountCount === 0
              ? 'No accounts are assigned to this reporting category yet.'
              : 'No matching accounts.'}
          </p>
        )}
        {!!list.data?.items.length && (
          <RegisterTable
            title="Chart of accounts"
            headings={[
              'Account code',
              'Account name',
              'Group Type',
              'Reporting Category',
              'Financial Statement Category',
              'Status',
              'Actions',
            ]}
          >
            {list.data.items.map((row) => {
              const assigned = groups.find((item) => item.id === row.accountGroupId);
              return (
                <tr key={row.id}>
                  <td>{row.code}</td>
                  <td>{row.name}</td>
                  <td>{label(row.classification)}</td>
                  <td>{assigned ? subgroupName(assigned) : '—'}</td>
                  <td>{label(row.reportingSubcategory)}</td>
                  <td>{row.status}</td>
                  <td>
                    {caps.permissions.includes('accounting.account.deactivate') &&
                      row.status === 'active' && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            if (edits.canReplace('deactivation')) setDeactivating(row);
                          }}
                        >
                          Deactivate {row.code}
                        </Button>
                      )}
                    {canMap && isReceivingCandidate(row, company.baseCurrency) && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          if (edits.canReplace('mapping')) setMappingAccount(row);
                        }}
                      >
                        {mapping.data?.accounts.some((a) => a.id === row.id)
                          ? 'Configure receiving '
                          : 'Set up receipt account '}
                        {row.code}
                      </Button>
                    )}
                    {update && (
                      <Button
                        variant="ghost"
                        onClick={() => {
                          if (row.id === selected?.id || !edits.canReplace('account')) return;
                          setGroup(row.classification);
                          setAssignment(row.accountGroupId ?? '');
                          setIssue('');
                          setForm(row);
                        }}
                      >
                        Edit {row.code}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </RegisterTable>
        )}
        {list.data && (
          <div className="ticket-action-row master-entry-controls">
            <Button
              variant="outline"
              disabled={page <= 1}
              onClick={() => {
                setPage(page - 1);
              }}
            >
              Previous
            </Button>
            <span>{list.data.pagination.total} accounts</span>
            <Button
              variant="outline"
              disabled={page >= list.data.pagination.totalPages}
              onClick={() => {
                setPage(page + 1);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

function monthEnd(month: string) {
  const [year, index] = month.split('-');
  if (!year || !index || !/^\d{4}-\d{2}$/.test(month)) return '';
  return new Date(Date.UTC(Number(year), Number(index), 0)).toISOString().slice(0, 10);
}

export function MasterFiscalYear() {
  const { caps, company, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<FinancialYearDto>();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [search, setSearch] = useState('');
  const [year, setYear] = useState<FinancialYearDto>();
  const [issue, setIssue] = useState('');
  const list = useCompanyQuery<{ items: FinancialYearDto[] }>(years);
  const periodsPath = year ? years + '/' + year.id + '/periods' : years;
  const periods = useCompanyQuery<{ items: AccountingPeriodDto[] }>(periodsPath, {}, Boolean(year));
  const mutation = useMasterSave();
  const canView = caps.permissions.includes('accounting.period.read');
  const canCreate =
    caps.permissions.includes('accounting.financial_year.manage') &&
    allowsSection(caps.sectionAccess, '/master-entry/fiscal-year', 'create');
  const canEdit =
    caps.permissions.includes('accounting.financial_year.manage') &&
    allowsSection(caps.sectionAccess, '/master-entry/fiscal-year', 'edit');
  const calendarEditable = !editing || editing.calendarEditable === true;
  function openYear(item?: FinancialYearDto) {
    setEditing(item);
    setStart(item?.startDate.slice(0, 7) ?? '');
    setEnd(item?.endDate.slice(0, 7) ?? '');
    setIssue('');
    setOpen(true);
  }
  const canGenerate = caps.permissions.includes('accounting.period.manage');

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    if (editing ? !canEdit : !canCreate) return;
    const details = { name: input.get('name'), notes: input.get('notes') };
    const dates = {
      startDate: start === editing?.startDate.slice(0, 7) ? editing.startDate : start + '-01',
      endDate: end === editing?.endDate.slice(0, 7) ? editing.endDate : monthEnd(end),
      isInitialTransitionYear: calendarEditable
        ? input.get('transition') === 'on'
        : editing.isInitialTransitionYear,
    };
    const calendarChanged =
      editing &&
      calendarEditable &&
      (dates.startDate !== editing.startDate ||
        dates.endDate !== editing.endDate ||
        dates.isInitialTransitionYear !== editing.isInitialTransitionYear);
    const parsed = editing
      ? UpdateFinancialYearRequestSchema.safeParse({
          ...details,
          version: editing.version,
          ...(calendarChanged && { calendar: { ...dates, code: editing.code } }),
        })
      : CreateFinancialYearRequestSchema.safeParse({ ...details, ...dates });
    setIssue('');
    if (!parsed.success) {
      setIssue(
        unmatchedSchemaMessage(event.currentTarget, parsed.error.issues, {
          '': 'endDate',
          'calendar.startDate': 'startDate',
          'calendar.endDate': 'endDate',
        }),
      );
      return;
    }
    const overlap =
      (!editing || calendarChanged) &&
      list.data?.items.find(
        (item) =>
          item.id !== editing?.id &&
          item.startDate <= dates.endDate &&
          item.endDate >= dates.startDate,
      );
    if (overlap) {
      const field = dates.startDate >= overlap.startDate ? 'startDate' : 'endDate';
      showFormIssues(event.currentTarget, [
        {
          field,
          message:
            'This range overlaps ' +
            overlap.name +
            ' (' +
            accountingDay(overlap.startDate) +
            ' to ' +
            accountingDay(overlap.endDate) +
            ').',
        },
      ]);
      return;
    }
    if (
      await mutation.save(
        editing ? years + '/' + editing.id : years,
        parsed.data,
        editing ? 'PATCH' : 'POST',
      )
    ) {
      setEditing(undefined);
      setYear(undefined);
      setOpen(false);
      setStart('');
      setEnd('');
    }
  }

  return (
    <div className="stack master-entry">
      <PageHeading
        title="Fiscal Year"
        icon={<CalendarRange size={21} />}
        subtitle={company.legalName}
        actions={
          canCreate && (
            <Button
              disabled={open}
              onClick={() => {
                openYear();
              }}
            >
              New fiscal year
            </Button>
          )
        }
      />
      {mutation.feedback}
      {issue && (
        <Notice title="Check the fiscal year" tone="error">
          {issue}
        </Notice>
      )}
      {open && (editing ? canEdit : canCreate) && (
        <div className="master-entry-controls">
          <Panel title={editing ? 'Edit fiscal year' : 'New fiscal year'}>
            {!calendarEditable && (
              <Notice title="Calendar locked">
                You can still edit the fiscal year name and notes.
              </Notice>
            )}
            <form {...edits.bind()} onSubmit={(event) => void save(event)}>
              <div className="ticket-fields">
                <label>
                  Fiscal year code
                  <input value={editing?.code ?? 'Assigned from the dates on save'} readOnly />
                </label>
                <label>
                  Fiscal year name
                  <input name="name" defaultValue={editing?.name} required maxLength={120} />
                </label>
                <label>
                  From month
                  <DateInput
                    type="month"
                    data-validation-field="startDate"
                    disabled={!calendarEditable}
                    required
                    value={start}
                    onChange={(event) => {
                      setStart(event.target.value);
                    }}
                  />
                </label>
                <label>
                  To month
                  <DateInput
                    type="month"
                    data-validation-field="endDate"
                    disabled={!calendarEditable}
                    required
                    min={start || undefined}
                    value={end}
                    onChange={(event) => {
                      setEnd(event.target.value);
                    }}
                  />
                </label>
                <label>
                  Notes
                  <textarea name="notes" defaultValue={editing?.notes ?? ''} maxLength={500} />
                </label>
                <label className="master-check">
                  <input
                    type="checkbox"
                    name="transition"
                    disabled={!calendarEditable}
                    defaultChecked={editing?.isInitialTransitionYear}
                  />{' '}
                  Initial transition year
                </label>
              </div>
              <div className="ticket-action-row">
                <Button type="submit" disabled={mutation.working}>
                  Save fiscal year
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={mutation.working}
                  onClick={() => {
                    setOpen(false);
                    setStart('');
                    setEnd('');
                    setIssue('');
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      <Panel title="Fiscal year data list" aside={<PrintRegister />}>
        <div className="ticket-fields master-entry-controls">
          <label>
            Search fiscal years
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
        </div>
        {list.error && <Failure error={list.error} />}
        {list.isPending && <Notice title="Loading fiscal years" />}
        {list.data && (
          <RegisterTable
            title="Fiscal year data list"
            headings={['Code', 'Fiscal year', 'Start', 'End', 'Status', 'Actions']}
          >
            {list.data.items
              .filter((item) =>
                (item.code + ' ' + item.name).toLowerCase().includes(search.trim().toLowerCase()),
              )
              .map((item) => (
                <tr key={item.id}>
                  <td>{item.code}</td>
                  <td>{item.name}</td>
                  <td>{item.startDate ? accountingDay(item.startDate) : 'Unavailable'}</td>
                  <td>{item.endDate ? accountingDay(item.endDate) : 'Unavailable'}</td>
                  <td>{item.status}</td>
                  <td>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        disabled={open}
                        onClick={() => {
                          openYear(item);
                        }}
                      >
                        Edit
                      </Button>
                    )}
                    {canView && (
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setYear(item);
                        }}
                      >
                        View periods
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
          </RegisterTable>
        )}
      </Panel>
      {year && (
        <Panel
          title={year.name + ' accounting periods'}
          aside={
            <div className="actions">
              {canGenerate &&
                periods.data?.items.length === 0 &&
                (year.status === 'draft' || year.status === 'open') && (
                  <Button
                    disabled={mutation.working}
                    onClick={() =>
                      void mutation.save(years + '/' + year.id + '/generate-periods', {
                        initialStatus: 'draft',
                      })
                    }
                  >
                    Generate draft periods
                  </Button>
                )}
              <Button
                variant="outline"
                onClick={() => {
                  setYear(undefined);
                }}
              >
                Close periods
              </Button>
            </div>
          }
        >
          {periods.error && <Failure error={periods.error} />}
          {periods.data?.items.length === 0 && (
            <p className="ticket-inset muted">No accounting periods generated.</p>
          )}
          {!!periods.data?.items.length && (
            <RegisterTable
              title="Accounting periods"
              headings={['Code', 'Period', 'Start', 'End', 'Status']}
            >
              {periods.data.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.code}</td>
                  <td>{item.name}</td>
                  <td>{item.startDate ? accountingDay(item.startDate) : 'Unavailable'}</td>
                  <td>{item.endDate ? accountingDay(item.endDate) : 'Unavailable'}</td>
                  <td>{item.status}</td>
                </tr>
              ))}
            </RegisterTable>
          )}
        </Panel>
      )}
    </div>
  );
}
