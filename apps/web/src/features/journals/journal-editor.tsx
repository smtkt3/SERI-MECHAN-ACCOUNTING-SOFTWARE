'use client';
import { useEffect, useRef, useState } from 'react';
import { useFieldArray, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { addFinancialDecimals, decimalsEqual, formatFixedDecimal } from '@erp/financial-math';
import {
  journalDraftSchema,
  type AccountDto,
  type CompanyCurrencyDto,
  type FinancialDimensionDto,
  type JournalDraft,
  type JournalWorkflowSummary,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Plus, Save, Trash2 } from 'lucide-react';
import { ApiError, erp } from '@/shared/api';
import { exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workflowPath } from '@/entities/workspace';

const tags = [
  ['costCentreId', 'cost_centre', 'Cost centre'],
  ['profitCentreId', 'profit_centre', 'Profit centre'],
  ['salesChannelId', 'sales_channel', 'Sales channel'],
  ['productLineId', 'product_line', 'Product line'],
  ['projectId', 'project', 'Project'],
] as const;
const rowSchema = z.object({
  accountId: z.string(),
  direction: z.enum(['debit', 'credit']),
  currency: z.string(),
  amount: z.string(),
  classification: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
  description: z.string(),
  branchId: z.string(),
  departmentId: z.string(),
  sourceLineId: z.string(),
  costCentreId: z.string(),
  profitCentreId: z.string(),
  salesChannelId: z.string(),
  productLineId: z.string(),
  projectId: z.string(),
});
const formSchema = z.object({
  businessDate: z.string(),
  accountingDate: z.string(),
  description: z.string(),
  backdateReason: z.string(),
  branchId: z.string(),
  lines: z.array(rowSchema).max(250),
});
type Fields = z.output<typeof formSchema>;
type Row = Fields['lines'][number];
function lineField<T extends keyof Row>(index: number, key: T) {
  return ['lines', String(index), key].join('.') as `lines.${number}.${T}`;
}

const clean = (value: object) =>
  Object.fromEntries(Object.entries(value).filter((entry) => entry[1] !== ''));
const emptyRow = (currency: string, direction: Row['direction'] = 'debit'): Row => ({
  accountId: '',
  amount: '',
  currency,
  direction,
  classification: 'asset',
  description: '',
  branchId: '',
  departmentId: '',
  costCentreId: '',
  profitCentreId: '',
  salesChannelId: '',
  productLineId: '',
  projectId: '',
  sourceLineId: '',
});
function defaults(currency: string, draft?: JournalDraft): Fields {
  return {
    businessDate: draft?.businessDate ?? '',
    accountingDate: draft?.accountingDate ?? '',
    description: draft?.description ?? '',
    backdateReason: draft?.backdateReason ?? '',
    branchId: draft?.branchId ?? '',
    lines: draft?.lines.map((line) => ({ ...emptyRow(currency, line.direction), ...line })) ?? [
      emptyRow(currency),
      emptyRow(currency, 'credit'),
    ],
  };
}
interface Item {
  id: string;
  code: string;
  name: string;
}
interface EditorProps {
  base: string;
  workflow?: JournalWorkflowSummary;
  draft?: JournalDraft;
  onSaved?: () => Promise<unknown>;
  onDirty?: (dirty: boolean) => void;
}

export function JournalEditor({ base, workflow, draft, onSaved, onDirty }: EditorProps) {
  const { company, caps, generation, scope, dirty } = useCompany();
  const form = useForm<Fields>({
    defaultValues: defaults(company.baseCurrency, draft),
    resolver: zodResolver(formSchema),
    mode: 'onSubmit',
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'lines' });
  const rows = useWatch({ control: form.control, name: 'lines' });
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    dirtyRef.current(form.formState.isDirty);
    onDirty?.(form.formState.isDirty);
    return () => {
      dirtyRef.current(false);
    };
  }, [form.formState.isDirty, onDirty]);
  const [version, setVersion] = useState(workflow?.version);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const operation = useRef<{ body: string; id: string } | null>(null);
  const currency = useCompanyQuery<{ items: CompanyCurrencyDto[] }>(
    'accounting/currencies',
    {},
    caps.permissions.includes('accounting.currency.read'),
  );
  const dimensions = useCompanyQuery<OffsetPaginatedResult<FinancialDimensionDto>>(
    'accounting/dimensions',
    { limit: '100', status: 'active' },
    caps.permissions.includes('accounting.configuration.read'),
  );
  const branches = useCompanyQuery<{ items: Item[] }>('me/branches');
  const departments = useCompanyQuery<OffsetPaginatedResult<Item>>(
    'departments',
    { limit: '100' },
    caps.permissions.includes('platform.department.read'),
  );
  const currencyOptions = [
    ...new Set([
      company.baseCurrency,
      ...(currency.data?.items.map((item) => item.currencyCode) ?? []),
    ]),
  ];
  const totals = new Map<string, { debit: string; credit: string }>();
  for (const row of rows) {
    if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/.test(row.amount)) continue;
    const total = totals.get(row.currency) ?? { debit: '0.0000', credit: '0.0000' };
    total[row.direction] = formatFixedDecimal(
      addFinancialDecimals(total[row.direction], row.amount),
      4,
    );
    totals.set(row.currency, total);
  }
  const balanced =
    totals.size > 0 &&
    [...totals.values()].every((value) => decimalsEqual(value.debit, value.credit));
  const submit = form.handleSubmit(async (values) => {
    setError(undefined);
    setIssues([]);
    setSaved(false);
    const savedLines = values.lines.filter(
      (line) =>
        line.accountId ||
        line.amount ||
        line.description ||
        line.sourceLineId ||
        line.branchId ||
        line.departmentId ||
        tags.some(([key]) => line[key]),
    );
    const result = journalDraftSchema.safeParse({ ...clean(values), lines: savedLines.map(clean) });
    if (!result.success) {
      setIssues(
        result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
      document.getElementById('draft-validation')?.focus();
      return;
    }
    const fingerprint = JSON.stringify([version, result.data]);
    if (operation.current?.body !== fingerprint)
      operation.current = { body: fingerprint, id: crypto.randomUUID() };
    const body = {
      operationId: operation.current.id,
      ...(version && { expectedVersion: version }),
      draft: result.data,
    };
    try {
      const response = await erp<{ workflow: JournalWorkflowSummary }>(
        generation,
        workflow ? workflowPath + '/' + workflow.id + '/draft' : workflowPath,
        scope,
        {},
        { method: workflow ? 'PATCH' : 'POST', body },
      );
      operation.current = null;
      setVersion(response.workflow.version);
      form.reset(values);
      dirty(false);
      setSaved(true);
      if (workflow) await onSaved?.();
      else window.location.assign(base + '/journals/' + response.workflow.id + '?saved=1');
    } catch (issue) {
      setError(issue);
    }
  });
  if (!caps.permissions.includes('accounting.journal.create'))
    return (
      <Notice title="Access restricted" tone="error">
        Your role cannot prepare journals.
      </Notice>
    );
  return (
    <form
      className="stack"
      onSubmit={(event) => void submit(event)}
      noValidate
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          void submit();
        }
      }}
    >
      {!workflow && (
        <PageHeading
          title="New journal"
          subtitle={'Draft in ' + company.legalName}
          actions={
            <Button type="submit" disabled={form.formState.isSubmitting}>
              <Save size={15} /> Save draft
            </Button>
          }
        />
      )}
      {Boolean(error) && <Failure error={error} />}
      {error instanceof ApiError && error.code === 'WORKFLOW_VERSION_CONFLICT' && (
        <Notice title="A newer revision is available" tone="warning">
          Copy any entries you need, then{' '}
          <button
            className="text-link"
            type="button"
            onClick={() => {
              window.location.reload();
            }}
          >
            reload the latest revision
          </button>
          .
        </Notice>
      )}
      <div id="draft-validation" tabIndex={-1}>
        {issues.length > 0 && (
          <Notice title="Check the highlighted draft entries" tone="error">
            <ul>
              {issues.map((issue, index) => (
                <li key={index}>
                  {issue.path}: {issue.message}
                </li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
      <Panel
        title="Journal header"
        aside={
          <Status
            value={
              form.formState.isSubmitting
                ? 'saving'
                : form.formState.isDirty
                  ? 'unsaved'
                  : saved
                    ? 'saved'
                    : 'draft'
            }
          />
        }
      >
        <div className="panel-body fields">
          <label>
            Business date
            <input type="date" {...form.register('businessDate')} />
          </label>
          <label>
            Accounting date
            <input type="date" {...form.register('accountingDate')} />
          </label>
          <label>
            Branch
            <select {...form.register('branchId')}>
              <option value="">Company-wide</option>
              {branches.data?.items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="wide">
            Description
            <input
              {...form.register('description')}
              maxLength={500}
              placeholder="What does this journal record?"
            />
          </label>
          <label>
            Backdate reason
            <input
              {...form.register('backdateReason')}
              maxLength={500}
              placeholder="When applicable"
            />
          </label>
        </div>
      </Panel>
      <Panel title="Journal lines" aside={<span className="muted">{fields.length} lines</span>}>
        <div className="table-region" tabIndex={0} role="region" aria-label="Journal line entry">
          <table className="entry-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Account</th>
                <th>Line description</th>
                <th>Dimensions</th>
                <th>Side</th>
                <th>Currency</th>
                <th className="amount">Amount</th>
                <th>Remove</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field, index) => (
                <tr key={field.id}>
                  <td>{index + 1}</td>
                  <td>
                    <AccountPicker form={form} index={index} value={rows[index]?.accountId ?? ''} />
                  </td>
                  <td>
                    <input
                      aria-label={'Line ' + String(index + 1) + ' description'}
                      {...form.register(lineField(index, 'description'))}
                      maxLength={500}
                    />
                  </td>
                  <td>
                    <details className="entry-dimension">
                      <summary>Dimensions</summary>
                      <div className="stack">
                        <label>
                          Line branch
                          <select {...form.register(lineField(index, 'branchId'))}>
                            <option value="">Inherit journal</option>
                            {branches.data?.items.map((item) => (
                              <option value={item.id} key={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Department
                          <select {...form.register(lineField(index, 'departmentId'))}>
                            <option value="">None</option>
                            {departments.data?.items.map((item) => (
                              <option value={item.id} key={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {tags.map(([key, type, label]) => (
                          <label key={key}>
                            {label}
                            <select {...form.register(lineField(index, key))}>
                              <option value="">None</option>
                              {dimensions.data?.items
                                .filter((item) => item.dimensionType === type)
                                .map((item) => (
                                  <option value={item.id} key={item.id}>
                                    {item.code} · {item.name}
                                  </option>
                                ))}
                            </select>
                          </label>
                        ))}
                        <label>
                          Source line reference
                          <input
                            {...form.register(lineField(index, 'sourceLineId'))}
                            maxLength={128}
                          />
                        </label>
                      </div>
                    </details>
                  </td>
                  <td>
                    <select
                      aria-label={'Line ' + String(index + 1) + ' side'}
                      {...form.register(lineField(index, 'direction'))}
                    >
                      <option value="debit">Debit</option>
                      <option value="credit">Credit</option>
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label={'Line ' + String(index + 1) + ' currency'}
                      {...form.register(lineField(index, 'currency'))}
                    >
                      {[
                        ...new Set([
                          ...currencyOptions,
                          rows[index]?.currency ?? company.baseCurrency,
                        ]),
                      ].map((code) => (
                        <option key={code}>{code}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="amount"
                      aria-label={'Line ' + String(index + 1) + ' amount'}
                      inputMode="decimal"
                      placeholder="0.0000"
                      {...form.register(lineField(index, 'amount'))}
                    />
                    {issues
                      .filter((issue) => issue.path.startsWith('lines.' + String(index) + '.'))
                      .map((issue) => (
                        <div key={issue.path} className="field-error">
                          {issue.path.split('.').at(-1)} {issue.message}
                        </div>
                      ))}
                  </td>
                  <td>
                    <Button
                      aria-label={'Remove line ' + String(index + 1)}
                      variant="ghost"
                      onClick={() => {
                        remove(index);
                        requestAnimationFrame(() =>
                          document.getElementById('add-journal-line')?.focus(),
                        );
                      }}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="workflow-tools">
          <Button
            id="add-journal-line"
            variant="outline"
            disabled={fields.length >= 250}
            onClick={() => {
              append(emptyRow(company.baseCurrency), {
                focusName: lineField(fields.length, 'accountId'),
              });
            }}
          >
            <Plus size={15} /> Add line
          </Button>
          <div className="journal-entry-totals" aria-live="polite">
            {[...totals].map(([code, total]) => (
              <div key={code} className="amount">
                <span>{code}</span>
                <span>Debit {exact(total.debit)}</span>
                <span>Credit {exact(total.credit)}</span>
              </div>
            ))}
            <small className="muted">
              Entry preview · {balanced ? 'Balanced by currency' : 'Incomplete or unbalanced'}.
              Submission uses server-resolved effects.
            </small>
          </div>
        </div>
      </Panel>
      <div className="actions">
        <Button type="submit" disabled={form.formState.isSubmitting}>
          <Save size={15} /> {form.formState.isSubmitting ? 'Saving…' : 'Save draft'}
        </Button>
        {saved && <span role="status">Draft saved</span>}
      </div>
    </form>
  );
}

function AccountPicker({
  form,
  index,
  value,
}: {
  form: UseFormReturn<Fields>;
  index: number;
  value: string;
}) {
  const [search, setSearch] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setPending(search.trim());
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [search]);
  const { caps } = useCompany();
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    {
      limit: '40',
      isPostingAccount: 'true',
      status: 'active',
      ...(pending && { search: pending }),
    },
    caps.permissions.includes('accounting.account.read'),
  );
  const { onChange, ...field } = form.register(lineField(index, 'accountId'));
  const choices = accounts.data?.items ?? [];
  const [selected, setSelected] = useState<AccountDto>();
  const options =
    selected && !choices.some((item) => item.id === selected.id) ? [selected, ...choices] : choices;
  return (
    <div className="account-input">
      <input
        aria-label={'Search accounts for line ' + String(index + 1)}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
        }}
        placeholder="Search code or name"
        maxLength={100}
      />
      <select
        aria-label={'Line ' + String(index + 1) + ' account'}
        {...field}
        value={value}
        onChange={(event) => {
          const account = options.find((item) => item.id === event.target.value);
          setSelected(account);
          void onChange(event);
          if (account)
            form.setValue(lineField(index, 'classification'), account.classification, {
              shouldDirty: true,
            });
        }}
      >
        <option value="">Choose account</option>
        {value && !options.some((item) => item.id === value) && (
          <option value={value}>Previously selected account</option>
        )}
        {options.map((item) => (
          <option key={item.id} value={item.id} disabled={item.isControlAccount}>
            {item.code} · {item.name}
            {item.isControlAccount ? ' (subledger only)' : ''}
          </option>
        ))}
      </select>
      {accounts.error && <Failure error={accounts.error} />}
      {choices.some((item) => item.isControlAccount) && (
        <small className="muted">Subledger accounts require an originating transaction.</small>
      )}
    </div>
  );
}
