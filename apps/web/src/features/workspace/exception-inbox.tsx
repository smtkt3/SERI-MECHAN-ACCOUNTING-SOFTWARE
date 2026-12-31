'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { transactionLabel } from '@erp/contracts';
import { RefundFollowUps } from '@/features/ticketing/refund-follow-ups';
import { edition } from '@/shared/edition';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  exceptionDispositionSchema,
  exceptionSeveritySchema,
  exceptionViewSchema,
  type ExceptionExport,
  type ExceptionPage,
  type ExceptionRow,
  type ExceptionScanResult,
  type ExceptionSeverity,
  type ExceptionSummary,
  type ExceptionView,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import {
  companyPrefix,
  invalidateResources,
  refreshAuthorization,
} from '@/entities/company-queries';
import type { ComparedTicket } from '@/features/ticketing/ticket-compare-data';
import { ApiError, erp } from '@/shared/api';
import { Grid, type GridColumn } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import {
  coverageLabels,
  dispositionLabels,
  exceptionAmount,
  exceptionDate,
  exceptionPath,
  exceptionPermission,
  exceptionRefreshInterval,
  exceptionStatus,
  exceptionViews,
  label,
  relatedDocumentLabel,
  scanLabels,
  sourceConditionLabels,
  sourceLink,
} from './exception-shared';
import { ExceptionDetailDrawer } from './exception-drawer';
import { ExceptionSummaryCards } from './exception-summary';
import { ActionBrief, compactColumns } from './action-centre';
import { useEffectEvent } from 'react';
import { ListFilter, Settings2, Layers } from 'lucide-react';
const TicketCompare = dynamic(
  () => import('@/features/ticketing/ticket-compare').then((module) => module.TicketCompare),
  { loading: () => <Notice title="Opening the supplier comparison" /> },
);
const returnChecks = new Set<string>();

interface Filters {
  search: string;
  category: string;
  severity: ExceptionSeverity | '';
  overdue: boolean;
  openOnly: boolean;
  disposition: NonNullable<ExceptionRow['disposition']> | '';
  closedToday: boolean;
  sort: 'detected' | 'priority' | 'deadline';
  direction: 'asc' | 'desc';
  waiting: boolean;
  repeating: boolean;
  rule: string;
}

const defaults: Filters = {
  search: '',
  category: '',
  severity: '',
  overdue: false,
  openOnly: true,
  disposition: '',
  closedToday: false,
  sort: 'priority',
  direction: 'desc',
  repeating: false,
  waiting: true,
  rule: '',
};

const categories = [
  ['ticketing', 'Ticketing'],
  ['refunds', 'Refunds'],
  ['receivables', 'Customer collections'],
  ['payables', 'Supplier obligations'],
  ['approvals', 'Approvals and posting'],
  ['recovery', 'Operation recovery'],
  ['reconciliations', 'Accounting and airline reconciliation'],
  ['cheques', 'Cheques'],
  ['integrations', 'Integration and operations'],
] as const;

interface InboxSelection {
  view: ExceptionView;
  filters: Filters;
  pageSize: number;
}
const remembered = new Map<string, InboxSelection>();

function initialSelection(key: string, query: string): InboxSelection {
  const last = remembered.get(key);
  if (!query) return last ?? { view: 'all', filters: defaults, pageSize: 25 };
  return selectionFromQuery(new URLSearchParams(query), last?.pageSize ?? 25);
}

function selectionFromQuery(params: URLSearchParams, pageSize: number): InboxSelection {
  const view = exceptionViewSchema.safeParse(params.get('view'));
  const severity = exceptionSeveritySchema.safeParse(params.get('severity'));
  const disposition = exceptionDispositionSchema.safeParse(params.get('disposition'));
  const verifiedToday = params.get('resolvedToday') === 'true';
  return {
    view: view.success ? view.data : 'all',
    pageSize,
    filters: {
      ...defaults,
      severity: severity.success ? severity.data : '',
      waiting: params.get('waiting') === 'true',
      repeating: params.get('repeating') === 'true',
      rule: /^[a-z][a-z0-9_-]{0,63}$/.test(params.get('rule') ?? '')
        ? (params.get('rule') ?? '')
        : '',
      category: categories.find(([key]) => key === params.get('category'))?.[0] ?? '',
      overdue: params.get('overdue') === 'true',
      openOnly: params.get('openOnly') === 'true',
      disposition: disposition.success ? disposition.data : verifiedToday ? 'verified' : '',
      closedToday: verifiedToday || params.get('closedToday') === 'true',
    },
  };
}
function remember(key: string, selection: InboxSelection) {
  remembered.delete(key);
  remembered.set(key, selection);
  if (remembered.size > 15) {
    const first = remembered.keys().next();
    if (!first.done) remembered.delete(first.value);
  }
}

export function ExceptionInbox({ base }: { base: string }) {
  const workspace = useCompany();
  const query = useSearchParams().toString();
  const scopeKey = JSON.stringify([...companyPrefix(workspace), workspace.entitlement]);
  if (!workspace.caps.permissions.includes(exceptionPermission))
    return (
      <Notice title="Access restricted" tone="error">
        This company role cannot open the Action Centre.
      </Notice>
    );
  return <InboxWorkspace key={scopeKey + query} memoryKey={scopeKey} query={query} base={base} />;
}

function InboxWorkspace({
  base,
  memoryKey,
  query,
}: {
  base: string;
  memoryKey: string;
  query: string;
}) {
  const workspace = useCompany();
  const verification = useCommandVerification();
  const { caps, generation, scope, company, timezone } = workspace;
  const client = useQueryClient();
  const [selection, setSelection] = useState(() => initialSelection(memoryKey, query));
  const [draft, setDraft] = useState(selection.filters);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string>();
  const [scan, setScan] = useState<ExceptionScanResult>();
  const [command, setCommand] = useState<'scan' | 'export'>();
  const [commandError, setCommandError] = useState<unknown>();
  const [commandNotice, setCommandNotice] = useState('');
  const [advanced, toggleAdvanced] = useState(false);
  const [expanded, expand] = useState(false);
  const [combine, group] = useState(true);
  const [cluster, drill] = useState<string>();
  const [parentPage, rememberPage] = useState(1);
  const grouped = combine && !expanded && !cluster && selection.view !== 'resolved';
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = () => activeRequest.current?.abort();
    window.addEventListener('erp-workspace-leaving', abort);
    window.addEventListener('erp-session-lost', abort);
    window.addEventListener('pagehide', abort);
    return () => {
      abort();
      window.removeEventListener('erp-workspace-leaving', abort);
      window.removeEventListener('erp-session-lost', abort);
      window.removeEventListener('pagehide', abort);
    };
  }, []);
  const canScan = caps.permissions.includes('operations.exceptions.scan');
  const canExport = caps.permissions.includes('operations.exceptions.export');
  const canConfigure = caps.permissions.includes('operations.exceptions.configure');
  const canCompare =
    caps.permissions.includes('travel.ticketing.read') &&
    caps.permissions.includes('travel.ticketing.cost');

  const filters = selection.filters;
  const params: Record<string, string> = {
    view: selection.view,
    sort: filters.sort,
    direction: filters.direction,
    page: String(page),
    pageSize: String(selection.pageSize),
    ...(filters.search.trim() ? { search: filters.search.trim() } : {}),
    ...(filters.category ? { category: filters.category } : {}),
    ...(filters.severity ? { severity: filters.severity } : {}),
    ...(grouped ? { grouped: 'true' } : {}),
    ...(cluster ? { cluster } : {}),
    ...(filters.rule ? { rule: filters.rule } : {}),
    ...(filters.repeating ? { repeating: 'true' } : {}),
    ...(filters.waiting ? { waiting: 'true' } : {}),
    ...(filters.overdue ? { overdue: 'true' } : {}),
    ...(filters.openOnly ? { openOnly: 'true' } : {}),
    ...(filters.disposition ? { disposition: filters.disposition } : {}),
    ...(filters.closedToday ? { closedToday: 'true' } : {}),
  };
  const summary = useCompanyQuery<ExceptionSummary>(
    exceptionPath + '/summary',
    {},
    true,
    () => exceptionRefreshInterval,
  );
  const register = useCompanyQuery<ExceptionPage>(
    exceptionPath,
    params,
    true,
    () => exceptionRefreshInterval,
  );
  const maximumPage = Math.max(1, Math.ceil((register.data?.total ?? 0) / selection.pageSize));
  const filtersApplied = [
    filters.search,
    filters.severity,
    filters.category,
    filters.overdue,
    filters.repeating,
    filters.rule,
    filters.closedToday,
    filters.disposition,
    selection.view === 'unassigned' || selection.view === 'snoozed',
  ].filter(Boolean).length;
  const chooseView = (view: ExceptionView) => {
    apply({
      ...selection,
      view,
      filters: {
        ...defaults,
        waiting: view === 'all',
        openOnly: view !== 'resolved',
        sort: view === 'resolved' ? 'detected' : 'priority',
      },
    });
  };
  function show(row: ExceptionRow) {
    if (row.groupId && (row.groupCount ?? 0) > 1) {
      rememberPage(page);
      drill(row.groupId);
      setPage(1);
    } else setSelected(row.id);
  }
  const autoCheck = useEffectEvent(() => {
    if (canScan && verification.assured() && returnChecks.delete(memoryKey)) void run('scan');
  });
  useEffect(() => {
    autoCheck();
  }, [memoryKey]);

  function apply(next: InboxSelection) {
    drill(undefined);
    remember(memoryKey, next);
    setSelection(next);
    setDraft(next.filters);
    setPage(1);
  }

  function selectIndicator(criteria: URLSearchParams) {
    apply(selectionFromQuery(criteria, selection.pageSize));
  }

  async function run(action: 'scan' | 'export') {
    if (activeRequest.current) return;
    if (action === 'scan' && !verification.authorize()) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setCommand(action);
    setCommandError(undefined);
    setCommandNotice('');
    try {
      if (action === 'scan') {
        const result = await erp<ExceptionScanResult>(
          generation,
          exceptionPath + '/scan',
          scope,
          {},
          {
            method: 'POST',
            body: {},
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        await invalidateResources(client, workspace, [exceptionPath]);
        // The AbortSignal may change while invalidation awaits responses.
        if (!(controller.signal.aborted as boolean)) setScan(result);
      } else {
        const criteria = { ...params };
        delete criteria.grouped;
        delete criteria.page;
        delete criteria.pageSize;
        const result = await erp<ExceptionExport>(
          generation,
          exceptionPath + '/export',
          scope,
          criteria,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' }));
        const save = document.createElement('a');
        save.href = url;
        save.download = 'exception-register.csv';
        save.click();
        playFeedback('exported');
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1000);
        setCommandNotice(
          result.count.toLocaleString(edition.locale) + ' authorized records exported.',
        );
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (verification.promptFor(error)) return;
        setCommandError(error);
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          await Promise.all([
            refreshAuthorization(client, workspace, scope),
            invalidateResources(client, workspace, [exceptionPath]),
          ]);
        }
      }
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setCommand(undefined);
    }
  }

  const columns: GridColumn<ExceptionRow>[] = [
    {
      key: 'priority',
      label: 'Priority',
      render: (row) => (
        <span
          className={
            'status exception-priority ' +
            (row.severity === 'critical'
              ? 'status-risk'
              : row.severity === 'high'
                ? 'status-pending'
                : 'status-neutral')
          }
        >
          <span aria-hidden="true" />
          {row.severity}
        </span>
      ),
    },
    {
      key: 'reference',
      label: 'Reference',
      render: (row) => (
        <Button
          className="mono exception-register-title"
          variant="ghost"
          aria-haspopup="dialog"
          aria-label={'Open exception ' + row.reference}
          onClick={() => {
            setSelected(row.id);
          }}
        >
          {row.reference}
        </Button>
      ),
    },
    {
      key: 'title',
      label: 'Exception',
      render: (row) => (
        <button
          type="button"
          className="text-link exception-register-title exception-cell"
          aria-haspopup="dialog"
          onClick={() => {
            setSelected(row.id);
          }}
        >
          {row.title}
        </button>
      ),
    },
    { key: 'category', label: 'Category', render: (row) => label(row.category) },
    {
      key: 'document',
      label: 'Related document',
      render: (row) => {
        const href = sourceLink(base, row.sourcePath);
        const document = relatedDocumentLabel(row);
        if (!href) return row.sourceReference ?? '—';
        return (
          <div className="exception-cell">
            <WorkspaceLink className="text-link" href={href}>
              {document}
            </WorkspaceLink>
            {row.sourceReference && row.sourceLinkKind === 'workspace' && (
              <small className="exception-status-detail muted">
                Opens {transactionLabel(row.sourceType)} workspace
              </small>
            )}
          </div>
        );
      },
    },
    { key: 'amount', label: 'Amount', amount: true, render: (row) => exceptionAmount(row) },
    { key: 'department', label: 'Department', render: (row) => row.department },
    {
      key: 'assignee',
      label: 'Assigned employee',
      render: (row) => (
        <>
          <span>
            {row.assigneeName ??
              (row.reassignmentRequired ? 'Previous assignee unavailable' : 'Unassigned')}
          </span>
          {row.reassignmentRequired && (
            <small className="exception-status-detail exception-attention">
              Reassignment required
            </small>
          )}
        </>
      ),
    },
    {
      key: 'detected',
      label: 'Detected',
      render: (row) => exceptionDate(row.detectedAt, timezone),
    },
    {
      key: 'deadline',
      label: 'Follow-up deadline',
      render: (row) => exceptionDate(row.deadline, timezone),
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => (
        <>
          <span>{exceptionStatus(row)}</span>
          <small className="exception-status-detail muted">
            {sourceConditionLabels[row.sourceCondition]}
          </small>
        </>
      ),
    },
    {
      key: 'action',
      label: 'Recommended action',
      render: (row) => <div className="exception-cell">{row.recommendedAction}</div>,
    },
  ];

  return (
    <div className="stack exception-inbox">
      <PageHeading
        title="Action Centre"
        subtitle={company.legalName}
        actions={
          <>
            <Button
              variant="outline"
              aria-label="Refresh inbox"
              title="Refresh"
              onClick={() => void invalidateResources(client, workspace, [exceptionPath])}
            >
              <RefreshCw size={15} />
            </Button>
            {canConfigure && (
              <Button asChild variant="outline">
                <WorkspaceLink href={base + '/settings/action-centre'}>
                  <Settings2 size={15} />
                  Settings
                </WorkspaceLink>
              </Button>
            )}
            {canScan && (
              <Button
                variant="outline"
                disabled={!!command}
                onClick={() => {
                  void run('scan');
                }}
              >
                <Search size={15} aria-hidden="true" />{' '}
                {command === 'scan'
                  ? 'Scanning…'
                  : scan?.more && scan.state !== 'busy'
                    ? 'Continue scan'
                    : 'Check sources'}
              </Button>
            )}
          </>
        }
      />
      {verification.dialog}
      {!!commandError && <Failure error={commandError} />}
      {commandNotice && (
        <p role="status" className="muted">
          {commandNotice}
        </p>
      )}
      {scan && (
        <Notice
          title={scanLabels[scan.state]}
          tone={scan.state === 'complete' || scan.state === 'incomplete' ? 'info' : 'warning'}
        >
          {scan.state === 'busy'
            ? 'Coverage will update when the running scan records its progress.'
            : scan.processed.toLocaleString(edition.locale) + ' records checked in this batch.'}
          {(scan.state === 'partial' || scan.state === 'failed') &&
            ' Cases with unverified sources retain their existing records.'}
        </Notice>
      )}
      {summary.error ? (
        <Failure error={summary.error} retry={() => void summary.refetch()} />
      ) : summary.data ? (
        <>
          <ExceptionSummaryCards summary={summary.data} base={base} select={selectIndicator} />
          <ActionBrief summary={summary.data} onSelect={selectIndicator} />
        </>
      ) : (
        <div role="status" className="route-progress">
          Loading briefing…
        </div>
      )}
      <div className="ac-toolbar">
        <div className="exception-tabs" role="group" aria-label="Action Centre views">
          {exceptionViews
            .filter(([view]) => view !== 'unassigned' && view !== 'snoozed')
            .map(([view, title]) => (
              <button
                type="button"
                key={view}
                aria-pressed={
                  selection.view === view ||
                  (view === 'all' && ['unassigned', 'snoozed'].includes(selection.view))
                }
                onClick={() => {
                  chooseView(view);
                }}
              >
                {title}
                {view === 'verification' && summary.data?.awaitingVerification
                  ? ' · ' + String(summary.data.awaitingVerification)
                  : ''}
              </button>
            ))}
        </div>
        <form
          className="ac-search"
          onSubmit={(e) => {
            e.preventDefault();
            apply({ ...selection, filters: { ...filters, search: draft.search } });
          }}
        >
          <input
            type="search"
            aria-label="Search exception text"
            placeholder="Search issue or reference"
            value={draft.search}
            maxLength={100}
            onChange={(e) => {
              setDraft({ ...draft, search: e.target.value });
            }}
          />
          <button type="submit" aria-label="Search">
            <Search size={15} />
          </button>
        </form>
        <select
          aria-label="Filter category"
          value={filters.category}
          onChange={(e) => {
            apply({ ...selection, filters: { ...filters, category: e.target.value, rule: '' } });
          }}
        >
          <option value="">All categories</option>
          {categories.map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          aria-expanded={advanced}
          onClick={() => {
            toggleAdvanced(!advanced);
          }}
        >
          <ListFilter size={15} />
          More options{filtersApplied ? ' · ' + String(filtersApplied) : ''}
        </Button>
      </div>
      {advanced && (
        <div className="panel ac-filters">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              apply({ ...selection, filters: draft });
              toggleAdvanced(false);
            }}
          >
            <label>
              Queue
              <select
                value={selection.view}
                onChange={(e) => {
                  chooseView(exceptionViewSchema.parse(e.target.value));
                }}
              >
                {exceptionViews.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Priority
              <select
                value={draft.severity}
                onChange={(e) => {
                  setDraft({
                    ...draft,
                    severity: exceptionSeveritySchema.safeParse(e.target.value).data ?? '',
                  });
                }}
              >
                <option value="">All priorities</option>
                {exceptionSeveritySchema.options.map((k) => (
                  <option key={k} value={k}>
                    {k === 'critical' ? 'Urgent' : label(k)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Closure
              <select
                value={draft.disposition}
                onChange={(e) => {
                  setDraft({
                    ...draft,
                    disposition: exceptionDispositionSchema.safeParse(e.target.value).data ?? '',
                  });
                }}
                disabled={selection.view !== 'resolved'}
              >
                <option value="">All outcomes</option>
                {exceptionDispositionSchema.options.map((k) => (
                  <option key={k} value={k}>
                    {dispositionLabels[k]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sort by
              <select
                value={draft.sort}
                onChange={(e) => {
                  const sort = e.target.value;
                  if (sort === 'detected' || sort === 'priority' || sort === 'deadline')
                    setDraft({ ...draft, sort });
                }}
              >
                <option value="priority">Priority</option>
                <option value="detected">Detected</option>
                <option value="deadline">Deadline</option>
              </select>
            </label>
            <label>
              Order
              <select
                value={draft.direction}
                onChange={(e) => {
                  setDraft({ ...draft, direction: e.target.value === 'asc' ? 'asc' : 'desc' });
                }}
              >
                <option value="desc">Descending</option>
                <option value="asc">Ascending</option>
              </select>
            </label>
            {selection.view !== 'resolved' && (
              <label>
                <input
                  type="checkbox"
                  checked={draft.overdue}
                  onChange={(e) => {
                    setDraft({ ...draft, overdue: e.target.checked });
                  }}
                />{' '}
                Overdue
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={draft.repeating}
                onChange={(e) => {
                  setDraft({ ...draft, repeating: e.target.checked });
                }}
              />{' '}
              Recurring
            </label>
            <Button type="submit">Apply filters</Button>
          </form>
          <div className="actions">
            <Button
              variant="outline"
              aria-pressed={combine}
              disabled={expanded || selection.view === 'resolved'}
              onClick={() => {
                group(!combine);
                drill(undefined);
                setPage(1);
              }}
            >
              <Layers size={15} />
              {combine ? 'Ungroup cases' : 'Group related cases'}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                expand(!expanded);
                setPage(1);
              }}
            >
              {expanded ? 'Compact list' : 'Full register'}
            </Button>
            {canExport && (
              <Button variant="outline" disabled={!!command} onClick={() => void run('export')}>
                <Download size={15} />
                {command === 'export' ? 'Exporting…' : 'Export cases'}
              </Button>
            )}
          </div>
        </div>
      )}
      {(!!cluster || filtersApplied > 0 || (selection.view === 'all' && !filters.waiting)) && (
        <div className="actions ac-flags">
          {cluster && (
            <Button
              variant="outline"
              onClick={() => {
                drill(undefined);
                setPage(parentPage);
              }}
            >
              ← Back to groups
            </Button>
          )}
          <span>
            {[
              filters.severity === 'critical' ? 'Urgent' : filters.severity,
              filters.search,
              filters.rule ? label(filters.rule) : '',
              filters.overdue ? 'Overdue' : '',
              filters.closedToday ? 'Closed today' : '',
              filters.disposition ? dispositionLabels[filters.disposition] : '',
              filters.repeating ? 'Recurring' : '',
              selection.view === 'snoozed'
                ? 'Snoozed'
                : selection.view === 'unassigned'
                  ? 'Unassigned'
                  : selection.view === 'all' && !filters.waiting
                    ? 'All open cases'
                    : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <button
            className="text-link"
            type="button"
            onClick={() => {
              chooseView('all');
            }}
          >
            <X size={13} /> Clear
          </button>
        </div>
      )}
      {(!filters.category || filters.category === 'refunds') && selection.view === 'all' && (
        <RefundFollowUps base={base} overdue />
      )}
      <Panel
        title={
          cluster ? 'Related cases' : selection.view === 'resolved' ? 'Case history' : 'Work queue'
        }
        aside={
          register.data ? (
            <span className="muted">
              {(register.data.caseTotal ?? register.data.total).toLocaleString(edition.locale)}{' '}
              {(register.data.caseTotal ?? register.data.total) === 1 ? 'case' : 'cases'}
              {grouped && register.data.total !== register.data.caseTotal
                ? ' · ' +
                  String(register.data.total) +
                  (register.data.total === 1 ? ' row' : ' rows')
                : ''}
              {register.isFetching && <span role="status"> · Refreshing</span>}
            </span>
          ) : undefined
        }
      >
        {register.error ? (
          <div className="panel-body">
            <Failure error={register.error} retry={() => void register.refetch()} />
          </div>
        ) : !register.data ? (
          <p className="panel-body muted" role="status">
            Loading cases…
          </p>
        ) : register.data.items.length ? (
          <Grid
            rows={register.data.items}
            columns={expanded ? columns : compactColumns(timezone, show)}
            rowId={(row) => row.id}
            label="Exception register"
          />
        ) : (
          <p className="panel-body muted">
            {register.data.total
              ? 'There are no records on this page.'
              : filtersApplied || cluster
                ? 'No cases match these filters.'
                : selection.view === 'resolved'
                  ? 'No recorded closures.'
                  : selection.view === 'verification'
                    ? 'Nothing is waiting for verification.'
                    : selection.view === 'my'
                      ? 'No tasks assigned to you.'
                      : 'No cases in this queue.'}
          </p>
        )}
        {register.data && register.data.total > 0 && (
          <div className="panel-actions actions" aria-label="Exception register pages">
            <Button
              variant="outline"
              aria-label="Previous page"
              disabled={page <= 1 || register.isFetching}
              onClick={() => {
                setPage(page - 1);
              }}
            >
              <ChevronLeft size={14} aria-hidden="true" /> Previous
            </Button>
            <span className="muted" aria-live="polite">
              Page {page} of {maximumPage}
            </span>
            <Button
              variant="outline"
              aria-label="Next page"
              disabled={page >= maximumPage || register.isFetching}
              onClick={() => {
                setPage(page + 1);
              }}
            >
              Next <ChevronRight size={14} aria-hidden="true" />
            </Button>
            <label className="exception-page-size">
              Rows per page
              <select
                value={selection.pageSize}
                onChange={(event) => {
                  const size = Number(event.target.value);
                  if (size === 25 || size === 50 || size === 100)
                    apply({ ...selection, pageSize: size });
                }}
              >
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </label>
          </div>
        )}
      </Panel>
      {advanced && (
        <div className="stack">
          {summary.data && <DetectorCoverage summary={summary.data} timezone={timezone} />}
          {caps.permissions.includes('travel.ticketing.read') && (
            <Panel title="Recovery and source tools">
              <div className="panel-actions actions">
                <WorkspaceLink
                  className="text-link"
                  href={base + '/ticketing?status=draft&preparer=me'}
                >
                  Recover my ticket drafts
                </WorkspaceLink>
                <WorkspaceLink
                  className="text-link"
                  href={base + '/ticketing/receipt-vouchers?drafts=me'}
                >
                  Recover my Receive Voucher drafts
                </WorkspaceLink>
              </div>
            </Panel>
          )}
          {canCompare && <LocalComparison base={base} />}
        </div>
      )}
      {selected && (
        <ExceptionDetailDrawer
          key={selected}
          id={selected}
          base={base}
          onSource={() => {
            if (canScan) {
              returnChecks.clear();
              returnChecks.add(memoryKey);
            }
          }}
          recheck={canScan ? () => void run('scan') : undefined}
          checking={!!command}
          scanText={
            scan
              ? scanLabels[scan.state]
              : commandError
                ? 'Check unavailable. Close this panel to review details.'
                : ''
          }
          onClose={() => {
            setSelected(undefined);
          }}
        />
      )}
    </div>
  );
}

export function DetectorCoverage({
  summary,
  timezone,
}: {
  summary: ExceptionSummary;
  timezone: string;
}) {
  const attention = summary.detectors.filter((detector) => detector.state !== 'current');
  return (
    <details className="exception-comparison exception-coverage">
      <summary>
        Detector coverage
        {attention.length ? ' · ' + String(attention.length) + ' need attention' : ''}
      </summary>
      <div className="panel-body">
        {summary.detectors.length ? (
          <ul>
            {summary.detectors.map((detector) => (
              <li key={detector.key}>
                <strong>{detector.label}</strong> · {coverageLabels[detector.state]}
                {detector.observedAt &&
                  ' · Latest observation ' + exceptionDate(detector.observedAt, timezone)}
                {detector.lastSuccessAt &&
                  ' · Last completed ' + exceptionDate(detector.lastSuccessAt, timezone)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No supported detectors are visible in this scope.</p>
        )}
        {summary.reminders.length > 0 && (
          <ul aria-label="Internal reminders">
            {summary.reminders.map((reminder) => (
              <li key={reminder.type}>
                <strong>{reminder.count.toLocaleString(edition.locale)}</strong> ·{' '}
                {label(reminder.type)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

const comparisonLabels: Record<ComparedTicket['status'], string> = {
  matched: 'Matched',
  'cost-difference': 'Supplier cost differs from the posted ticket',
  'database-only': 'Posted ticket missing from the supplier file',
  'source-only': 'Supplier ticket missing from the posted register',
  duplicate: 'Repeated ticket requires review',
  'amount-review': 'Supplier amount requires review',
};

function LocalComparison({ base }: { base: string }) {
  const [opened, setOpened] = useState(false);
  const [rows, setRows] = useState<ComparedTicket[]>([]);
  return (
    <details
      className="exception-comparison"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>Compare a supplier file</summary>
      {opened && (
        <div className="stack">
          <Notice title="Browser-only comparison">
            These file findings stay in this session. They are outside the durable register and its
            counters.
          </Notice>
          <TicketCompare base={base} onExceptions={setRows} />
          {rows.length > 0 && (
            <Panel title="Local comparison findings">
              <div className="panel-body">
                <p>
                  <AlertCircle size={14} aria-hidden="true" /> Showing {Math.min(rows.length, 100)}{' '}
                  of {rows.length} local findings.
                </p>
                <table aria-label="Local comparison findings">
                  <thead>
                    <tr>
                      <th scope="col">Ticket</th>
                      <th scope="col">Finding</th>
                      <th scope="col">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 100).map((row) => (
                      <tr key={row.ticketNumber}>
                        <td className="mono">{row.ticketNumber}</td>
                        <td>{comparisonLabels[row.status]}</td>
                        <td>
                          {row.database[0] && (
                            <WorkspaceLink
                              className="text-link"
                              href={base + '/ticketing/' + row.database[0].documentId}
                            >
                              Open sale receipt
                            </WorkspaceLink>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </div>
      )}
    </details>
  );
}
