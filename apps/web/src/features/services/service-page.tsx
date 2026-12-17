'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { BarChart3, Plus, RefreshCw } from 'lucide-react';
import {
  servicePath,
  allowsSection,
  type ServiceSetup,
  type ServiceDetail,
  type ServiceRegister,
  type ServiceReport,
  type ServiceTemplate,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { PageHeading, Panel, Status, Notice } from '@/shared/ui';
import { accountingDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { DateInput } from '@/shared/date-input';
import { Field, amount, formText, LinkButton, Loading } from './common';
import { Detail, Invoice } from './invoice';
import { Builder } from './builder';
import './services.css';

export function ServicePage({ base, route, id }: { base: string; route: string; id?: string }) {
  const setup = useCompanyQuery<ServiceSetup & { walkthrough?: boolean }>(
    servicePath,
    { view: 'setup' },
    route !== 'service-reports',
  );
  const [tid, did, edit] = id?.split('/') ?? [];
  const current = useCompanyQuery<ServiceDetail>(
    servicePath,
    { view: 'detail', documentId: did ?? '' },
    route === 'services' && !!did && did !== 'new',
    (d) => (d?.pending ? 12000 : false),
  );
  if (route === 'service-reports')
    return (
      <div className="services">
        <ServiceSales base={base} />
      </div>
    );
  if (!setup.data) return <Loading error={setup.error} />;
  const data = setup.data;
  const t = data.templates.find((item) => item.id === tid);
  let inner;
  if (route === 'voucher-builder') inner = <Builder base={base} id={id} setup={data} />;
  else if (!tid)
    inner = (
      <Panel title="Service invoices">
        <div className="panel-body actions">
          {data.templates.map((item) => (
            <LinkButton key={item.id} href={base + '/services/' + item.id}>
              {item.name}
            </LinkButton>
          ))}
        </div>
      </Panel>
    );
  else if (!t) inner = <Notice title="Voucher type unavailable" />;
  else if (!did) inner = <Register key={t.id} base={base} template={t} />;
  else if (did === 'new') inner = <Invoice key={t.id} base={base} setup={data} template={t} />;
  else if (!current.data) inner = <Loading error={current.error} />;
  else if (current.data.templateId !== t.id) inner = <Notice title="Invoice unavailable" />;
  else if (edit === 'edit' && ['draft', 'rejected', 'withdrawn'].includes(current.data.state))
    inner = <Invoice base={base} template={t} setup={data} detail={current.data} />;
  else inner = <Detail base={base} detail={current.data} setup={data} />;
  if (
    data.walkthrough &&
    ((route === 'voucher-builder' && id) || did === 'new' || edit === 'edit')
  ) {
    return (
      <div className="services stack">
        <Notice title="Read-only example · Saving and posting are off" />
        <fieldset disabled className="svc-walkthrough">
          {inner}
        </fieldset>
      </div>
    );
  }
  return <div className="services">{inner}</div>;
}
function Filters({
  search,
  apply,
}: {
  search?: boolean;
  apply: (p: Record<string, string>) => void;
}) {
  return (
    <form
      className="svc-filters"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const p: Record<string, string> = {};
        for (const name of ['from', 'to', 'search']) {
          const s = formText(data, name).trim();
          if (s) p[name] = s;
        }
        apply(p);
      }}
      onReset={() => {
        apply({});
      }}
    >
      {search && (
        <Field label="Find invoice">
          <input
            name="search"
            placeholder="Invoice, customer, supplier or reference"
            maxLength={100}
          />
        </Field>
      )}
      <Field label="From">
        <DateInput name="from" />
      </Field>
      <Field label="To">
        <DateInput name="to" />
      </Field>
      <Button type="submit">Apply</Button>
      <Button type="reset" variant="outline">
        Reset
      </Button>
    </form>
  );
}
function Register({ base, template }: { base: string; template: ServiceTemplate }) {
  const { company, caps } = useCompany();
  const [filters, apply] = useState<Record<string, string>>({});
  const [pages, paginate] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const list = useCompanyQuery<ServiceRegister>(
    servicePath,
    { view: 'register', templateId: template.id, ...filters, ...(cursor ? { cursor } : {}) },
    true,
    (d) => (d?.items.some((i) => i.pending) ? 15000 : false),
  );
  const root = base + '/services/' + template.id;
  const next = list.data?.nextCursor;
  return (
    <div className="stack">
      <PageHeading
        title={template.name}
        subtitle={'Service invoices · ' + company.baseCurrency + ' · ' + template.prefix}
        actions={
          <>
            {caps.permissions.includes('accounting.posting_config.manage') &&
              allowsSection(caps.sectionAccess, '/voucher-builder') && (
                <LinkButton href={base + '/voucher-builder/' + template.id}>Edit type</LinkButton>
              )}
            {template.active &&
              caps.permissions.includes('travel.ticketing.draft') &&
              caps.permissions.includes('accounting.journal.create') &&
              allowsSection(caps.sectionAccess, '/services', 'create') && (
                <LinkButton primary href={root + '/new'}>
                  <Plus size={15} />
                  New invoice
                </LinkButton>
              )}
          </>
        }
      />
      <Panel
        title="Invoice register"
        aside={
          <Button variant="outline" onClick={() => void list.refetch()}>
            <RefreshCw size={14} />
            Refresh
          </Button>
        }
      >
        <Filters
          search
          apply={(p) => {
            apply(p);
            paginate([]);
          }}
        />
        {!list.data ? (
          <Loading error={list.error} />
        ) : list.data.items.length === 0 ? (
          <div className="svc-empty">No invoices found</div>
        ) : (
          <div className="scroll-area">
            <table>
              <thead>
                <tr>
                  <th>Invoice no.</th>
                  <th>Date</th>
                  <th>Customer</th>
                  <th>Supplier</th>
                  <th>Status</th>
                  <th>Sales</th>
                  <th>Tax</th>
                  <th>Collected</th>
                  <th>Due</th>
                  <th>Payable</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((i) => (
                  <tr key={i.id}>
                    <th>
                      <WorkspaceLink className="text-link" href={root + '/' + i.id}>
                        {i.number}
                      </WorkspaceLink>
                    </th>
                    <td>{accountingDay(i.date)}</td>
                    <td>{i.customer}</td>
                    <td>{i.supplier ?? '—'}</td>
                    <td>
                      <Status value={i.pending ? 'pending' : i.state} />
                    </td>
                    {[i.sale, i.tax, i.received, i.due, i.payable].map((a, n) => (
                      <td key={n} className="svc-money">
                        {i.state === 'posted' ? amount(a) : '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(!!next || pages.length > 0) && (
          <div className="actions panel-body">
            <Button
              variant="outline"
              disabled={!pages.length}
              onClick={() => {
                paginate(pages.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!next}
              onClick={() => {
                if (next) paginate([...pages, next]);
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
function ServiceSales({ base }: { base: string }) {
  const { company, caps } = useCompany();
  const [filters, apply] = useState<Record<string, string>>({});
  const report = useCompanyQuery<ServiceReport>(servicePath, { view: 'report', ...filters });
  return (
    <div className="stack">
      <PageHeading
        icon={<BarChart3 />}
        title="Service Sales & Balances"
        subtitle={company.legalName + ' · ' + company.baseCurrency + ' · Posted entries only'}
        actions={
          <>
            <Button variant="outline" onClick={() => void report.refetch()}>
              Refresh
            </Button>
            {allowsSection(caps.sectionAccess, '/service-reports', 'print') && (
              <Button
                onClick={() => {
                  window.print();
                }}
              >
                Print report
              </Button>
            )}
          </>
        }
      />
      <Panel title="Service performance">
        <Filters apply={apply} />
        <div className="panel-body muted">
          {filters.from ? accountingDay(filters.from) : 'All dates'} –{' '}
          {filters.to ? accountingDay(filters.to) : 'Latest'} · Sales and settlements include
          credits and refunds. Balances include prior periods.
        </div>
        {!report.data ? (
          <Loading error={report.error} />
        ) : !report.data.items.length ? (
          <div className="svc-empty">No voucher types yet</div>
        ) : (
          <div className="scroll-area">
            <table>
              <thead>
                <tr>
                  {[
                    'Service',
                    'Invoices',
                    'Sales',
                    'Supplier cost',
                    'Tax',
                    'Income',
                    'Margin',
                    'Collected',
                    'Paid',
                    'Due',
                    'Payable',
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.data.items.map((i) => (
                  <tr key={i.id}>
                    <th>
                      {allowsSection(caps.sectionAccess, '/services') ? (
                        <WorkspaceLink className="text-link" href={base + '/services/' + i.id}>
                          {i.name}
                        </WorkspaceLink>
                      ) : (
                        i.name
                      )}
                    </th>
                    <td>{i.count}</td>
                    {[
                      i.sale,
                      i.cost,
                      i.tax,
                      i.income,
                      i.margin,
                      i.received,
                      i.paid,
                      i.due,
                      i.payable,
                    ].map((v, n) => (
                      <td key={n} className="svc-money">
                        {amount(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
