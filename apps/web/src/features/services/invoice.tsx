'use client';
import { AgencyFeeField, useFeePrice } from '@/shared/agency-fee-field';
import { useState } from 'react';
import { BrandLogo, BrandEnd, usePrintBranding } from '@/shared/print-branding';
import { Plus, Trash2, Printer } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  type ServiceSetup,
  type ServiceDetail,
  type ServiceTemplate,
  type ServiceInvoiceInput,
} from '@erp/contracts';
import {
  addFinancialDecimals as add,
  subtractFinancialDecimals as subtract,
  multiplyFinancialDecimals,
  parseFinancialDecimal,
} from '@erp/financial-math';
import { useCompany } from '@/entities/company-session';
import { PageHeading, Panel, Status, Notice } from '@/shared/ui';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, localDay } from '@/shared/format';
import { Field, amount, formText, LinkButton, useServiceSave } from './common';

type Line = ServiceInvoiceInput['lines'][number];
function ServicePrices({
  line,
  index,
  hasCost,
  passThrough,
  apply,
}: {
  line: Line;
  index: number;
  hasCost: boolean;
  passThrough: boolean;
  apply: (patch: Partial<Line>) => void;
}) {
  const pricing = useFeePrice({ cost: line.cost, sell: line.price }, ({ cost, sell }) => {
    apply({ cost, price: sell });
  });
  return (
    <>
      <Field label="Unit selling *">
        <DecimalInput
          required
          data-validation-field={'lines.' + String(index) + '.price'}
          value={line.price}
          onChange={(e) => {
            pricing.change('sell', e.target.value);
          }}
        />
      </Field>
      {hasCost && (
        <>
          <Field label={passThrough ? 'Pass-through / unit' : 'Unit cost'}>
            <DecimalInput
              required
              data-validation-field={'lines.' + String(index) + '.cost'}
              value={line.cost}
              onChange={(e) => {
                pricing.change('cost', e.target.value);
              }}
            />
          </Field>
          <AgencyFeeField
            {...pricing.field}
            label={'Unit agency fee ' + String(index + 1)}
            caption="Fee / unit"
            validation={'lines.' + String(index) + '.agencyFee'}
          />
        </>
      )}
    </>
  );
}
const newLine = (): Line => ({ quantity: '1', description: '', price: '', tax: '0', cost: '0' });
const value = (s: string) =>
  parseFinancialDecimal(/^(0|[1-9]\d{0,15})(\.\d{1,4})?$/.test(s) ? s : '0');
function totals(lines: Line[]) {
  const zero = parseFinancialDecimal('0');
  const { sale, cost, tax } = lines.reduce(
    (a, l) => ({
      sale: add(a.sale, multiplyFinancialDecimals(value(l.price), value(l.quantity))),
      cost: add(a.cost, multiplyFinancialDecimals(value(l.cost), value(l.quantity))),
      tax: add(a.tax, value(l.tax)),
    }),
    { sale: zero, cost: zero, tax: zero },
  );
  return {
    Selling: sale,
    Cost: cost,
    Tax: tax,
    Margin: subtract(sale, cost),
    Total: add(sale, tax),
  };
}
function Party({
  setup,
  selected,
  update,
  supplier = false,
}: {
  setup: ServiceSetup;
  selected: { id?: string; name: string };
  update: (p: { id?: string; name: string }) => void;
  supplier?: boolean;
}) {
  const label = supplier ? 'Supplier' : 'Customer / agent';
  return (
    <>
      <Field label={label}>
        <select
          data-validation-field={supplier ? 'supplier.id' : 'customer.id'}
          value={selected.id ?? ''}
          onChange={(e) => {
            const p = setup.parties.find((x) => x.id === e.target.value);
            update(p ? { id: p.id, name: p.name } : { name: '' });
          }}
        >
          <option value="">{supplier ? 'Enter name or leave blank' : 'Walk-in customer'}</option>
          {setup.parties
            .filter((p) => (p.kind === 'supplier') === supplier)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
        </select>
      </Field>
      {!selected.id && (
        <Field label={supplier ? 'Supplier name' : 'Customer name *'}>
          <input
            required={!supplier}
            data-validation-field={supplier ? 'supplier.name' : 'customer.name'}
            value={selected.name}
            maxLength={140}
            onChange={(e) => {
              update({ name: e.target.value });
            }}
          />
        </Field>
      )}
    </>
  );
}
function ExtraField({
  field,
  answer,
  update,
}: {
  field: ServiceTemplate['fields'][number];
  answer: string;
  update: (v: string) => void;
}) {
  const { label, required, type } = field;
  const props = {
    'data-validation-field': 'values.' + field.key,
    value: answer,
    required,
    onChange: (e: { target: { value: string } }) => {
      update(e.target.value);
    },
  };
  return (
    <Field label={label + (required ? ' *' : '')}>
      {type === 'date' ? (
        <DateInput {...props} />
      ) : type === 'number' ? (
        <DecimalInput {...props} />
      ) : type === 'memo' ? (
        <textarea {...props} maxLength={500} />
      ) : type === 'choice' ? (
        <select {...props}>
          <option value="">Select</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : type === 'checkbox' ? (
        <input
          type="checkbox"
          required={required}
          data-validation-field={'values.' + field.key}
          checked={answer === 'true'}
          onChange={(e) => {
            update(String(e.target.checked));
          }}
        />
      ) : (
        <input {...props} maxLength={500} />
      )}
    </Field>
  );
}
export function Invoice({
  base,
  setup,
  template,
  detail,
}: {
  base: string;
  setup: ServiceSetup;
  template: ServiceTemplate;
  detail?: ServiceDetail;
}) {
  const { company, caps, timezone } = useCompany();
  const today = localDay(timezone);
  const { busy, save, mark, feedback, verification } = useServiceSave();
  const record = detail?.invoice;
  const [date, setDate] = useState(record?.date ?? today);
  const [lines, change] = useState(record?.lines ?? [newLine()]);
  const [customer, setCustomer] = useState(record?.customer ?? { name: '' });
  const [supplier, setSupplier] = useState(record?.supplier ?? { name: '' });
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(template.fields.map((f) => [f.key, record?.values[f.key] ?? ''])),
  );
  const result = totals(lines);
  const register = base + '/services/' + template.id;
  const update = (i: number, patch: Partial<Line>) => {
    change((list) => list.map((line, index) => (index === i ? { ...line, ...patch } : line)));
  };
  const canSave =
    caps.permissions.includes('accounting.journal.create') &&
    caps.permissions.includes('travel.ticketing.draft') &&
    allowsSection(caps.sectionAccess, '/services', detail ? 'edit' : 'create');
  if (!canSave || !template.active) return <Notice title="Invoice entry unavailable" />;
  return (
    <>
      {verification}
      <form
        className="stack"
        onChange={mark}
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const read = (name: string) => formText(form, name).trim() || undefined;
          const submit = e.nativeEvent.submitter?.getAttribute('value') === 'submit';
          void save(
            'invoice',
            {
              date,
              customer,
              supplier: supplier.name ? supplier : undefined,
              reference: read('reference'),
              note: read('note'),
              values,
              lines,
              submit,
              backdateReason: read('reason'),
              templateId: template.id,
              templateRevision: template.revision,
              expectedRevision: detail?.revision ?? 0,
              documentId: detail?.id,
            },
            (doc) => register + '/' + doc,
          );
        }}
      >
        <PageHeading
          title={template.name}
          subtitle={(detail?.number ?? 'New invoice') + ' · ' + company.baseCurrency}
          actions={<LinkButton href={register}>Data list</LinkButton>}
        />
        {detail && detail.template.revision !== template.revision && (
          <Notice title="Review the updated template before saving this draft" />
        )}
        <Panel title="Invoice details" aside={<span className="svc-tag">{template.prefix}</span>}>
          <div className="panel-body svc-grid">
            <Field label="Invoice date *">
              <DateInput
                required
                data-validation-field="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                }}
              />
            </Field>
            <Party setup={setup} selected={customer} update={setCustomer} />
            <Party setup={setup} selected={supplier} update={setSupplier} supplier />
            <Field label="Reference">
              <input name="reference" defaultValue={record?.reference} maxLength={100} />
            </Field>
            {date < today && (
              <Field label="Backdate reason *">
                <input
                  name="reason"
                  required
                  minLength={10}
                  maxLength={500}
                  defaultValue={record?.backdateReason}
                />
              </Field>
            )}
            {template.fields.map((field) => (
              <ExtraField
                key={field.key}
                field={field}
                answer={values[field.key] ?? ''}
                update={(answer) => {
                  setValues({ ...values, [field.key]: answer });
                }}
              />
            ))}
            <Field label="Note">
              <textarea rows={1} name="note" defaultValue={record?.note} maxLength={500} />
            </Field>
          </div>
        </Panel>
        <Panel
          title="Service lines"
          aside={
            <Button
              type="button"
              variant="outline"
              disabled={lines.length >= 60}
              onClick={() => {
                mark();
                change([...lines, newLine()]);
              }}
            >
              <Plus size={15} />
              Add line
            </Button>
          }
        >
          <div className="panel-body stack">
            {lines.map((line, i) => (
              <div className="svc-line" key={i}>
                <Field label="Description *">
                  <input
                    required
                    data-validation-field={'lines.' + String(i) + '.description'}
                    value={line.description}
                    maxLength={120}
                    onChange={(e) => {
                      update(i, { description: e.target.value });
                    }}
                  />
                </Field>
                <Field label="Quantity *">
                  <input
                    required
                    inputMode="numeric"
                    pattern="[1-9][0-9]{0,4}"
                    data-validation-field={'lines.' + String(i) + '.quantity'}
                    value={line.quantity}
                    onChange={(e) => {
                      update(i, { quantity: e.target.value });
                    }}
                  />
                </Field>
                <ServicePrices
                  line={line}
                  index={i}
                  hasCost={Boolean(template.accounts.payable)}
                  passThrough={template.recognition === 'fee'}
                  apply={(p) => {
                    update(i, p);
                  }}
                />
                {template.accounts.tax && (
                  <Field label="Line tax">
                    <DecimalInput
                      required
                      data-validation-field={'lines.' + String(i) + '.tax'}
                      value={line.tax}
                      onChange={(e) => {
                        update(i, { tax: e.target.value });
                      }}
                    />
                  </Field>
                )}
                <Button
                  variant="outline"
                  type="button"
                  aria-label={'Remove line ' + String(i + 1)}
                  disabled={lines.length === 1}
                  onClick={() => {
                    mark();
                    change(lines.filter((_, n) => n !== i));
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            ))}
          </div>
        </Panel>
        <div className="svc-summary">
          {Object.entries(result).map(([label, n]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{amount(n.toFixed(4))}</strong>
            </div>
          ))}
        </div>
        <div className="actions svc-end">
          {feedback}
          <Button variant="outline" type="submit" disabled={busy} value="draft">
            Save draft
          </Button>
          {allowsSection(caps.sectionAccess, '/services', 'post') && (
            <Button type="submit" disabled={busy} value="submit">
              Submit for approval
            </Button>
          )}
        </div>
      </form>
    </>
  );
}

const actions = {
  collect: 'Collect payment',
  pay: 'Pay supplier',
  credit: 'Issue credit',
  refund: 'Refund customer',
  recover: 'Supplier recovery',
};
type Action = keyof typeof actions;
function Settlement({ detail, setup }: { detail: ServiceDetail; setup: ServiceSetup }) {
  const { timezone } = useCompany();
  const today = localDay(timezone);
  const { save, feedback, busy, mark, verification } = useServiceSave();
  const eligible = (k: Action) =>
    k === 'credit'
      ? value(detail.sale).plus(value(detail.tax)).plus(value(detail.cost)).gt(0)
      : k === 'pay'
        ? value(detail.payable).gt(0)
        : k === 'recover'
          ? detail.payable.startsWith('-')
          : k === 'refund'
            ? detail.due.startsWith('-')
            : value(detail.due).gt(0);
  const possible = (Object.keys(actions) as Action[]).filter(eligible);
  const [kind, select] = useState<Action>(possible[0] ?? 'credit');
  const [rows, setRows] = useState(1);
  const [date, setDate] = useState(today);
  const split = kind === 'collect' || kind === 'recover';
  const accounts = setup.accounts.filter((a) => a.kind === 'cash');
  if (!possible.length) return null;
  const due = (kind === 'pay' || kind === 'recover' ? detail.payable : detail.due).replace(
    /^-/,
    '',
  );
  return (
    <Panel title="Payments and credits">
      {verification}
      <form
        className="panel-body stack"
        onChange={mark}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void save('activity', {
            documentId: detail.id,
            kind,
            date,
            reference: data.get('reference'),
            backdateReason: formText(data, 'reason') || undefined,
            ...(kind === 'credit'
              ? { sale: data.get('sale'), cost: data.get('cost'), tax: data.get('tax') }
              : {
                  payments: data
                    .getAll('account')
                    .map((accountId, i) => ({ accountId, amount: data.getAll('amount')[i] })),
                }),
          });
        }}
      >
        <div className="svc-grid">
          <Field label="Action">
            <select
              value={kind}
              onChange={(e) => {
                select(e.target.value as Action);
                setRows(1);
              }}
            >
              {possible.map((k) => (
                <option key={k} value={k}>
                  {actions[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <DateInput
              required
              min={detail.date}
              data-validation-field="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
              }}
            />
          </Field>
          <Field label={kind === 'credit' ? 'Credit reason *' : 'Payment reference *'}>
            <input maxLength={100} required name="reference" />
          </Field>
          {date < today && (
            <Field label="Backdate reason *">
              <input name="reason" required minLength={10} maxLength={500} />
            </Field>
          )}
        </div>
        {kind === 'credit' ? (
          <div className="svc-grid">
            {(['sale', 'tax', 'cost'] as const).map((k) => (
              <Field
                key={k}
                label={
                  { sale: 'Sales credit', tax: 'Tax credit', cost: 'Supplier credit' }[k] +
                  ' · up to ' +
                  amount(detail[k])
                }
              >
                <DecimalInput name={k} required defaultValue="0" />
              </Field>
            ))}
          </div>
        ) : (
          <div key={kind} className="stack">
            {Array.from({ length: rows }, (_, i) => (
              <div className="svc-grid" key={i}>
                <Field label="Cash or bank account *">
                  <select
                    required
                    data-validation-field={'payments.' + String(i) + '.accountId'}
                    name="account"
                    defaultValue=""
                  >
                    <option value="">Select account</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={'Amount · available ' + amount(due)}>
                  <DecimalInput
                    required
                    data-validation-field={'payments.' + String(i) + '.amount'}
                    name="amount"
                    defaultValue={i ? '' : due}
                  />
                </Field>
                {split && i === rows - 1 && (
                  <div className="actions">
                    <Button
                      variant="outline"
                      type="button"
                      disabled={rows >= 12}
                      onClick={() => {
                        setRows(rows + 1);
                      }}
                    >
                      Add split
                    </Button>
                    {rows > 1 && (
                      <Button
                        variant="outline"
                        type="button"
                        onClick={() => {
                          setRows(rows - 1);
                        }}
                      >
                        Remove split
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="actions svc-end">
          {feedback}
          <Button type="submit" disabled={busy}>
            Submit for approval
          </Button>
        </div>
      </form>
    </Panel>
  );
}
export function Detail({
  detail,
  base,
  setup,
}: {
  detail: ServiceDetail;
  base: string;
  setup: ServiceSetup;
}) {
  const { caps, company } = useCompany();
  const tpl = detail.template;
  const invoice = detail.invoice;
  const original = totals(invoice.lines);
  const edit =
    ['draft', 'rejected', 'withdrawn'].includes(detail.state) &&
    setup.templates.some((t) => t.active && t.id === tpl.id);
  const canPrepare =
    caps.permissions.includes('accounting.journal.create') &&
    caps.permissions.includes('travel.ticketing.draft');
  const root = base + '/services/' + tpl.id;
  const posted = detail.state === 'posted';
  const journalNumber = posted ? detail.events.find((event) => event.journal)?.journal : undefined;
  const brand = usePrintBranding(
    'invoice',
    undefined,
    true,
    journalNumber ? { journalNumber } : undefined,
  );
  return (
    <div className="stack">
      <PageHeading
        title={detail.number}
        subtitle={tpl.name + ' · ' + accountingDay(detail.date)}
        actions={
          <>
            <LinkButton href={root}>Data list</LinkButton>
            {edit && canPrepare && (
              <LinkButton href={root + '/' + detail.id + '/edit'}>Edit invoice</LinkButton>
            )}
            {allowsSection(caps.sectionAccess, '/services', 'print') && (
              <Button
                variant="outline"
                onClick={() => {
                  window.print();
                }}
              >
                <Printer size={15} />
                Print
              </Button>
            )}
          </>
        }
      />
      <article className="svc-print">
        <BrandLogo profile={brand.data} />
        <Panel title={tpl.name} aside={<Status value={detail.state} />}>
          <div className="panel-body stack">
            <strong>
              {company.legalName} · {detail.number} · {accountingDay(detail.date)} ·{' '}
              {company.baseCurrency}
            </strong>
            <div className="svc-grid">
              <div>
                <span className="muted">Bill to</span>
                <h3>{detail.customer}</h3>
              </div>
              {invoice.reference && (
                <div>
                  Reference
                  <br />
                  <strong>{invoice.reference}</strong>
                </div>
              )}
              {tpl.fields
                .filter((f) => f.print && invoice.values[f.key])
                .map((f) => (
                  <div key={f.key}>
                    {f.label}
                    <br />
                    <strong>{invoice.values[f.key]}</strong>
                  </div>
                ))}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Quantity</th>
                  <th>Unit selling</th>
                  <th>Tax</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.description}</td>
                    <td>{l.quantity}</td>
                    <td>{amount(l.price)}</td>
                    <td>{amount(l.tax)}</td>
                    <td>{amount(totals([l]).Total.toFixed(4))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="svc-end">
              <strong>
                Invoice total · {company.baseCurrency} {amount(original.Total.toFixed(4))}
              </strong>
            </div>
            {posted && (
              <div className="svc-end">
                Net after credits {amount(add(detail.sale, detail.tax).toFixed(4))} · Received{' '}
                {amount(detail.received)} · Balance {amount(detail.due)}
              </div>
            )}
          </div>
        </Panel>
        <BrandEnd profile={brand.data} />
      </article>
      <Panel title="Internal details">
        <div className="panel-body svc-grid">
          <div>
            Supplier
            <br />
            <strong>{detail.supplier?.length ? detail.supplier : '—'}</strong>
          </div>
          <div>
            Cost
            <br />
            <strong>{amount(posted ? detail.cost : original.Cost.toFixed(4))}</strong>
          </div>
          <div>
            Margin
            <br />
            <strong>{amount(posted ? detail.margin : original.Margin.toFixed(4))}</strong>
          </div>
          {posted && (
            <div>
              Supplier balance
              <br />
              <strong>{amount(detail.payable)}</strong>
            </div>
          )}
          {tpl.fields
            .filter((f) => !f.print)
            .map((f) => (
              <div key={f.key}>
                {f.label}
                <br />
                <strong>{invoice.values[f.key]?.length ? invoice.values[f.key] : '—'}</strong>
              </div>
            ))}
          {invoice.note && <div>{invoice.note}</div>}
        </div>
      </Panel>
      {detail.pending && <Notice title="Awaiting approval · balances update after posting" />}
      {posted &&
        !detail.pending &&
        canPrepare &&
        allowsSection(caps.sectionAccess, '/services', 'post') && (
          <Settlement detail={detail} setup={setup} />
        )}
      {detail.events.length > 0 && (
        <Panel title="Approval and payment history">
          <div className="scroll-area">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Action</th>
                  <th>Reference</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Journal</th>
                </tr>
              </thead>
              <tbody>
                {detail.events.map((e) => (
                  <tr key={e.id}>
                    <td>{accountingDay(e.date)}</td>
                    <td>{e.kind === 'invoice' ? 'Invoice' : actions[e.kind as Action]}</td>
                    <td>{e.reference}</td>
                    <td>{amount(e.amount)}</td>
                    <td>
                      <Status value={e.state} />
                    </td>
                    <td>{e.journal ?? '—'}</td>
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
