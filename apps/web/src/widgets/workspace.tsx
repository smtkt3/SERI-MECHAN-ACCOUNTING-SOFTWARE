'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { ticketMasterKindSchema, type CompanyDto } from '@erp/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpenCheck,
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileCheck2,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Scale,
  Settings2,
  ShieldCheck,
  SquarePen,
  Table2,
  Ticket,
  TestTube2,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import { erp, session } from '@/shared/api';
import { Failure, Notice, PageHeading } from '@/shared/ui';
import { CompanySession } from '@/entities/company-session';
import { companyPath, type Profile, type Company, type Capabilities } from '@/entities/workspace';
import { useSessionState } from './workspace-session';
import { Dashboard } from '@/features/workspace/dashboard';
import { WorkflowList } from '@/features/journals/workflow-list';
import { JournalEditor } from '@/features/journals/journal-editor';
import { WorkflowDetail } from '@/features/journals/workflow-detail';
import { PostedDetail } from '@/features/reports/posted-detail';
import { Report } from '@/features/reports/report';
import { TicketingWorkspace } from '@/features/ticketing/ticketing-workspace';
import { TicketReports } from '@/features/ticketing/ticket-reports';
import { TicketParties } from '@/features/ticketing/ticket-parties';
import {
  masterTitles,
  TicketMasterAccounts,
  TicketMasterCatalog,
} from '@/features/ticketing/ticket-masters';

const nav = [
  { path: '', title: 'Dashboard', icon: LayoutDashboard },
  { path: '/ticketing', title: 'Ticketing', icon: Ticket, permission: 'travel.ticketing.read' },
  { path: '/journals', title: 'Journals', icon: FileText, permission: 'accounting.ledger.read' },
  {
    path: '/approvals',
    title: 'Approvals',
    icon: ClipboardList,
    permission: 'accounting.journal.approve',
  },
  {
    path: '/posted',
    title: 'Posted journals',
    icon: FileCheck2,
    permission: 'accounting.ledger.read',
  },
  { path: '/ledger', title: 'General Ledger', icon: Table2, permission: 'accounting.ledger.read' },
  {
    path: '/trial-balance',
    title: 'Trial balance',
    icon: Scale,
    permission: 'accounting.ledger.read',
  },
  {
    path: '/readiness',
    title: 'Accounting readiness',
    icon: Settings2,
    permission: 'accounting.configuration.read',
  },
];
const masterNav = [
  { id: 'account', title: 'Account', permission: 'accounting.account.read' },
  { id: 'agent', title: 'Agent Info', permission: 'travel.master.read' },
  ...(['carrier', 'route', 'sector', 'source'] as const).map((id) => ({
    id,
    title: masterTitles[id],
    permission: 'travel.master.read',
  })),
];
const remembered = (id: string) => 'erp-company-route-' + id;

export function Workspace({ segments }: { segments: string[] }) {
  const { generation, synthetic, query } = useSessionState();
  const [mobile, setMobile] = useState(false);
  const [signoutError, setSignoutError] = useState<unknown>();
  const profile = useQuery({
    queryKey: ['profile', generation],
    queryFn: ({ signal }) => erp<Profile>(generation, 'me', undefined, {}, { signal }),
  });
  const companies = useQuery({
    queryKey: ['companies', generation],
    queryFn: ({ signal }) =>
      erp<{ items: Company[] }>(generation, 'me/companies', undefined, {}, { signal }),
  });
  const [tenant, companyId, route = '', id] = segments;
  const company = companies.data?.items.find(
    (item) => item.id === companyId && item.tenantId === tenant,
  );
  const fallback = companies.data?.items[0];
  const hasRequestedCompany = tenant !== undefined || companyId !== undefined;
  useEffect(() => {
    if (!profile.data || !companies.data) return;
    const storageKey = remembered(profile.data.id);
    if (company) localStorage.setItem(storageKey, companyPath(company));
    if (!hasRequestedCompany && fallback) {
      const saved = localStorage.getItem(storageKey);
      const selected = companies.data.items.find((item) => companyPath(item) === saved) ?? fallback;
      window.location.replace(companyPath(selected));
    }
  }, [company, companies.data, fallback, hasRequestedCompany, profile.data]);
  const scope = company ? { tenantId: company.tenantId, companyId: company.id } : undefined;
  const caps = useQuery({
    queryKey: ['permissions', generation, profile.data?.id, scope],
    queryFn: ({ signal }) => erp<Capabilities>(generation, 'me/permissions', scope, {}, { signal }),
    enabled: !!scope,
  });
  const eligibleScope = caps.data?.activeScope.scopeLevel === 'company';
  const details = useQuery({
    queryKey: ['company-details', generation, profile.data?.id, scope],
    queryFn: ({ signal }) =>
      erp<CompanyDto>(generation, 'companies/' + (company?.id ?? ''), scope, {}, { signal }),
    enabled: !!scope && eligibleScope,
  });
  const suffix = route ? '/' + route : '';
  const base = company ? companyPath(company) : '/workspace';
  const page = nav.find((item) => item.path === (route === 'ticket-dashboard' ? '' : suffix));
  const masterPage =
    route === 'master-entry' ? masterNav.find((item) => item.id === id) : undefined;
  const blocked = company && caps.data && !eligibleScope;
  const permissions = eligibleScope ? (caps.data?.permissions ?? []) : [];
  const masterLinks = masterNav.filter((item) => permissions.includes(item.permission));
  const renderNavLink = (item: (typeof nav)[number]) =>
    (!item.permission || permissions.includes(item.permission)) && (
      <a key={item.path} href={base + item.path} aria-current={item === page ? 'page' : undefined}>
        <item.icon size={17} aria-hidden="true" />
        {item.title}
      </a>
    );
  async function logout() {
    try {
      await session(generation, { action: 'logout' });
      void query.cancelQueries();
      query.clear();
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('erp-session');
        channel.postMessage('changed');
        channel.close();
      }
      window.location.replace('/sign-in');
    } catch (issue) {
      setSignoutError(issue);
    }
  }
  let content: ReactNode;
  if (profile.isPending || companies.isPending || (company && caps.isPending))
    content = <Notice title="Loading company workspace" />;
  else if (profile.error || companies.error || caps.error)
    content = <Failure error={profile.error ?? companies.error ?? caps.error} />;
  else if (!company || !scope || blocked || !caps.data)
    content = (
      <>
        <PageHeading title="Workspace" subtitle="Your authorised legal companies" />
        <Notice title="Company access required" tone={hasRequestedCompany ? 'error' : 'info'}>
          Choose a company with company-wide access. Contact your administrator if you only have
          branch access.
        </Notice>
      </>
    );
  else
    content = (
      <CompanySession
        value={{
          generation,
          profile: profile.data,
          company,
          scope,
          caps: caps.data,
          timezone: details.data?.timezone ?? profile.data.timezone,
        }}
        key={profile.data.id + ':' + company.id}
      >
        <CompanyScreen
          base={base}
          route={route}
          id={id}
          permission={
            route === 'journals' && id === 'new'
              ? 'accounting.journal.create'
              : (masterPage?.permission ?? page?.permission)
          }
          permissions={permissions}
        />
      </CompanySession>
    );
  return (
    <div className="shell">
      <a className="skip-link" href="#page-content">
        Skip to content
      </a>
      <aside className={'sidebar' + (mobile ? ' open' : '')} id="workspace-navigation">
        <div className="brand">
          <span className="brand-icon">
            <BookOpenCheck size={19} aria-hidden="true" />
          </span>
          <div>
            <strong>Seri Mechan</strong>
            <small>Accounting workspace</small>
          </div>
        </div>
        <nav aria-label="Accounting navigation">
          <span className="nav-caption">Accounting</span>
          {nav.slice(0, 2).map(renderNavLink)}
          {masterLinks.length > 0 && (
            <details className="master-navigation" open>
              <summary>
                <SquarePen size={16} aria-hidden="true" /> Master Entry{' '}
                <ChevronDown size={14} aria-hidden="true" />
              </summary>
              <ul>
                {masterLinks.map((entry) => (
                  <li key={entry.id}>
                    <a
                      href={base + '/master-entry/' + entry.id}
                      aria-current={masterPage?.id === entry.id ? 'page' : undefined}
                    >
                      {entry.title}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {nav.slice(2).map(renderNavLink)}
        </nav>
        <div className="sidebar-footer">
          <ShieldCheck size={14} aria-hidden="true" /> Company-scoped workspace
        </div>
      </aside>
      <div className="main-side">
        <header className="topbar">
          <div className="company-control">
            <Button
              className="mobile-menu"
              variant="outline"
              aria-label="Toggle navigation"
              aria-expanded={mobile}
              aria-controls="workspace-navigation"
              onClick={() => {
                setMobile(!mobile);
              }}
            >
              <Menu size={16} />
            </Button>
            <Building2 size={17} aria-hidden="true" />
            {companies.data?.items.length ? (
              <select
                aria-label="Legal company"
                value={company ? base : ''}
                onChange={(event) => {
                  const url = event.currentTarget.value;
                  if (url) window.location.assign(url);
                }}
              >
                <option value="" disabled>
                  Select legal company
                </option>
                {companies.data.items.map((item) => (
                  <option key={item.id} value={companyPath(item)}>
                    {item.legalName} · {item.baseCurrency}
                  </option>
                ))}
              </select>
            ) : (
              <span>Legal company</span>
            )}
            {synthetic && (
              <span className="env-pill">
                <TestTube2 size={12} aria-hidden="true" /> Local synthetic data
              </span>
            )}
          </div>
          <div className="profile">
            {profile.data && (
              <>
                <span className="initial" aria-hidden="true">
                  {profile.data.displayName.slice(0, 1)}
                </span>
                <span>{profile.data.displayName}</span>
              </>
            )}
            <Button variant="outline" aria-label="Sign out" onClick={() => void logout()}>
              <LogOut size={15} aria-hidden="true" />
              <span>Sign out</span>
            </Button>
          </div>
        </header>
        <main className="content" id="page-content">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <a href={base}>Accounting</a>
            <ChevronRight size={12} aria-hidden="true" />
            <span>{masterPage?.title ?? page?.title ?? 'Accounting'}</span>
          </nav>
          {Boolean(signoutError) && <Failure error={signoutError} />}
          {content}
        </main>
      </div>
    </div>
  );
}

function CompanyScreen({
  base,
  route,
  id,
  permission,
  permissions,
}: {
  base: string;
  route: string;
  id?: string;
  permission?: string;
  permissions: string[];
}) {
  const query = useQueryClient();
  if (permission && !permissions.includes(permission))
    return (
      <Notice title="Access restricted" tone="error">
        Your role cannot open this company screen.
      </Notice>
    );
  switch (route) {
    case '':
      return permissions.includes('travel.reporting.read') ? (
        <TicketReports base={base} />
      ) : (
        <Dashboard base={base} readinessOnly={false} />
      );
    case 'readiness':
      return <Dashboard base={base} readinessOnly />;
    case 'journals':
      return id === 'new' ? (
        <JournalEditor base={base} />
      ) : id ? (
        <WorkflowDetail
          base={base}
          id={id}
          refreshPermissions={async () => {
            await query.invalidateQueries({ queryKey: ['permissions'] });
          }}
        />
      ) : (
        <WorkflowList base={base} />
      );
    case 'approvals':
      return <WorkflowList base={base} approvals />;
    case 'posted':
      return id ? <PostedDetail base={base} id={id} /> : <Report base={base} kind="journals" />;
    case 'ledger':
      return <Report base={base} kind="account" />;
    case 'trial-balance':
      return <Report base={base} kind="trial-balance" />;
    case 'ticketing':
      return <TicketingWorkspace base={base} id={id} />;
    case 'ticket-dashboard':
      return <TicketReports base={base} id={id} />;
    case 'ticket-parties':
      return <TicketParties base={base} />;
    case 'master-entry': {
      if (id === 'account') return <TicketMasterAccounts />;
      if (id === 'agent') return <TicketParties base={base} agentsOnly />;
      const entry = ticketMasterKindSchema.safeParse(id);
      if (entry.success) return <TicketMasterCatalog kind={entry.data} />;
      return <Notice title="Choose a master entry from the menu" />;
    }
    default:
      return (
        <Notice title="This accounting page is unavailable" tone="error">
          <a href={base}>Open workspace</a>
        </Notice>
      );
  }
}
