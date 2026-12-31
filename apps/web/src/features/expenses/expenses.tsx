'use client';
import { useState, useRef, useEffect } from 'react';
import { redirect, useSearchParams } from 'next/navigation';
import {
  allowsSection,
  expenseCommandSchema,
  type ExpenseCommand,
  type ExpenseItem,
  type ExpenseRule,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { CalendarDays, Plus, RotateCw, ChartColumn } from 'lucide-react';
import { useCompany } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { PageHeading, Failure, Notice } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { exact, localDay } from '@/shared/format';
import { CashVoucherEditor } from '@/features/journals/cash-voucher-editor';
import { path, useExpenses } from './commitments';
import { sum, plus, isDue, available } from './model';
import { ExpenseDashboard, Library } from './hub';
import { RuleEditor } from './rule-editor';
import { Detail } from './detail';
import { Analysis } from './analysis';
import { ExpenseRegister, useExpenseFilters } from './expense-register';
import type { StartPayment } from './bill-actions';
import './expenses.css';

const titles: Record<string, string> = {
  'expense-analysis': 'Expense Analysis',
  'expense-dashboard': 'Expense Dashboard',
  'expense-templates': 'Categories & Templates',
};
export function Expenses({ base, route }: { base: string; route: string }) {
  const params = useSearchParams();
  const oldType =
    route === 'expense-once' ? 'once' : route === 'expense-instalments' ? 'instalment' : null;
  if (oldType || route === 'expense-bills') {
    const next = new URLSearchParams(params);
    if (oldType) next.set('type', oldType);
    else if (!next.has('view')) next.set('view', 'Outstanding');
    redirect(base + '/expenses?' + next.toString());
  }
  return <ExpenseWorkspace key={base + '?' + params.toString()} route={route} base={base} />;
}

function ExpenseWorkspace({ base, route }: { base: string; route: string }) {
  const analysis = route === 'expense-analysis',
    dashboard = route === 'expense-dashboard',
    library = route === 'expense-templates';
  const [seed, setSeed] = useState<ExpenseRule>();
  const [accrue, setPayAfter] = useState('');
  const { company, timezone, profile, caps, generation, scope, refreshAfterChange, dirty } =
    useCompany();
  const today = localDay(timezone);
  const params = useSearchParams();
  const q = useExpenses();
  const data = q.data;
  const [month, setMonth] = useState(today.slice(0, 7));
  const controls = useExpenseFilters(
    ['expenses-v1', profile.id, generation, base].join(':'),
    today,
    params.get('view'),
    params.get('type'),
  );
  const [focus, select] = useState(params.get('item') ?? params.get('plan') ?? '');
  const quick = route === 'expenses' && params.get('new') === 'once' && !focus;
  const [editor, edit] = useState<'' | 'new' | 'copy' | 'edit' | 'renew'>(() =>
    quick &&
    caps.permissions.includes('accounting.journal.create') &&
    !caps.roles.includes('external_auditor') &&
    allowsSection(caps.sectionAccess, '/payment-vouchers', 'create')
      ? 'new'
      : '',
  );
  const [payment, pay] = useState<{ item: ExpenseItem; amount: string }>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<unknown>();
  const [info, setInfo] = useState('');
  useEffect(() => {
    dirty(!!editor);
    return () => {
      dirty(false);
    };
  }, [editor, dirty]);

  const permitted = (action: 'create' | 'edit' | 'cancel') =>
    caps.permissions.includes('accounting.journal.create') &&
    !caps.roles.includes('external_auditor') &&
    allowsSection(caps.sectionAccess, '/payment-vouchers', action);
  const item = data?.items.find((i) => i.id === focus);
  const plan = data?.plans.find((p) => p.id === (item?.planId ?? focus));
  const reset = () => {
    setSeed(undefined);
    setPayAfter('');
    edit('');
    pay(undefined);
    select('');
    setInfo('');
    setError(undefined);
  };
  const show = (id: string) => {
    reset();
    select(id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  async function request(body: object, attachment = false, payNow = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setInfo('');
    try {
      const response = await erp<{ id?: string; url?: string }>(
        generation,
        path + (attachment ? '/file' : ''),
        scope,
        {},
        { method: 'POST', body },
      );
      if (response.url) {
        window.open(response.url, '_blank', 'noopener,noreferrer');
        return;
      }
      await refreshAfterChange(path);
      if (editor) {
        if (payNow) setPayAfter(response.id ?? '');
        select('action' in body && body.action === 'preset' ? '' : (response.id ?? ''));
        edit('');
      }
      setInfo(
        attachment
          ? 'Document saved.'
          : 'action' in body && body.action === 'preset'
            ? 'Template saved · No bill created'
            : 'action' in body && body.action === 'archive-preset'
              ? 'Template archived'
              : 'Saved · Calendar updated',
      );
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function save(input: ExpenseCommand, payNow = false) {
    const result = expenseCommandSchema.safeParse(input);
    if (!result.success) {
      setInfo(result.error.issues.map((x) => x.message).join(' · '));
      return;
    }
    void request(result.data, false, payNow);
  }
  function file(f: File | string) {
    if (typeof f === 'string') {
      void request({ action: 'download', id: f }, true);
      return;
    }
    if (f.size > 614400 || !f.size) {
      setInfo('Choose a file up to 600 KiB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      void request(
        {
          action: 'upload',
          operationId: crypto.randomUUID(),
          name: f.name,
          planId: plan?.id,
          itemId: item?.id ?? null,
          data: typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined,
        },
        true,
      );
    reader.onerror = () => {
      setInfo('The document could not be read.');
    };
    reader.readAsDataURL(f);
  }
  useEffect(() => {
    if (!accrue || !data) return;
    const first = data.items.find((x) => x.planId === accrue && x.confirmed && isDue(x));
    if (first) {
      select(first.id);
      pay({ item: first, amount: available(first).toFixed() });
      setPayAfter('');
    }
  }, [accrue, data]);
  if (!q.enabled)
    return <Notice title="Select company-wide accounting records to view expenses." />;
  if (q.error) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!data) return <Notice title="Loading expenses…" />;
  if (payment) {
    const { item: i, amount } = payment;
    const account = data.accounts.find((a) => a.id === (i.accrual?.accountId ?? i.rule.accountId));
    if (!account || !permitted('create'))
      return <Notice title="Payment account or access unavailable" />;
    return (
      <div className="stack">
        <Button
          variant="outline"
          onClick={() => {
            pay(undefined);
          }}
        >
          Back to {i.rule.name}
        </Button>
        <PageHeading
          title="Payment Voucher"
          subtitle={company.legalName + ' · ' + company.baseCurrency}
        />
        <CashVoucherEditor
          base={base}
          kind="payment"
          expense={{
            reference: [i.rule.name, i.due, i.reference].filter(Boolean).join(' · '),
            funding: i.rule.fundingId ?? '',
            line: {
              direction: 'debit',
              accountId: account.id,
              classification: account.classification,
              amount,
              currency: company.baseCurrency,
              payee: i.rule.vendor,
              description: 'EXP/' + i.id + '/' + String(i.version),
            },
          }}
        />
      </div>
    );
  }
  const title = titles[route] ?? 'Manage Expenses';
  const rows =
    dashboard || analysis
      ? data.items.filter((i) => i.due.startsWith(month) && i.status === 'open')
      : [];
  const startPayment: StartPayment = (i, amount, payee) => {
    select(i.id);
    pay({ item: { ...i, rule: { ...i.rule, vendor: payee } }, amount });
    window.scrollTo({ top: 0 });
  };
  const kpis = [
    ['Scheduled', sum(rows, (i) => i.amount)],
    ['Estimated', sum(rows.filter((i) => !i.confirmed))],
    ['Paid', sum(rows, (i) => i.paid)],
    ['Outstanding', sum(rows)],
    ['Overdue', sum(rows.filter((i) => i.due < today))],
  ] as const;
  const first =
    editor === 'renew' && plan?.rule.expiry
      ? plus(plan.rule.expiry, 1)
      : editor === 'edit' && item && item.original >= today
        ? item.original
        : editor === 'edit' && plan
          ? (data.items.find(
              (i) =>
                i.planId === plan.id &&
                i.original >= today &&
                i.status === 'open' &&
                i.rule.start === plan.rule.start,
            )?.original ?? today)
          : today;
  return (
    <div className="stack expense-page">
      <PageHeading
        title={title}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          <>
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/calendar'}>
                <CalendarDays size={16} />
                Calendar
              </WorkspaceLink>
            </Button>
            <Button asChild variant="outline">
              <WorkspaceLink href={base + (analysis ? '/expenses' : '/expense-analysis')}>
                <ChartColumn size={16} />
                {analysis ? 'Manage Expenses' : 'Analysis'}
              </WorkspaceLink>
            </Button>
            {!analysis && !editor && !plan && permitted('create') && (
              <Button
                onClick={() => {
                  reset();
                  edit('new');
                }}
              >
                <Plus size={16} />
                {library ? 'New template' : 'New Expense'}
              </Button>
            )}
          </>
        }
      />
      {error !== undefined && error !== null && (
        <Failure
          error={error}
          retry={() => {
            setError(undefined);
            void q.refetch();
          }}
        />
      )}
      {info && <div role="status">{info}</div>}
      {editor ? (
        <RuleEditor
          key={editor + focus}
          data={data}
          source={plan}
          seed={seed}
          preset={library && !seed}
          kind={
            quick && editor === 'new'
              ? 'once'
              : route === 'expenses' && controls.filters.type !== 'all'
                ? controls.filters.type
                : 'fixed'
          }
          editing={editor === 'edit'}
          actor={profile.id}
          start={first}
          currency={company.baseCurrency}
          busy={busy}
          close={reset}
          onSave={(rule, effective, mode) => {
            if (mode === 'preset') {
              save({ action: 'preset', operationId: crypto.randomUUID(), rule });
              return;
            }
            save(
              editor === 'edit' && plan
                ? {
                    action: 'replace',
                    rule,
                    effective,
                    id: plan.id,
                    version: plan.version,
                    operationId: crypto.randomUUID(),
                  }
                : { action: 'create', rule, operationId: crypto.randomUUID() },
              mode === 'pay',
            );
          }}
        />
      ) : plan ? (
        <Detail
          key={focus + '-' + String(item?.version ?? plan.version)}
          data={data}
          base={base}
          plan={plan}
          item={item}
          busy={busy}
          write={permitted('edit')}
          canCancel={permitted('cancel')}
          today={today}
          save={save}
          select={show}
          pay={startPayment}
          file={file}
          change={edit}
          close={reset}
        />
      ) : library ? (
        <Library
          data={data}
          create={
            permitted('create')
              ? (rule) => {
                  reset();
                  setSeed(rule);
                  edit('new');
                }
              : undefined
          }
          archive={
            permitted('cancel')
              ? (id) => {
                  save({ action: 'archive-preset', id, operationId: crypto.randomUUID() });
                }
              : undefined
          }
        />
      ) : route === 'expenses' ? (
        <ExpenseRegister
          controls={controls}
          today={today}
          data={data}
          refresh={() => {
            void q.refetch();
          }}
          actions={{
            base,
            busy,
            write: permitted('edit'),
            create: permitted('create'),
            cancel: permitted('cancel'),
            save,
            pay: startPayment,
            show,
            edit: (p, intent) => {
              show(p.id);
              edit(intent);
            },
          }}
        />
      ) : (
        <>
          <div className="expense-heading">
            <label className="expense-inline">
              Billing month
              <input
                type="month"
                value={month}
                onChange={(e) => {
                  if (e.target.value) {
                    setMonth(e.target.value);
                  }
                }}
              />
            </label>
            <Button variant="outline" onClick={() => void q.refetch()}>
              <RotateCw size={14} />
              Refresh
            </Button>
          </div>

          <div className="expense-kpis">
            {kpis.map(([label, v]) => (
              <div key={label}>
                <span>{label}</span>
                <b>{exact(v.toFixed())}</b>
              </div>
            ))}
          </div>

          {dashboard ? (
            <ExpenseDashboard
              base={base}
              data={data}
              rows={rows}
              today={today}
              month={month}
              show={show}
            />
          ) : (
            <Analysis data={data} rows={rows} month={month} today={today} />
          )}
        </>
      )}
    </div>
  );
}
