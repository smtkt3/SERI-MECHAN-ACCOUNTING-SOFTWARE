'use client';
import { useState } from 'react';
import { allowsSection, type ServiceSetup, type ServiceTemplate } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { ArrowDown, ArrowUp, Copy, Layers, Plus, Trash2 } from 'lucide-react';
import { PageHeading, Panel, Status, Notice } from '@/shared/ui';
import { useCompany } from '@/entities/company-session';
import { Field, formText, LinkButton, useServiceSave } from './common';

type Item = ServiceTemplate['fields'][number];
const blank = (label = ''): Item => ({
  key: crypto.randomUUID(),
  label,
  type: 'text',
  options: [],
  required: false,
  print: true,
});
const presets: Record<string, string[]> = {
  'Visa Processing': [
    'Applicant name',
    'Destination country',
    'Visa type',
    'Application date',
    'Status',
  ],
  'Tour Package': ['Tour name', 'Departure date', 'Return date', 'Travellers'],
  'Travel Insurance': ['Insurer', 'Policy reference', 'Start date', 'End date'],
  'Airport Transfer': ['Pickup point', 'Destination', 'Pickup date', 'Flight number'],
};
function presetFields(name: string) {
  return (presets[name] ?? []).map((label) => {
    const f = blank(label);
    if (label.endsWith(' date')) f.type = 'date';
    if (label === 'Travellers') f.type = 'number';
    if (label === 'Status') {
      f.type = 'choice';
      f.options = [
        'Received',
        'Submitted',
        'Processing',
        'Approved',
        'Delivered',
        'Rejected',
        'Cancelled',
      ];
    }
    return f;
  });
}
export function Builder({ base, setup, id }: { base: string; setup: ServiceSetup; id?: string }) {
  const root = base + '/voucher-builder';
  const copies = id?.startsWith('copy-');
  const source = setup.templates.find((t) => t.id === (copies ? id?.slice(5) : id));
  if (!id)
    return (
      <div className="stack">
        <PageHeading
          title="Voucher Management"
          subtitle="Service invoices · Company settings"
          icon={<Layers />}
          actions={
            <LinkButton primary href={root + '/new'}>
              <Plus size={16} />
              Create voucher type
            </LinkButton>
          }
        />
        <Panel
          title="Voucher types"
          aside={<span>{setup.templates.filter((t) => t.active).length} active</span>}
        >
          {!setup.templates.length ? (
            <div className="svc-empty">
              <h3>Create your first service invoice</h3>
              <p>Start with a blank form or choose a travel service below.</p>
            </div>
          ) : (
            <div className="scroll-area">
              <table>
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Prefix</th>
                    <th>Order</th>
                    <th>Version</th>
                    <th>Custom fields</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {setup.templates.map((t) => (
                    <tr key={t.id}>
                      <th>{t.name}</th>
                      <td>{t.prefix}</td>
                      <td>{t.position}</td>
                      <td>{t.revision}</td>
                      <td>{t.fields.length}</td>
                      <td>
                        <Status value={t.active ? 'active' : 'inactive'} />
                      </td>
                      <td>
                        <div className="actions">
                          <LinkButton href={base + '/services/' + t.id}>Register</LinkButton>
                          <LinkButton href={root + '/' + t.id}>Edit</LinkButton>
                          <LinkButton href={root + '/copy-' + t.id}>
                            <Copy size={14} />
                            Duplicate
                          </LinkButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel title="Start from a template">
          <div className="panel-body svc-presets">
            {Object.keys(presets).map((name, i) => (
              <LinkButton key={name} href={root + '/preset-' + String(i)}>
                <Plus size={15} />
                {name}
              </LinkButton>
            ))}
          </div>
        </Panel>
      </div>
    );
  const preset = id.startsWith('preset-')
    ? Object.keys(presets).find((_, i) => id === 'preset-' + String(i))
    : undefined;
  if (!source && id !== 'new' && !preset) return <Notice title="Voucher type unavailable" />;
  return <Editor base={base} setup={setup} source={source} copy={copies} preset={preset} />;
}
function Editor({
  base,
  setup,
  source,
  copy,
  preset,
}: {
  base: string;
  setup: ServiceSetup;
  source?: ServiceTemplate;
  copy?: boolean;
  preset?: string;
}) {
  const editing = source && !copy;
  const { caps } = useCompany();
  const [fields, change] = useState(() => source?.fields ?? presetFields(preset ?? ''));
  const [recognition, recognize] = useState(source?.recognition ?? '');
  const [active, activate] = useState(source?.active ?? true);
  const [name, setName] = useState((copy ? 'Copy of ' : '') + (source?.name ?? preset ?? ''));
  const [prefix, setPrefix] = useState(
    editing ? source.prefix : preset === 'Visa Processing' ? 'VISA' : '',
  );
  const { busy, feedback, save, mark, verification } = useServiceSave();
  const update = (key: string, next: Partial<Item>) => {
    change((list) => list.map((f) => (f.key === key ? { ...f, ...next } : f)));
    mark();
  };
  const move = (i: number, delta: number) => {
    const next = [...fields];
    const [item] = next.splice(i, 1);
    if (item) {
      next.splice(i + delta, 0, item);
      change(next);
      mark();
    }
  };
  const mapping = (
    key: keyof ServiceTemplate['accounts'],
    label: string,
    kind: string,
    required = false,
  ) => (
    <Field label={label + (required ? ' *' : '')}>
      <select required={required} name={key} defaultValue={source?.accounts[key] ?? ''}>
        <option value="">{required ? 'Select account' : 'None'}</option>
        {setup.accounts
          .filter((a) => a.kind === kind)
          .map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
      </select>
    </Field>
  );
  return (
    <>
      {verification}
      <form
        className="stack"
        onChange={mark}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const value = (key: string) => formText(data, key) || undefined;
          void save(
            'template',
            {
              id: editing ? source.id : undefined,
              expectedRevision: editing ? source.revision : 0,
              name,
              prefix,
              position: parseInt(value('position') ?? '', 10),
              active,
              recognition,
              fields,
              accounts: {
                receivable: value('receivable'),
                income: value('income'),
                payable: value('payable'),
                cost: value('cost'),
                tax: value('tax'),
              },
              route: setup.globalRouting
                ? undefined
                : {
                    primaryId: value('primary'),
                    fallbackId: value('backup'),
                    emailEnabled: data.has('email'),
                  },
            },
            (id) =>
              active && allowsSection(caps.sectionAccess, '/services')
                ? base + '/services/' + id
                : base + '/voucher-builder',
          );
        }}
      >
        <PageHeading
          title={editing ? 'Edit voucher type' : 'Create voucher type'}
          subtitle="Settings / Voucher Management"
          actions={<LinkButton href={base + '/voucher-builder'}>All voucher types</LinkButton>}
        />
        <Panel
          title="Voucher identity"
          aside={
            <span className="svc-tag">
              {prefix || 'CODE'} · {name || 'New service'}
            </span>
          }
        >
          <div className="panel-body svc-grid">
            <Field label="Service name *">
              <input
                required
                maxLength={64}
                value={name}
                placeholder="Visa Processing"
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field label="Invoice prefix *">
              <input
                required
                value={prefix}
                readOnly={!!editing}
                placeholder="VISA"
                pattern="[A-Z][A-Z0-9]{1,11}"
                maxLength={12}
                onChange={(e) => {
                  setPrefix(e.target.value.toUpperCase());
                }}
              />
            </Field>
            <Field label="Sidebar order">
              <input
                name="position"
                required
                type="number"
                min="1"
                max="9999"
                defaultValue={source?.position ?? setup.templates.length + 1}
              />
            </Field>
            <label className="svc-check">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => {
                  activate(e.target.checked);
                }}
              />
              Active in sidebar
            </label>
          </div>
        </Panel>
        <Panel
          title="Custom fields"
          aside={
            <Button
              type="button"
              variant="outline"
              disabled={fields.length >= 30}
              onClick={() => {
                change([...fields, blank()]);
                mark();
              }}
            >
              <Plus size={15} />
              Add field
            </Button>
          }
        >
          <div className="panel-body stack">
            <span className="muted">
              Every invoice includes dates, customer, supplier, reference, service lines, cost,
              selling price, tax and notes.
            </span>
            {fields.map((f, i) => (
              <div key={f.key} className="svc-field-row">
                <Field label="Field label">
                  <input
                    required
                    value={f.label}
                    maxLength={60}
                    onChange={(e) => {
                      update(f.key, { label: e.target.value });
                    }}
                  />
                </Field>
                <Field label="Input type">
                  <select
                    value={f.type}
                    onChange={(e) => {
                      update(f.key, { type: e.target.value as Item['type'], options: [] });
                    }}
                  >
                    {Object.entries({
                      text: 'Text',
                      memo: 'Long text',
                      date: 'Date',
                      number: 'Number',
                      checkbox: 'Checkbox',
                      choice: 'Dropdown',
                    }).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </Field>
                <label className="svc-check">
                  <input
                    type="checkbox"
                    checked={f.required}
                    onChange={(e) => {
                      update(f.key, { required: e.target.checked });
                    }}
                  />
                  Required
                </label>
                <label className="svc-check">
                  <input
                    type="checkbox"
                    checked={f.print}
                    onChange={(e) => {
                      update(f.key, { print: e.target.checked });
                    }}
                  />
                  Print
                </label>
                <div className="actions">
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={'Move up ' + f.label}
                    disabled={!i}
                    onClick={() => {
                      move(i, -1);
                    }}
                  >
                    <ArrowUp size={14} />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={'Move down ' + f.label}
                    disabled={i === fields.length - 1}
                    onClick={() => {
                      move(i, 1);
                    }}
                  >
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={'Remove ' + f.label}
                    onClick={() => {
                      change(fields.filter((x) => x !== f));
                      mark();
                    }}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
                {f.type === 'choice' && (
                  <Field label="Choices separated by commas">
                    <input
                      required
                      value={f.options.join(',')}
                      onChange={(e) => {
                        update(f.key, { options: e.target.value.split(',') });
                      }}
                    />
                  </Field>
                )}
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title="Accounting"
          aside={<span className="muted">Company currency · Confirmed services</span>}
        >
          <div className="panel-body svc-grid">
            <Field label="Income treatment *">
              <select
                required
                value={recognition}
                onChange={(e) => {
                  recognize(e.target.value);
                }}
              >
                <option value="">Select treatment</option>
                <option value="gross">Gross sale and supplier cost</option>
                <option value="fee">Fee income and pass-through payable</option>
              </select>
            </Field>
            {mapping('receivable', 'Customer receivable', 'asset', true)}
            {mapping('income', 'Income', 'income', true)}
            {recognition !== 'fee' && mapping('cost', 'Supplier cost', 'expense')}
            {mapping('payable', 'Supplier payable', 'liability', recognition === 'fee')}
            {mapping('tax', 'Tax payable', 'liability')}
          </div>
        </Panel>
        <Panel title="Approval routing">
          {setup.globalRouting ? (
            <div className="panel-body">
              Company approval rules apply. Payments and refunds follow the payment route. Invoices,
              credits and receipts follow the journal route.
            </div>
          ) : (
            <div className="panel-body svc-grid">
              {['primary', 'backup'].map((key, i) => (
                <Field key={key} label={i ? 'Backup reviewer *' : 'Primary reviewer *'}>
                  <select
                    required
                    name={key}
                    defaultValue={i ? source?.route?.fallbackId : source?.route?.primaryId}
                  >
                    <option value="">Choose reviewer</option>
                    {setup.reviewers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
              <label className="svc-check">
                <input
                  type="checkbox"
                  name="email"
                  defaultChecked={source?.route?.emailEnabled ?? false}
                />
                Queue approval emails
              </label>
              <span className="muted">
                Inbox review required. Backup available after 24 hours or email failure.
              </span>
            </div>
          )}
        </Panel>
        <div className="actions svc-end">
          {feedback}
          <Button disabled={busy} type="submit">
            {editing ? 'Save changes' : 'Create voucher type'}
          </Button>
        </div>
      </form>
    </>
  );
}
