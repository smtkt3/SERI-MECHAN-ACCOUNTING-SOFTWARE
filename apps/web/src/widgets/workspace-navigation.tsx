import { useEffect, useId, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { allowsSection, servicePath, type SectionAccess, type ServiceMenu } from '@erp/contracts';
import {
  Banknote,
  BookOpen,
  CalendarDays,
  ChartColumn,
  ChevronDown,
  ContactRound,
  FileCheck2,
  History,
  Inbox,
  Landmark,
  Mail,
  FilePenLine,
  Clock3,
  Send,
  MailWarning,
  MailPlus,
  Mails,
  FileText,
  Contact,
  LayoutDashboard,
  Plus,
  ReceiptText,
  Settings2,
  ShieldCheck,
  SquarePen,
  Star,
  Ticket,
  Users,
  Wallet,
} from 'lucide-react';
import { useCompanyQuery } from '@/entities/company-session';
import { useApprovalInbox } from '@/features/finance-review/approval-notifications';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import WorkspaceLink from '@/shared/workspace-link';
import {
  favoritePaths,
  favoriteStorageKey,
  quickCreate,
  resolveShortcuts,
  workspaceNavigationItem,
  type NavigationGroup,
  type NavigationItem,
} from './workspace-destinations';
import './workspace-shortcuts.css';

export { workspaceNavigationItem };

const icons = {
  'Mail Centre': Mail,
  Ticketing: Ticket,
  Invoices: ReceiptText,
  Collections: Wallet,
  Expenses: Banknote,
  Banking: Landmark,
  Accounting: BookOpen,
  Payroll: Users,
  Contacts: ContactRound,
  Reports: ChartColumn,
  'Master Entry': SquarePen,
  'User Accessibility': ShieldCheck,
  Settings: Settings2,
};
const primaryIcons: Record<string, typeof Ticket> = {
  '': LayoutDashboard,

  '/settings': Settings2,
  '/calendar': CalendarDays,
  '/exceptions': Inbox,
  '/approvals': FileCheck2,
};
export function navigationIcon(path: string, group?: NavigationGroup['title']) {
  return group ? icons[group] : (primaryIcons[path] ?? BookOpen);
}
const mailIcons: Record<string, typeof Mail> = {
  '/mail': LayoutDashboard,
  '/mail/compose': MailPlus,
  '/mail/drafts': FilePenLine,
  '/mail/scheduled': Clock3,
  '/mail/sent': Send,
  '/mail/failed': MailWarning,
  '/mail/contacts': Contact,
  '/mail/bulk': Mails,
  '/mail/templates': FileText,
  '/mail/test-mailbox': Inbox,
};
const categories: Record<NavigationGroup['title'], string> = {
  'Mail Centre': '',
  Ticketing: 'Sales',
  Invoices: 'Sales',
  Collections: 'Finance',
  Expenses: 'Finance',
  Banking: 'Finance',
  Accounting: 'Finance',
  Payroll: 'People',
  Contacts: 'People',
  Reports: 'Insights',
  'Master Entry': 'Administration',
  'User Accessibility': 'Administration',
  Settings: 'Administration',
};
const tools = [
  { title: 'Create', Icon: Plus },
  { title: 'Favorites', Icon: Star },
  { title: 'Recent', Icon: History },
] as const;
interface NavigationProps {
  base: string;
  route: string;
  id?: string;
  permissions: readonly string[];
  access?: SectionAccess;
  userId?: string;
  navigation: { primary: NavigationItem[]; groups: NavigationGroup[] };
  recent: NavigationItem[];
  onExpandRail: () => void;
  onSectionNavigate: () => void;
}

export function WorkspaceNavigation(props: NavigationProps) {
  const { userId, base } = props;
  return (
    <nav aria-label="Accounting navigation" className="workspace-navigation">
      {userId ? (
        <CompanyNavigation {...props} userId={userId} key={favoriteStorageKey(userId, base)} />
      ) : (
        allowsSection(props.access, '/') && (
          <WorkspaceLink
            href={base}
            aria-label="Dashboard"
            title="Dashboard"
            className="workspace-nav-dashboard"
          >
            <LayoutDashboard size={17} aria-hidden="true" />
            <span>Dashboard</span>
          </WorkspaceLink>
        )
      )}
    </nav>
  );
}

function CompanyNavigation({
  base,
  route,
  id,
  permissions,
  access,
  userId,
  navigation,
  recent,
  onExpandRail,
  onSectionNavigate,
}: NavigationProps & { userId: string }) {
  const router = useRouter();
  const current = workspaceNavigationItem(route, id);
  const { primary, groups } = navigation;
  const approvals = useApprovalInbox(primary.some((item) => item.path === '/approvals'));
  const issues = useCompanyQuery<{ open: number }>(
    'operations/exceptions/summary',
    {},
    primary.some((i) => i.path === '/exceptions'),
    () => 60000,
    undefined,
    () => 15000,
  );
  const awaiting = approvals.data?.items.filter((row) => row.needsDecision).length;
  const pages = [...primary, ...groups.flatMap((group) => group.items)];
  const menu = useCompanyQuery<ServiceMenu>(
    servicePath,
    { view: 'menu' },
    pages.some((item) => item.path === '/services'),
    () => 60000,
    undefined,
    () => 15000,
  );
  const services = (menu.data ?? []).map((template) => ({
    title: template.name,
    path: '/services/' + template.id,
  }));
  const create = quickCreate(pages, permissions, access);
  if (
    allowsSection(access, '/services', 'create') &&
    permissions.includes('travel.ticketing.draft') &&
    permissions.includes('accounting.journal.create') &&
    pages.some((item) => item.path === '/services')
  ) {
    create.push(...services.map((item) => ({ title: item.title, path: item.path + '/new' })));
  }
  const panel = useId();
  const [open, setOpen] = useState<(typeof tools)[number]['title']>();
  const key = favoriteStorageKey(userId, base);
  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    function refresh(event?: StorageEvent) {
      if (event?.key && event.key !== key) return;
      try {
        setFavorites(favoritePaths(localStorage.getItem(key)));
      } catch {
        /* Private browsing can restrict local preferences. */
      }
    }
    refresh();
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
    };
  }, [key]);
  useEffect(() => {
    setOpen(undefined);
  }, [route, id]);
  function toggleFavorite(path: string) {
    const next = favorites.includes(path)
      ? favorites.filter((item) => item !== path)
      : [path, ...favorites];
    setFavorites(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep the session's choices available in memory. */
    }
  }
  const favoriteItems = resolveShortcuts(favorites, [...pages, ...services]);
  const shortcuts = open === 'Create' ? create : open === 'Favorites' ? favoriteItems : recent;
  const moneyPage = pages.find((item) => item.title === 'Receive Voucher');
  const payMode = useSearchParams().get('pay');
  const paymentPage = pages.find((i) => i.title === 'Payment Voucher');
  const mode = useSearchParams().get('receive');
  const historyPage = pages.find((i) => i.title === 'Receive Register');
  const paymentHistory = pages.find((i) => i.title === 'Payment Register');
  const moneyMode =
    (route === 'credits' && (mode === 'advance' || mode === 'history')) ||
    (route === 'cheque-receive' && (mode === 'cheque' || mode === 'history')) ||
    (route === 'ticketing' && id === 'refund' && mode === 'supplier');
  const selected =
    (payMode === 'history' || (route === 'payment-vouchers' && (!id || id === 'supplier'))) &&
    paymentHistory
      ? paymentHistory.path
      : (mode === 'history' ||
            (route === 'ticketing' && id === 'receipt-vouchers') ||
            (route === 'receive-vouchers' && !id)) &&
          historyPage
        ? historyPage.path
        : (route === 'payment-vouchers' ||
              (payMode && ['credits', 'expenses', 'cheque-payment'].includes(route))) &&
            paymentPage
          ? paymentPage.path
          : (moneyMode || current?.title === 'Receive Voucher') && moneyPage
            ? moneyPage.path
            : route === 'services' && id && services.some((item) => item.path === '/services/' + id)
              ? '/services/' + id
              : current?.path === '/ticketing/new-receipt' &&
                  !allowsSection(access, current.path, 'create')
                ? '/ticketing/receipt-vouchers'
                : current?.path;
  function pageLink(item: NavigationItem, shortcut?: string) {
    const PrimaryIcon = primaryIcons[item.path];
    const MailIcon = mailIcons[item.path];
    const active =
      !shortcut && (selected === item.path || (item.path === '/settings' && route === 'settings'))
        ? 'page'
        : undefined;
    const label = shortcut ? shortcut + ' · ' + item.title : item.title;
    const pinned = favorites.includes(item.path);
    const toggle = (pinned ? 'Remove from favorites' : 'Add to favorites') + ' · ' + item.title;
    return (
      <div key={item.path} className="nav-destination">
        <WorkspaceLink
          warmOnIntent
          href={base + item.path}
          aria-label={label}
          title={item.title}
          className={PrimaryIcon && !shortcut ? 'workspace-nav-dashboard' : undefined}
          aria-current={active}
          onNavigate={() => {
            setOpen(undefined);
            onSectionNavigate();
          }}
        >
          {PrimaryIcon && !shortcut ? <PrimaryIcon size={17} aria-hidden="true" /> : null}
          {MailIcon && !shortcut ? (
            <span className="mail-folder-label">
              <MailIcon size={14} aria-hidden="true" />
              <span>{item.title}</span>
            </span>
          ) : (
            <span>
              {item.title}
              {!shortcut && item.path === '/exceptions' && !issues.error && !!issues.data?.open && (
                <b className="ac-sidebar-count" aria-hidden="true">
                  {' '}
                  · {issues.data.open > 99 ? '99+' : issues.data.open}
                </b>
              )}
            </span>
          )}
        </WorkspaceLink>
        {shortcut !== 'Create' && (
          <button
            type="button"
            aria-label={toggle}
            title={toggle}
            aria-pressed={pinned}
            className="nav-pin"
            onClick={() => {
              toggleFavorite(item.path);
            }}
          >
            <Star size={14} fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      <div
        className="nav-shortcuts"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !open) return;
          event.stopPropagation();
          event.currentTarget.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
          setOpen(undefined);
        }}
      >
        <div className="nav-tools">
          {tools.map(({ title, Icon }) =>
            title === 'Create' && !create.length ? null : (
              <button
                key={title}
                type="button"
                aria-label={title}
                title={title}
                aria-expanded={open === title}
                aria-controls={panel}
                className={title === 'Create' ? 'nav-create' : undefined}
                onClick={() => {
                  onExpandRail();
                  setOpen(open === title ? undefined : title);
                }}
              >
                <Icon size={16} aria-hidden="true" />
                {title === 'Create' && <span>Create</span>}
              </button>
            ),
          )}
        </div>
        <div id={panel} hidden={!open} className="nav-quick-panel">
          {open && (
            <>
              <div className="nav-section-title">{open === 'Recent' ? 'Recent pages' : open}</div>
              {shortcuts.length ? (
                shortcuts.map((item) => pageLink(item, open))
              ) : (
                <p>
                  {open === 'Favorites'
                    ? 'Select the star beside a page to save it here.'
                    : 'Pages you visit appear here.'}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      {primary.map((item) =>
        item.path !== '/approvals' ? (
          pageLink(item)
        ) : (
          <details key={item.path} className="workspace-nav-group" open={route === 'approvals'}>
            <summary
              title="Approvals"
              aria-label="Approvals"
              onClick={() => {
                onExpandRail();
              }}
            >
              <FileCheck2 size={17} aria-hidden="true" />
              <span>Approvals{awaiting ? ' · ' + String(awaiting) : ''}</span>
              <ChevronDown size={14} className="workspace-nav-chevron" aria-hidden="true" />
            </summary>
            <ul>
              {[
                ['', 'Approval Overview'],
                ['pending', 'Pending Approvals'],
                ['mine', 'My Requests'],
                ['history', 'Approval History'],
                ...(approvals.data?.isOwner &&
                permissions.includes('accounting.configuration.read') &&
                allowsSection(access, '/settings#approval-rules')
                  ? [
                      ['settings', 'Approval Settings'],
                      ['notifications', 'Notification Settings'],
                    ]
                  : []),
              ].map(([part, title]) => (
                <li key={part}>
                  <div className="nav-destination">
                    <WorkspaceLink
                      href={base + '/approvals' + (part ? '/' + part : '')}
                      onNavigate={onSectionNavigate}
                      aria-current={
                        route === 'approvals' && (id ?? '') === part ? 'page' : undefined
                      }
                    >
                      {title}
                    </WorkspaceLink>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        ),
      )}
      {groups.map((group, index) => {
        const Icon = icons[group.title];
        const category = categories[group.title];
        const previous = groups[index - 1];
        const active = group.items.some(
          (item) => item.path === selected || (item.path === '/services' && route === 'services'),
        );
        if (group.title === 'Settings' && group.items.some((i) => i.path === '/settings')) {
          return (
            <div className="nav-division" key={group.title}>
              {pageLink({ path: '/settings', title: 'Settings' })}
            </div>
          );
        }
        const payroll =
          group.title === 'Payroll' &&
          route !== 'payroll' &&
          group.items.some((item) => item.path === '/payroll');
        return (
          <div key={group.title} className="nav-division">
            {category && (!previous || categories[previous.title] !== category) && (
              <div className="nav-section-title">{category}</div>
            )}
            <details className="workspace-nav-group" open={active}>
              <summary
                title={group.title}
                aria-label={group.title}
                onClick={(event) => {
                  onExpandRail();
                  if (!payroll) return;
                  event.preventDefault();
                  if (confirmWorkspaceNavigation()) router.push(base + '/payroll');
                }}
              >
                <Icon size={17} aria-hidden="true" />
                <span>{group.title}</span>
                <ChevronDown size={14} className="workspace-nav-chevron" aria-hidden="true" />
              </summary>
              <ul>
                {group.items
                  .flatMap((item) => (item.path === '/services' ? [item, ...services] : [item]))
                  .map((item) => (
                    <li key={item.path}>{pageLink(item)}</li>
                  ))}
                {group.items.some((item) => item.path === '/services') &&
                  create.some((item) => item.path === '/voucher-builder/new') && (
                    <li>
                      <WorkspaceLink href={base + '/voucher-builder/new'}>
                        ＋ Create voucher type
                      </WorkspaceLink>
                    </li>
                  )}
              </ul>
            </details>
          </div>
        );
      })}
    </>
  );
}
