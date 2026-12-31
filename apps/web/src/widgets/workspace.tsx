'use client';
import { WorkspaceSound } from './workspace-sound';
import { formatEntry } from '@/shared/business-input';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { CompanyDto } from '@erp/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  Building2,
  ChevronRight,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  ShieldCheck,
  TestTube2,
  X,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import { FloatingChat } from '@/features/chat/floating-chat';
import { SubscriberNotices } from '@/features/workspace/subscriber-notices';
import { erp } from '@/shared/api';
import { endWorkspaceSession } from '@/shared/end-workspace-session';
import { Failure, Notice, PageHeading } from '@/shared/ui';
import { CompanySession } from '@/entities/company-session';
import { entitlementKey, permissionKey } from '@/entities/company-queries';
import { companyPath, type Profile, type Company, type Capabilities } from '@/entities/workspace';
import { useSessionState } from './workspace-session';
import { allowsPage, allowsSection, accessPath, expiredAccess } from '@erp/contracts';
import { SectionContext } from '@/shared/section-context';
import { navigationIcon, WorkspaceNavigation } from './workspace-navigation';
import { PageIcon } from '@/shared/page-icon';
import { navigationDestinations, workspaceNavigationItem } from './workspace-destinations';
import { CompanyIdentity, Identity } from '@/shared/company-identity';
import { ReportIdentity } from '@/shared/print-header';
import { RecentPages, useRecentPages } from './recent-pages';
import { isBangladesh } from '@/shared/edition';
import { settingsSectionKey } from '@/shared/settings-routes';
import { WorkspaceAppearance } from './workspace-appearance';
import { WorkspaceLoading } from '@/shared/workspace-loading';
import { SaveNotice } from './save-notice';
import dynamic from 'next/dynamic';
import { useParams, usePathname, useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { confirmWorkspaceNavigation, hasUnsavedChanges } from '@/shared/dirty-navigation';
import { searchPermissions } from '@/features/workspace/permissions';
import { PayrollBell } from '@/features/payroll/payroll-tasks';
import { ExceptionNotifications } from '@/features/workspace/exception-notifications';
import { ReceiptLossBell } from '@/features/ticketing/receipt-loss-bell';
import { ApprovalNotifications } from '@/features/finance-review/approval-notifications';
import { exceptionPermission } from '@/features/workspace/exception-shared';
const RecordSearch = dynamic(() =>
  import('@/features/workspace/record-search').then((module) => module.RecordSearch),
);
function subscribeBranchView(listener: () => void) {
  window.addEventListener('erp-branch-view', listener);
  return () => {
    window.removeEventListener('erp-branch-view', listener);
  };
}
const remembered = (id: string) => 'erp-company-route-' + id;

export function Workspace({
  children,
  editionSwitch,
}: {
  children: ReactNode;
  editionSwitch?: ReactNode;
}) {
  const params = useParams<{ segments?: string[] }>();
  const segments = params.segments ?? [];
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setCollapsed(localStorage.getItem('erp-nav-compact') === '1');
  }, []);
  useEffect(() => {
    setMobile(false);
    setSearchOpen(false);
  }, [pathname]);
  function toggleRail() {
    setCollapsed(!collapsed);
    localStorage.setItem('erp-nav-compact', collapsed ? '0' : '1');
  }

  const { generation, synthetic, query, startup, expires } = useSessionState();
  const [initial, setInitial] = useState(startup);
  const [preferredPath, setPreferredPath] = useState<string>();
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    if (!mobile) return;
    const sidebar = sidebarRef.current;
    const close = () => {
      setMobile(false);
      requestAnimationFrame(() => toggleRef.current?.focus());
    };
    const button = sidebar?.querySelector<HTMLButtonElement>('.drawer-close');
    button?.focus();
    const wide = window.matchMedia('(min-width: 761px)');
    wide.addEventListener('change', close);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      wide.removeEventListener('change', close);
      document.body.style.overflow = previous;
    };
  }, [mobile]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatDock, setChatDock] = useState<HTMLDivElement | null>(null);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const [signingOut, setSigningOut] = useState(false);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pageshow', restore);
    };
  }, []);
  const [signoutError, setSignoutError] = useState<unknown>();
  const profile = useQuery({
    queryKey: ['profile', generation],
    initialData: initial?.profile,
    refetchOnMount: false,
    queryFn: ({ signal }) => erp<Profile>(generation, 'me', undefined, {}, { signal }),
  });
  const companies = useQuery({
    queryKey: ['companies', generation],
    initialData: initial?.companies,
    refetchOnMount: false,
    queryFn: ({ signal }) =>
      erp<{ items: Company[] }>(generation, 'me/companies', undefined, {}, { signal }),
  });
  const [tenant, companyId, route = '', id] = segments;
  const fallback = companies.data?.items[0];
  const hasRequestedCompany = tenant !== undefined || companyId !== undefined;
  const company = hasRequestedCompany
    ? companies.data?.items.find((item) => item.id === companyId && item.tenantId === tenant)
    : companies.data?.items.length === 1
      ? fallback
      : companies.data?.items.find((item) => companyPath(item) === preferredPath);
  useEffect(() => {
    if (!profile.data || !companies.data) return;
    const storageKey = remembered(profile.data.id);
    if (hasRequestedCompany) {
      if (company) localStorage.setItem(storageKey, companyPath(company));
      return;
    }
    if (fallback) {
      const saved = localStorage.getItem(storageKey);
      const selected = companies.data.items.find((item) => companyPath(item) === saved) ?? fallback;
      const path = companyPath(selected);
      setPreferredPath(path);
      router.replace(path);
    }
  }, [company, companies.data, fallback, hasRequestedCompany, profile.data, router]);
  const branchStorage = 'erp-branch-' + generation + '-' + (companyId ?? '');
  // The server cannot read the tab's current branch. Wait for the client
  // snapshot before mounting report queries or displaying cached balances.
  const viewBranch = useSyncExternalStore(
    subscribeBranchView,
    () => sessionStorage.getItem(branchStorage) ?? '',
    () => undefined,
  );
  const selectBranch = (id: string) => {
    if (id) sessionStorage.setItem(branchStorage, id);
    else sessionStorage.removeItem(branchStorage);
    window.dispatchEvent(new Event('erp-branch-view'));
  };
  const scope = useMemo(
    () =>
      company && viewBranch !== undefined
        ? {
            tenantId: company.tenantId,
            companyId: company.id,
            ...(viewBranch ? { viewBranch } : {}),
          }
        : undefined,
    [company, viewBranch],
  );
  const caps = useQuery({
    queryKey: permissionKey(generation, profile.data?.id, scope),
    initialData:
      scope &&
      initial?.profile.id === profile.data?.id &&
      !viewBranch &&
      initial?.capabilities?.activeScope.companyId === scope.companyId &&
      initial.capabilities.activeScope.tenantId === scope.tenantId
        ? initial.capabilities
        : undefined,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: () => 12500 + Math.floor(Math.random() * 2500),
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) => erp<Capabilities>(generation, 'me/permissions', scope, {}, { signal }),
    enabled: !!scope && !!profile.data,
  });
  useEffect(() => {
    if (hasRequestedCompany && !caps.isPending) setInitial(undefined);
  }, [hasRequestedCompany, caps.isPending]);
  const eligibleScope =
    !profile.error &&
    !companies.error &&
    !caps.error &&
    !!company &&
    caps.data?.activeScope.scopeLevel === 'company' &&
    caps.data.activeScope.companyId === company.id &&
    caps.data.activeScope.tenantId === company.tenantId;
  const details = useQuery({
    queryKey: ['company-details', generation, profile.data?.id, scope],
    queryFn: ({ signal }) =>
      erp<CompanyDto>(generation, 'companies/' + (company?.id ?? ''), scope, {}, { signal }),
    // An authenticated company locale already supplies the only detail
    // used by the shell. Retain the lookup for older capability responses.
    enabled: !!scope && eligibleScope && !caps.data?.companyLocale?.timezone,
  });
  const base = company ? companyPath(company) : '/workspace';
  // Toolbar counters shouldn't occupy the first read batch ahead of the
  // requested report. Keep the exception link usable during this short wait.
  const notificationKey =
    eligibleScope && hasRequestedCompany ? base + '/' + (viewBranch ?? '') : '';
  const [readyForCounts, setReadyForCounts] = useState('');
  useEffect(() => {
    if (!notificationKey) return;
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    const ready = () => {
      if (query.isFetching() && performance.now() - start < 4500) {
        timer = setTimeout(ready, 350);
      } else setReadyForCounts(notificationKey);
    };
    timer = setTimeout(ready, 800 + Math.floor(Math.random() * 500));
    return () => {
      clearTimeout(timer);
    };
  }, [notificationKey, query]);
  const showCounts = !!notificationKey && readyForCounts === notificationKey;
  const access = caps.data?.sectionAccess;
  const [section, action] = accessPath(settingsSectionKey('/' + route + '/' + (id ?? '')), access);
  const currentPage = workspaceNavigationItem(route, id);
  const page =
    allowsPage(access, section, action) &&
    !currentPage?.permissions?.some((code) => !caps.data?.permissions.includes(code))
      ? currentPage
      : undefined;
  const blocked = company && caps.data && !eligibleScope;
  const permissions = eligibleScope ? (caps.data?.permissions ?? []) : [];
  const navigation = navigationDestinations({
    permissions,
    roles: caps.data?.roles ?? [],
    access,
    bangladesh: isBangladesh,
    records: generation.startsWith('records.'),
  });
  const groupTitle = navigation.groups.find((group) =>
    group.items.some(
      (item) => item.path === page?.path || (item.path === '/services' && route === 'services'),
    ),
  )?.title;
  const HeadingIcon = navigationIcon(page?.path ?? '', groupTitle);
  const recent = useRecentPages(
    eligibleScope && caps.data && profile.data
      ? generation + base + profile.data.id + entitlementKey(caps.data)
      : undefined,
    page,
    [...navigation.primary, ...navigation.groups.flatMap((group) => group.items)],
  );
  const canSearch =
    searchPermissions.some((code) => permissions.includes(code)) &&
    [
      '/ticketing',
      '/ticketing/new-receipt',
      '/posted',
      '/hotel-invoices',
      '/incentive-invoices',
      '/quotations',
      '/tax-invoices',
    ].some((key) => allowsSection(access, key));
  useEffect(() => {
    if (!canSearch) return;
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!document.querySelector('dialog[open]')) setSearchOpen(true);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('keydown', shortcut);
    };
  }, [canSearch]);
  async function logout(discard = false) {
    if (signingOut) return;
    if (!discard && hasUnsavedChanges()) {
      discardDialog.current?.showModal();
      return;
    }
    discardDialog.current?.close();
    setSignoutError(undefined);
    setSigningOut(true);
    try {
      await endWorkspaceSession(generation, 'logout', query);
    } catch (issue) {
      setSigningOut(false);
      setSignoutError(issue);
    }
  }
  let content: ReactNode;
  if (profile.error || companies.error || caps.error)
    content = (
      <Failure
        error={profile.error ?? companies.error ?? caps.error}
        retry={() => {
          if (profile.error) void profile.refetch();
          if (companies.error) void companies.refetch();
          if (caps.error && scope && profile.data) {
            if (viewBranch) {
              selectBranch('');
            } else void caps.refetch();
          }
        }}
      />
    );
  else if (profile.isPending || companies.isPending || (company && caps.isPending))
    content = <WorkspaceLoading label="Loading company workspace" />;
  else if (!company || !scope || blocked || !caps.data)
    content = (
      <>
        <PageHeading title="Workspace" subtitle="Your authorised legal companies" />
        <Notice title="Company access required" tone={hasRequestedCompany ? 'error' : 'info'}>
          Choose a company where you have an active role. Ask your administrator to check your role
          and branch assignment if your company is missing.
        </Notice>
      </>
    );
  else
    content = (
      <>
        {children}
        {canSearch && searchOpen && (
          <RecordSearch
            base={base}
            open={searchOpen}
            close={() => {
              setSearchOpen(false);
            }}
          />
        )}
      </>
    );
  const identity =
    eligibleScope &&
    !!profile.data &&
    !!caps.data &&
    !!scope &&
    permissions.includes('platform.company.read') &&
    (!isBangladesh || generation.startsWith('records.'));
  const shell = (
    <div
      className={'shell' + (collapsed ? ' rail-compact' : '')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && mobile) {
          setMobile(false);
          requestAnimationFrame(() => toggleRef.current?.focus());
        }
      }}
    >
      <a className="skip-link" href="#page-content">
        Skip to content
      </a>
      <aside
        className={'sidebar' + (mobile ? ' open' : '')}
        id="workspace-navigation"
        ref={sidebarRef}
        aria-label="Workspace navigation"
        onKeyDown={(event) => {
          if (!mobile || event.key !== 'Tab') return;
          const controls = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('a[href],button,summary'),
          ).filter((element) => element.getClientRects().length > 0);
          const first = controls[0],
            last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="brand">
          {identity ? <CompanyIdentity /> : <Identity />}
          <button
            type="button"
            className="drawer-close"
            aria-label="Close menu"
            onClick={() => {
              setMobile(false);
              requestAnimationFrame(() => toggleRef.current?.focus());
            }}
          >
            <X size={18} />
          </button>
        </div>
        <WorkspaceNavigation
          onExpandRail={() => {
            if (collapsed && window.matchMedia('(min-width: 761px)').matches) {
              toggleRail();
            }
          }}
          base={base}
          route={route}
          id={id}
          permissions={permissions}
          access={access}
          navigation={navigation}
          userId={eligibleScope ? profile.data?.id : undefined}
          recent={recent}
          onSectionNavigate={() => {
            setMobile(false);
          }}
        />
        <div className="sidebar-footer" title="Company-scoped workspace">
          <ShieldCheck size={14} aria-hidden="true" />{' '}
          <span>{caps.data?.branchView?.id ? 'Branch workspace' : 'Company-scoped workspace'}</span>
        </div>
      </aside>
      {mobile && (
        <button
          className="nav-backdrop"
          aria-label="Close navigation"
          onClick={() => {
            setMobile(false);
            requestAnimationFrame(() => toggleRef.current?.focus());
          }}
        />
      )}
      <div className="main-side" inert={mobile}>
        <header className="topbar">
          <div className="company-control">
            <Button
              ref={toggleRef}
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
            <Button
              variant="ghost"
              className="rail-toggle"
              onClick={toggleRail}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-controls="workspace-navigation"
            >
              {collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
            </Button>
            <Building2 size={17} aria-hidden="true" />
            {companies.data?.items.length ? (
              <select
                aria-label="Legal company"
                title={
                  company
                    ? company.legalName + ' · ' + company.baseCurrency
                    : 'Select legal company'
                }
                value={company ? base : ''}
                onChange={(event) => {
                  const url = event.currentTarget.value;
                  if (url && confirmWorkspaceNavigation()) {
                    window.dispatchEvent(new Event('erp-workspace-leaving'));
                    window.location.assign(url);
                  }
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
            {eligibleScope && caps.data?.branchView && caps.data.branchView.choices.length > 0 && (
              <select
                aria-label="Branch view"
                className="branch-choice"
                title={
                  caps.data.branchView.choices.find((b) => b.id === caps.data.branchView?.id)
                    ?.name ?? 'Consolidated reports and records'
                }
                value={caps.data.branchView.id ?? ''}
                disabled={
                  !caps.data.branchView.companyWide && caps.data.branchView.choices.length === 1
                }
                onChange={(event) => {
                  if (!confirmWorkspaceNavigation()) return;
                  const id = event.currentTarget.value;
                  window.dispatchEvent(new Event('erp-workspace-leaving'));
                  setSearchOpen(false);
                  selectBranch(id);
                }}
              >
                {caps.data.branchView.companyWide && <option value="">All branches</option>}
                {caps.data.branchView.choices.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </select>
            )}
            {synthetic && (
              <span className="env-pill">
                <TestTube2 size={12} aria-hidden="true" />{' '}
                {isBangladesh
                  ? generation.startsWith('records.')
                    ? 'BD test company'
                    : 'BD UI test · posting off'
                  : 'Local synthetic data'}
              </span>
            )}
            {editionSwitch}
          </div>
          <div className="profile">
            <div className="seri-chat sc-dock" ref={setChatDock} />
            {showCounts && <PayrollBell base={base} />}
            {showCounts && <ReceiptLossBell base={base} />}
            {eligibleScope &&
              allowsSection(access, '/exceptions') &&
              permissions.includes(exceptionPermission) && (
                <ExceptionNotifications base={base} enabled={showCounts} />
              )}
            {showCounts &&
              allowsSection(access, '/approvals') &&
              permissions.includes('accounting.ledger.read') &&
              permissions.includes('accounting.journal.approve') && (
                <ApprovalNotifications base={base} />
              )}
            {canSearch && (
              <Button
                type="button"
                variant="outline"
                className="workspace-search-button"
                aria-label="Search records"
                aria-keyshortcuts="Control+k Meta+k"
                onClick={() => {
                  setSearchOpen(true);
                }}
              >
                <Search size={16} aria-hidden="true" />
                <span>Search records</span>
                <kbd aria-hidden="true">Ctrl K</kbd>
              </Button>
            )}
            {eligibleScope && profile.data && (
              <WorkspaceSound
                generation={generation}
                tenantId={company.tenantId}
                companyId={company.id}
                actorId={profile.data.id}
                expires={expires}
              />
            )}
            <WorkspaceAppearance />
            {profile.data && (
              <>
                <span className="initial" aria-hidden="true">
                  {profile.data.displayName.slice(0, 1)}
                </span>
                {navigation.groups.some((g) =>
                  g.items.some((i) => i.path === '/settings/sign-in'),
                ) ? (
                  <WorkspaceLink href={base + '/settings/sign-in'} title="Account & Security">
                    {profile.data.displayName}
                  </WorkspaceLink>
                ) : (
                  <span>{profile.data.displayName}</span>
                )}
              </>
            )}
            {eligibleScope && (
              <SubscriberNotices
                key={generation + company.id}
                generation={generation}
                tenantId={company.tenantId}
                companyId={company.id}
              />
            )}
            <Button
              variant="outline"
              aria-label="Sign out"
              disabled={signingOut}
              onClick={() => void logout()}
            >
              <LogOut size={15} aria-hidden="true" />
              <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </Button>
          </div>
        </header>
        <dialog
          ref={discardDialog}
          className="native-dialog"
          aria-labelledby="discard-title"
          aria-describedby="discard-body"
        >
          <div className="panel-body stack">
            <h2 id="discard-title">You have unsaved changes</h2>
            <p id="discard-body">Signing out will discard your unsaved changes on this page.</p>
            <div className="actions">
              <Button variant="outline" onClick={() => discardDialog.current?.close()}>
                Stay on page
              </Button>
              <Button onClick={() => void logout(true)}>Discard and sign out</Button>
            </div>
          </div>
        </dialog>
        <main
          className="content"
          data-screen={route || 'dashboard'}
          data-section={groupTitle}
          onInputCapture={formatEntry}
          onBlurCapture={formatEntry}
          id="page-content"
        >
          {identity && <ReportIdentity fallback />}
          <div className="workspace-trail">
            <nav className="breadcrumbs" aria-label="Breadcrumb">
              <WorkspaceLink href={base}>Accounting</WorkspaceLink>
              <ChevronRight size={12} aria-hidden="true" />
              {groupTitle &&
                groupTitle !== 'Accounting' &&
                groupTitle !== 'Settings' &&
                groupTitle !== page?.title && (
                  <>
                    <span className="breadcrumb-group">{groupTitle}</span>
                    <ChevronRight size={12} aria-hidden="true" />
                  </>
                )}
              {route === 'settings' && id && allowsSection(access, '/settings') && (
                <>
                  <WorkspaceLink href={base + '/settings'}>Settings</WorkspaceLink>
                  <ChevronRight size={12} aria-hidden="true" />
                </>
              )}
              <span>{page?.title ?? 'Workspace'}</span>
            </nav>
            {eligibleScope && caps.data && profile.data && (
              <RecentPages base={base} previous={recent} page={page} />
            )}
          </div>
          {Boolean(signoutError) && <Failure error={signoutError} />}
          <PageIcon.Provider value={HeadingIcon}>{content}</PageIcon.Provider>
        </main>
        {eligibleScope && <SaveNotice generation={generation} companyId={company.id} />}
      </div>
    </div>
  );
  if (!eligibleScope || !profile.data || !caps.data || !scope) return shell;
  return (
    <CompanySession
      value={{
        generation,
        profile: profile.data,
        company,
        scope,
        caps: caps.data,
        timezone:
          caps.data.companyLocale?.timezone ?? details.data?.timezone ?? profile.data.timezone,
      }}
      key={
        profile.data.id +
        ':' +
        company.id +
        ':' +
        entitlementKey(caps.data, false) +
        String(access && expiredAccess(access))
      }
    >
      <SectionContext.Provider value={access}>
        {shell}
        {(!isBangladesh || generation.startsWith('records.')) &&
          permissions.includes('platform.company.read') &&
          !caps.data.roles.includes('external_auditor') &&
          allowsSection(access, '/chat') && (
            <FloatingChat
              dock={chatDock}
              key={generation + base + entitlementKey(caps.data) + ':' + (scope.viewBranch ?? '')}
              current={pathname.slice(base.length) || '/'}
              guides={[
                ...navigation.primary.map((i) => ({ ...i, group: 'Workspace' })),
                ...navigation.groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title }))),
              ]}
            />
          )}
      </SectionContext.Provider>
    </CompanySession>
  );
}
