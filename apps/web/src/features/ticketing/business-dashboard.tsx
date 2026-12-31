'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useQueryClient } from '@tanstack/react-query';
import type { DashboardSalesInsights, TicketDashboard } from '@erp/contracts';
import {
  ChartColumn,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  Landmark,
  Plus,
  Plane,
  ReceiptText,
  RefreshCw,
  Scale,
  SlidersHorizontal,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import WorkspaceLink from '@/shared/workspace-link';
import { useCompany } from '@/entities/company-session';
import { companyPrefix } from '@/entities/company-queries';
import { paymentApprovalsPath } from '@/features/finance-review/approval-notifications';
import { ticketPath } from './ticketing-data';
import { PendingReceipts } from '@/entities/pending-receipts';
import { accountingDay } from '@/shared/format';
import { readLayout, sectionNames, sections, type Section, type Dates } from './dashboard-layout';
import { Overview, QuickActions, Attention, useDashboardAccess } from './dashboard-overview';
import {
  SalesPeriods,
  SalesAnalytics,
  SalesRankings,
  SalesChartPlaceholder,
} from './dashboard-sales-insights';
import { CustomiseDashboard } from './dashboard-customise';
import { DebtReconciliation } from './debt-reconciliation';
import { DashboardFinance } from './dashboard-finance';
import styles from './business-dashboard.module.css';

const FlightSummary = dynamic(() => import('./flown-statement').then((m) => m.FlightSummary));
const RecentSales = dynamic(() => import('./recent-sales').then((m) => m.RecentSales), {
  loading: () => <span role="status">Loading recent receipts…</span>,
});
const icons = {
  overview: LayoutGrid,
  actions: Zap,
  sales: ChartColumn,
  rankings: Trophy,
  flights: Plane,
  recent: ReceiptText,
  finance: Landmark,
  balances: Users,
  controls: Scale,
};

function AfterOverview({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const schedule = () => {
      setReady(true);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const task = window.requestIdleCallback(schedule, { timeout: 400 });
      return () => {
        window.cancelIdleCallback(task);
      };
    }
    const task = window.setTimeout(schedule, 0);
    return () => {
      window.clearTimeout(task);
    };
  }, []);
  return ready ? children : null;
}

interface Props {
  base: string;
  data: TicketDashboard | undefined;
  dates: Dates;
  filters: ReactNode;
  feedback: ReactNode;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  openTickets: () => void;
  reportActions: ReactNode;
  balances: ReactNode;
}
export function BusinessDashboard({
  base,
  data,
  dates,
  filters,
  feedback,
  loading,
  refreshing,
  onRefresh,
  openTickets,
  reportActions,
  balances,
}: Props) {
  const workspace = useCompany();
  const { profile, company, caps, scope } = workspace;
  const client = useQueryClient();
  const access = useDashboardAccess();
  const key = ['erp-dashboard-v1', company.tenantId, company.id, profile.id].join(':');
  const [saved, setSaved] = useState<{ key: string; layout: Section[] }>();
  const [temporary, sessionOnly] = useState(false);
  const [editing, edit] = useState(false);
  const [period, setPeriod] = useState<keyof DashboardSalesInsights>('weekly');
  const controlRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        setSaved({ key, layout: readLayout(localStorage.getItem(key)) });
      } catch {
        sessionOnly(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  const allowed = sections.filter(
    (id) =>
      (id !== 'flights' ||
        (!caps.sectionAccess &&
          caps.branchView?.companyWide !== false &&
          caps.permissions.includes('travel.master.read') &&
          caps.permissions.includes('travel.ticketing.read'))) &&
      (id !== 'recent' || access.receipts) &&
      (id !== 'actions' || Object.values(access).some(Boolean)),
  );
  const layout = saved?.key === key ? saved.layout : readLayout(null);
  const visible = layout.filter((s) => !s.hidden && allowed.includes(s.id));
  function save(next: Section[]) {
    setSaved({ key, layout: next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
      sessionOnly(false);
    } catch {
      sessionOnly(true);
    }
  }
  function review() {
    if (!visible.some((s) => s.id === 'controls' && !s.collapsed)) {
      save(
        layout.map((s) => (s.id === 'controls' ? { ...s, hidden: false, collapsed: false } : s)),
      );
    }
    requestAnimationFrame(() => {
      controlRef.current?.focus({ preventScroll: true });
      controlRef.current?.scrollIntoView({ block: 'start' });
    });
  }
  function refresh() {
    const prefix = companyPrefix(workspace);
    const paths = [
      ticketPath + '/reports/dashboard',
      ticketPath + '/sales-register',
      paymentApprovalsPath,
      'flown-statement',
    ];
    void client.invalidateQueries({
      queryKey: prefix,
      predicate: ({ queryKey }) => paths.some((path) => queryKey[prefix.length] === path),
    });
  }
  const branchId = scope.viewBranch ?? caps.branchView?.id;
  const branch = caps.branchView?.choices.find((b) => b.id === branchId);
  const insight = data?.salesInsights?.[period];
  const currency = data?.currency ?? company.baseCurrency;
  const range = insight ? accountingDay(insight.from) + ' – ' + accountingDay(insight.to) : '';
  const analyticsOpen = visible.some((s) => s.id === 'sales' && !s.collapsed);
  function panel({ id, collapsed }: Section) {
    const Icon = icons[id];
    const title = sectionNames[id];
    const toggle = (
      <button
        type="button"
        aria-label={(collapsed ? 'Expand ' : 'Collapse ') + title}
        className={styles.icon}
        aria-expanded={!collapsed}
        onClick={() => {
          save(layout.map((s) => (s.id === id ? { ...s, collapsed: !collapsed } : s)));
        }}
      >
        {collapsed ? (
          <ChevronDown size={16} aria-hidden="true" />
        ) : (
          <ChevronUp size={16} aria-hidden="true" />
        )}
      </button>
    );
    if (!data && id !== 'actions') return null;
    if (data && id === 'controls' && !collapsed)
      return (
        <div key={id} ref={controlRef} tabIndex={-1} className={styles.control} data-area={id}>
          <DebtReconciliation
            key={data.companyId + data.version + data.from + data.asOf + data.to}
            data={data}
            base={base}
            onFailure={onRefresh}
            toggle={toggle}
          />
        </div>
      );
    const caption =
      id === 'sales' && insight
        ? range + ' · Sales before refunds'
        : id === 'rankings'
          ? range
          : id === 'balances' || id === 'finance' || id === 'flights'
            ? 'As of ' + accountingDay(dates.asOf) + ' · ' + currency
            : '';
    const showPeriods =
      insight && !collapsed && (id === 'sales' || (id === 'rankings' && !analyticsOpen));
    return (
      <section
        key={id}
        className={styles.block}
        data-area={id}
        data-folded={collapsed}
        aria-label={title}
      >
        <div className={styles.blockTitle}>
          <h2>
            <Icon size={17} aria-hidden="true" />
            {title}
          </h2>
          {caption && <span>{caption}</span>}
          {showPeriods && <SalesPeriods period={period} setPeriod={setPeriod} />}
          {toggle}
        </div>
        {!collapsed && (
          <>
            {id === 'actions' && <QuickActions base={base} />}
            {data && id === 'overview' && (
              <Overview base={base} data={data} openTickets={openTickets} />
            )}
            {id === 'sales' &&
              (insight ? (
                <SalesAnalytics currency={currency} data={insight} period={period} />
              ) : (
                <SalesChartPlaceholder />
              ))}
            {id === 'rankings' &&
              (insight ? (
                <SalesRankings currency={currency} data={insight} />
              ) : (
                <span>Rankings unavailable</span>
              ))}
            {id === 'flights' && (
              <AfterOverview>
                <FlightSummary base={base} asOf={dates.asOf} />
              </AfterOverview>
            )}
            {id === 'recent' && (
              <AfterOverview>
                <RecentSales base={base} />
              </AfterOverview>
            )}
            {id === 'finance' && data && <DashboardFinance data={data} base={base} />}
            {id === 'balances' && (
              <>
                <small>Positive ticket balances for identified customers and suppliers</small>
                {balances}
              </>
            )}
          </>
        )}
      </section>
    );
  }
  return (
    <div className={styles.dashboard}>
      <div className={styles.top}>
        <div>
          <h1>Dashboard</h1>
          <p>
            {company.legalName} · {branch?.name ?? (branchId ? 'Selected branch' : 'All branches')}{' '}
            · {currency}
          </p>
        </div>
        <div className={styles.tools}>
          <button
            type="button"
            className={styles.icon}
            title="Refresh dashboard"
            aria-label="Refresh dashboard"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              edit(true);
            }}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            Customise
          </Button>
          {access.create && (
            <Button asChild>
              <WorkspaceLink href={base + '/ticketing/new-sale'}>
                <Plus size={16} aria-hidden="true" />
                New Receipt
              </WorkspaceLink>
            </Button>
          )}
        </div>
      </div>
      <div className={styles.reportTools}>
        {filters}
        <div className={styles.actions}>{reportActions}</div>
      </div>
      {editing && (
        <CustomiseDashboard
          layout={layout}
          allowed={allowed}
          onSave={save}
          onClose={() => {
            edit(false);
          }}
        />
      )}
      {temporary && (
        <span role="status">
          Browser storage unavailable. Layout changes will last until you leave this page.
        </span>
      )}
      {feedback}
      {loading && (
        <div className={styles.skeleton} role="status" aria-label="Loading dashboard">
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
      )}
      {data && (
        <>
          <Attention data={data} base={base} review={review} />
          {access.receipts && (
            <AfterOverview>
              <PendingReceipts base={base} />
            </AfterOverview>
          )}
        </>
      )}
      {visible.map(panel)}
      {!visible.length && (
        <Button
          variant="outline"
          onClick={() => {
            save(readLayout(null));
          }}
        >
          Restore default dashboard
        </Button>
      )}
    </div>
  );
}
