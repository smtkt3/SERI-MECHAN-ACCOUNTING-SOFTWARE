'use client';
import { CardNotice } from '@/features/ticketing/card-notice';
import { permissionKey } from '@/entities/company-queries';
import dynamic from 'next/dynamic';
import { redirect } from 'next/navigation';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ticketMasterKindSchema } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { companyPath } from '@/entities/workspace';
import { Notice } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { inboxPermissions, payrollAccess } from '@/features/workspace/permissions';
import { accessPath, allowsPage, allowsSection, accessSections } from '@erp/contracts';
import { useUrlFragment } from '@/shared/use-url-fragment';
import { isBangladesh } from '@/shared/edition';
import { legacySettingsPage, settingsHref, settingsSectionKey } from '@/shared/settings-routes';
import { navigationDestinations } from './workspace-destinations';
import { PayWorkspace } from './pay-workspace';
import { MoneyWorkspace } from './money-workspace';
import { SectionBoundary } from '@/entities/company-session';
import { WorkspaceLoading } from '@/shared/workspace-loading';
import { workspaceNavigationItem } from './workspace-navigation';
import { useSessionState } from './workspace-session';

function LoadingScreen() {
  return <WorkspaceLoading />;
}

const ServicePage = dynamic(
  () => import('@/features/services/service-page').then((m) => m.ServicePage),
  { loading: LoadingScreen },
);

const PendingReceipts = dynamic(() =>
  import('@/entities/pending-receipts').then((module) => module.PendingReceipts),
);
const Dashboard = dynamic(
  () => import('@/features/workspace/dashboard').then((module) => module.Dashboard),
  { loading: LoadingScreen },
);
const ExceptionInbox = dynamic(
  () => import('@/features/workspace/exception-inbox').then((module) => module.ExceptionInbox),
  {
    // In dev the server preload manifest references chunks that Turbopack merges
    // into the client bundles. Use the client loader there, retaining production SSR.
    ssr: !isBangladesh && process.env.NODE_ENV !== 'development',
    loading: () => (
      <div className="route-progress" role="status">
        Opening Action Centre…
      </div>
    ),
  },
);
const WorkflowList = dynamic(
  () => import('@/features/journals/workflow-list').then((module) => module.WorkflowList),
  { loading: LoadingScreen },
);
const PaymentApprovals = dynamic(
  () =>
    import('@/features/finance-review/payment-approvals').then((module) => module.PaymentApprovals),
  { ssr: false, loading: LoadingScreen },
);
const JournalEditor = dynamic(
  () => import('@/features/journals/journal-editor').then((module) => module.JournalEditor),
  { loading: LoadingScreen },
);
const ContraVoucherEditor = dynamic(
  () =>
    import('@/features/journals/contra-voucher-editor').then(
      (module) => module.ContraVoucherEditor,
    ),
  { loading: LoadingScreen },
);
const CashVoucherEditor = dynamic(
  () =>
    import('@/features/journals/cash-voucher-editor').then((module) => module.CashVoucherEditor),
  { loading: LoadingScreen },
);
const ReceiveVoucherList = dynamic(
  () =>
    import('@/features/journals/receive-voucher-register').then(
      (module) => module.ReceiveVoucherList,
    ),
  { loading: LoadingScreen },
);
const CommercialVoucher = dynamic(
  () =>
    import('@/features/ticketing/commercial-voucher').then((module) => module.CommercialVoucher),
  { loading: LoadingScreen },
);
const ChequeWorkspace = dynamic(
  () => import('@/features/cheques/cheque-workspace').then((module) => module.ChequeWorkspace),
  { loading: LoadingScreen },
);
const CurrencySettings = dynamic(() =>
  import('@/features/settings/currency-settings').then((module) => module.CurrencySettings),
);
const WorkspaceSettings = dynamic(
  () => import('@/features/settings/workspace-settings').then((module) => module.WorkspaceSettings),
  { loading: LoadingScreen, ssr: process.env.NODE_ENV !== 'development' },
);
const BankReview = dynamic(
  () => import('@/features/finance-review/bank-review').then((module) => module.BankReview),
  { loading: LoadingScreen },
);
const CloseReview = dynamic(
  () => import('@/features/finance-review/close-review').then((module) => module.CloseReview),
  { loading: LoadingScreen },
);
const WorkflowDetail = dynamic(
  () => import('@/features/journals/workflow-detail').then((module) => module.WorkflowDetail),
  { loading: LoadingScreen },
);
const PostedDetail = dynamic(
  () => import('@/features/reports/posted-detail').then((module) => module.PostedDetail),
  { loading: LoadingScreen },
);
const Report = dynamic(() => import('@/features/reports/report').then((module) => module.Report), {
  loading: LoadingScreen,
});
const ManagementReports = dynamic(
  () => import('@/features/reports/management-reports').then((module) => module.ManagementReports),
  { loading: LoadingScreen },
);
const FinancialStatement = dynamic(
  () =>
    import('@/features/reports/financial-statement').then((module) => module.FinancialStatement),
  { loading: LoadingScreen },
);
const CashCustomer = dynamic(
  () => import('@/features/reports/travel-statements').then((module) => module.CashCustomer),
  { loading: LoadingScreen },
);
const PartyStatement = dynamic(
  () => import('@/features/reports/travel-statements').then((module) => module.PartyStatement),
  { loading: LoadingScreen },
);
const ReportSettings = dynamic(
  () => import('@/features/reports/report-settings').then((module) => module.ReportSettings),
  { loading: LoadingScreen },
);
const SupplierPaymentList = dynamic(
  () =>
    import('@/features/ticketing/supplier-payment').then((module) => module.SupplierPaymentList),
  { loading: LoadingScreen },
);
const SupplierPaymentEditor = dynamic(
  () =>
    import('@/features/ticketing/supplier-payment').then((module) => module.SupplierPaymentEditor),
  { loading: LoadingScreen },
);
const SaleRegister = dynamic(
  () =>
    import('@/features/ticketing/ticket-sale-register').then(
      (module) => module.TicketSaleRegisterPage,
    ),
  { loading: LoadingScreen },
);
const Expenses = dynamic(() => import('@/features/expenses/expenses').then((m) => m.Expenses));
const Controls = dynamic(() =>
  import('@/features/business-controls/controls').then((m) => m.Controls),
);
const BankingOverview = dynamic(() =>
  import('@/features/banking/overview').then((m) => m.BankingOverview),
);
const CardSettlements = dynamic(() =>
  import('@/features/ticketing/card-settlements').then((m) => m.CardSettlements),
);
const PartyCredits = dynamic(() =>
  import('@/features/ticketing/party-credits').then((m) => m.PartyCredits),
);
const CreditNotice = dynamic(() =>
  import('@/features/ticketing/party-credits').then((m) => m.CreditNotice),
);
const ControlLinks = dynamic(() =>
  import('@/features/business-controls/links').then((m) => m.ControlLinks),
);
const Commitments = dynamic(() =>
  import('@/features/expenses/commitments').then((m) => m.Commitments),
);
const CompanyCalendar = dynamic(() =>
  import('@/features/calendar/company-calendar').then((module) => module.CompanyCalendar),
);
const PayrollPage = dynamic(
  () => import('@/features/payroll/payroll-page').then((module) => module.PayrollPage),
  { loading: LoadingScreen },
);
const TicketingWorkspace = dynamic(
  () =>
    import('@/features/ticketing/ticketing-workspace').then((module) => module.TicketingWorkspace),
  { loading: LoadingScreen, ssr: process.env.NODE_ENV !== 'development' },
);
const TicketReports = dynamic(
  () => import('@/features/ticketing/ticket-reports').then((module) => module.TicketReports),
  { loading: LoadingScreen, ssr: process.env.NODE_ENV !== 'development' },
);
const TicketParties = dynamic(
  () => import('@/features/ticketing/ticket-parties').then((module) => module.TicketParties),
  { loading: LoadingScreen },
);
const TicketMasterCatalog = dynamic(
  () => import('@/features/ticketing/ticket-masters').then((module) => module.TicketMasterCatalog),
  { loading: LoadingScreen },
);
const BranchInfo = dynamic(
  () => import('@/features/master-entry/branch-info').then((m) => m.BranchInfo),
  { loading: LoadingScreen },
);
const BranchHome = dynamic(
  () => import('@/features/master-entry/branch-info').then((m) => m.BranchHome),
  { loading: LoadingScreen },
);
const MasterAccounts = dynamic(
  () => import('@/features/master-entry/account-fiscal').then((module) => module.MasterAccounts),
  { loading: LoadingScreen },
);
const MasterFiscalYear = dynamic(
  () => import('@/features/master-entry/account-fiscal').then((module) => module.MasterFiscalYear),
  { loading: LoadingScreen },
);
const MasterAssetRegister = dynamic(
  () =>
    import('@/features/master-entry/asset-register').then((module) => module.MasterAssetRegister),
  { loading: LoadingScreen },
);
const EventsPage = dynamic(
  () => import('@/features/user-access/events').then((module) => module.EventsPage),
  { loading: LoadingScreen },
);
const RegisterPage = dynamic(
  () => import('@/features/user-access/register').then((module) => module.RegisterPage),
  { loading: LoadingScreen },
);
const AccessTools = dynamic(
  () => import('@/features/user-access/section-editor').then((m) => m.AccessTools),
  { loading: LoadingScreen },
);
const AccessibilityPage = dynamic(
  () => import('@/features/user-access/accessibility').then((module) => module.AccessibilityPage),
  { loading: LoadingScreen },
);

export function WorkspaceContent({
  segments,
  verifiedGeneration,
}: {
  segments: string[];
  verifiedGeneration: string;
}) {
  const { company, caps, generation } = useCompany();
  const [tenant, companyId, route = '', id] = segments;
  const permissions = caps.permissions;
  const base = companyPath(company);
  useEffect(() => {
    if (verifiedGeneration !== generation) window.dispatchEvent(new Event('erp-session-lost'));
  }, [generation, verifiedGeneration]);
  const supplierDetail =
    route === 'payment-vouchers' &&
    id === 'supplier' &&
    segments.length === 5 &&
    /^(?:(?:correct|replace)-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
      segments[4] ?? '',
    )
      ? segments[4]
      : undefined;
  const page = workspaceNavigationItem(
    ['expense-once', 'expense-bills', 'expense-instalments'].includes(route) ? 'expenses' : route,
    id,
  );
  const fragment = useUrlFragment();
  const access = caps.sectionAccess;
  const [section, action] = accessPath(settingsSectionKey('/' + route + '/' + (id ?? '')), access);

  const requiredPermissions =
    route === 'payment-vouchers' && id?.startsWith('supplier')
      ? id === 'supplier-new'
        ? [
            'travel.ticketing.pay',
            'travel.ticketing.read',
            'travel.ticketing.cost',
            'travel.master.read',
          ]
        : ['travel.ticketing.read', 'travel.ticketing.cost']
      : id === 'new' && ['contra-vouchers', 'payment-vouchers', 'receive-vouchers'].includes(route)
        ? ['accounting.ledger.read', 'accounting.journal.create', 'accounting.account.read']
        : route === 'journals' && id === 'new'
          ? ['accounting.journal.create']
          : page?.permissions;
  const mismatchedRoute =
    segments.length > 0 && (tenant !== company.tenantId || companyId !== company.id);
  if (verifiedGeneration !== generation || mismatchedRoute) return <LoadingScreen />;
  if (route === 'ticketing' && (id === 'sabre' || id === 'developer-hub'))
    redirect(base + '/ticketing');
  if (route === 'airline-review') redirect(base + '/settings/bsplink');
  if (route === 'settings') {
    const legacy = !id && legacySettingsPage(fragment, isBangladesh);
    if (legacy) redirect(base + legacy);
    if (isBangladesh && id === 'myinvois') redirect(base + '/settings/bd-vat');
    if (segments.length > 4 || !page || id === 'bd-vat')
      return <Notice title="Settings page unavailable" />;
  }
  if (
    access &&
    !allowsPage(
      access,
      route === 'credits' || route === 'card-settlements'
        ? '/ticketing/new-receipt'
        : route === 'daily-cash' || route === 'banking'
          ? '/cash-book'
          : route === 'fixed-assets'
            ? '/master-entry/asset'
            : route === 'expenses' || route.startsWith('expense-')
              ? '/payment-vouchers'
              : section,
      action,
    )
  ) {
    const allowed = accessSections.filter(
      (row) =>
        row.path !== '/' &&
        allowsSection(access, row.path) &&
        row.requires.every((code) => permissions.includes(code)),
    );
    return (
      <div className="stack">
        <h1>My workspace</h1>
        {allowed.length ? (
          <div className="actions">
            {allowed.map((row) => (
              <WorkspaceLink
                key={row.path}
                className="text-link"
                href={
                  base +
                  (row.path === '/ticketing/new-receipt' &&
                  !allowsSection(access, row.path, 'create')
                    ? '/ticketing/receipt-vouchers'
                    : settingsHref(row.path, isBangladesh))
                }
              >
                {isBangladesh && row.path === '/settings#myinvois' ? 'Tax & VAT' : row.title}
              </WorkspaceLink>
            ))}
          </div>
        ) : (
          <Notice title="No pages available">
            Contact your company administrator to update your access.
          </Notice>
        )}
      </div>
    );
  }
  if (route === 'commission-tax') {
    if (
      !['travel.reporting.read', 'travel.ticketing.read', 'travel.ticketing.cost'].every((p) =>
        permissions.includes(p),
      ) ||
      caps.branchView?.companyWide === false ||
      (access &&
        (access.scope !== 'company' ||
          !access.privateFields.includes('margin') ||
          !access.privateFields.includes('profit') ||
          !access.privateFields.includes('cost') ||
          !allowsSection(access, '/commission-tax')))
    )
      return <Notice title="Company reporting and ticket cost access required" />;
    if (isBangladesh && !generation.startsWith('records.'))
      return <Notice title="Switch to Company records to view posted tickets" />;
    return <CommissionReportPage key={base} base={base} />;
  }
  if (route === 'flown-statement') {
    if (
      access ||
      !['travel.reporting.read', 'travel.master.read', 'travel.ticketing.read'].every((code) =>
        permissions.includes(code),
      ) ||
      caps.branchView?.companyWide === false
    )
      return <Notice title="Company ticket reporting access required" />;
    return <FlightReport key={base} base={base} />;
  }
  if (route === 'mail' || (route === 'settings' && id === 'email')) {
    if (!permissions.includes('travel.reporting.read') || access)
      return <Notice title="Company reporting access required" />;
    if (isBangladesh && !generation.startsWith('records.'))
      return <Notice title="Switch to Company records to use the test mailboxes" />;
    return (
      <MailCentre
        key={base + route + (id ?? '')}
        base={base}
        settings={route === 'settings'}
        folder={id}
      />
    );
  }
  if (route === 'settings') {
    // Filter before the boundary applies the selected page's action permissions.
    // Otherwise overview-only rights can hide links to editable sections.
    const items =
      navigationDestinations({
        permissions,
        roles: caps.roles,
        access,
        bangladesh: isBangladesh,
        records: generation.startsWith('records.'),
      }).groups.find((group) => group.title === 'Settings')?.items ?? [];
    const selected = items.find((item) => item.path === (id ? '/settings/' + id : '/settings'));
    if (!selected) return <Notice title="Access restricted" tone="error" />;
    return (
      <SectionBoundary section={section} detail={id === 'currencies'}>
        {id === 'currencies' ? (
          <CurrencySettings base={base} />
        ) : (
          <WorkspaceSettings key={base + selected.path} base={base} page={selected} items={items} />
        )}
      </SectionBoundary>
    );
  }
  const screen = (
    <SectionBoundary
      section={section}
      detail={
        !!id &&
        !['refund', 'receipt-vouchers', 'documents'].includes(id) &&
        !(route === 'payroll' && (id === 'employees' || id === 'settings')) &&
        !id.includes('new') &&
        !id.startsWith('sabre-draft')
      }
    >
      <CompanyScreen
        key={[base, ...segments.slice(2)].join('/')}
        base={base}
        route={supplierDetail ? 'ticketing' : route}
        id={route === 'services' ? segments.slice(3).join('/') : (supplierDetail ?? id)}
        permissions={permissions}
        requiredPermissions={requiredPermissions}
      />
    </SectionBoundary>
  );
  const path = '/' + route + (id ? '/' + id : '');
  if (
    !supplierDetail &&
    [
      '/payment-vouchers',
      '/payment-vouchers/new',
      '/payment-vouchers/supplier',
      '/payment-vouchers/supplier-new',
      '/cheque-payment',
      '/expenses',
      '/credits',
    ].includes(path)
  )
    return (
      <PayWorkspace base={base} path={path}>
        {route === 'credits' ? (
          <MoneyWorkspace base={base} path={path}>
            {screen}
          </MoneyWorkspace>
        ) : (
          screen
        )}
      </PayWorkspace>
    );
  if (
    ![
      '/ticketing/new-receipt',
      '/ticketing/receipt-vouchers',
      '/receive-vouchers',
      '/receive-vouchers/new',
      '/credits',
      '/cheque-receive',
      '/ticketing/refund',
    ].includes(path)
  )
    return screen;
  return (
    <MoneyWorkspace base={base} path={path}>
      {screen}
    </MoneyWorkspace>
  );
}
const CommissionReportPage = dynamic(() =>
  import('@/features/ticketing/commission-tax').then((m) => m.CommissionTax),
);
const FlightReport = dynamic(() =>
  import('@/features/ticketing/flown-statement').then((m) => m.FlownStatement),
);
const MailCentre = dynamic(() => import('@/features/mail/mail-centre').then((m) => m.MailCentre), {
  loading: () => <LoadingScreen />,
});
function CompanyScreen({
  base,
  route,
  id,
  requiredPermissions,
  permissions,
}: {
  base: string;
  route: string;
  id?: string;
  requiredPermissions?: readonly string[];
  permissions: string[];
}) {
  const query = useQueryClient();
  const { generation, profile, scope, caps } = useCompany();
  const { synthetic } = useSessionState();
  if (requiredPermissions?.some((code) => !permissions.includes(code)))
    return (
      <Notice title="Access restricted" tone="error">
        {route === 'user-access'
          ? 'This page requires user-management permissions for the selected company. Contact your company administrator for access.'
          : 'Your role cannot open this company screen.'}
      </Notice>
    );
  switch (route) {
    case 'banking':
      return (
        <BankingOverview
          key={base + ':' + (caps.branchView?.id ?? 'all')}
          synthetic={synthetic}
          base={base}
          records={!isBangladesh || generation.startsWith('records.')}
        />
      );
    case 'card-settlements':
      if (isBangladesh && !generation.startsWith('records.'))
        return <Notice title="Switch to Company records to manage card settlements" />;
      return <CardSettlements base={base} />;
    case 'credits':
      if (isBangladesh && !generation.startsWith('records.'))
        return <Notice title="Switch to Company records to manage customer and agent credits" />;
      return <PartyCredits base={base} />;
    case 'daily-cash':
    case 'collections':
    case 'profit-leakage':
    case 'fixed-assets':
      return <Controls synthetic={synthetic} base={base} area={route} />;
    case 'voucher-builder':
    case 'service-reports':
    case 'services':
      return <ServicePage base={base} route={route} id={id} />;
    case 'expense-dashboard':
    case 'expense-once':
    case 'expense-bills':
    case 'expense-instalments':
    case 'expense-templates':
    case 'expenses':
    case 'expense-analysis':
      return <Expenses key={route} base={base} route={route} />;
    case 'calendar':
      return <CompanyCalendar base={base} />;
    case 'payroll': {
      const { canOpenPayroll, canConfigurePayroll } = payrollAccess(permissions);
      const allowed =
        id && ['employees', 'settings', 'attendance', 'commission', 'payslips', 'new'].includes(id)
          ? canConfigurePayroll
          : canOpenPayroll;
      return allowed ? (
        <PayrollPage key={id ?? 'dashboard'} base={base} id={id} />
      ) : (
        <Notice title="Payroll access required" />
      );
    }
    case 'exceptions':
      return inboxPermissions.some((code) => permissions.includes(code)) ? (
        <>
          <ExceptionInbox base={base} />
          <CreditNotice base={base} />
          <ControlLinks base={base} inbox />
        </>
      ) : (
        <Notice title="Access restricted" tone="error">
          This company role cannot open the Action Centre.
        </Notice>
      );
    case '':
      if (caps.sectionAccess?.branchIds?.length === 0) return <BranchHome base={base} />;
      return permissions.includes('travel.reporting.read') &&
        allowsSection(caps.sectionAccess, '/ticket-dashboard') ? (
        <>
          <TicketReports base={base} />
          <ControlLinks base={base} />
          <CreditNotice base={base} />
          <CardNotice base={base} />
          <Commitments base={base} />
        </>
      ) : (
        <>
          <Dashboard base={base} readinessOnly={false} />
          <ControlLinks base={base} />
          <CreditNotice base={base} />
          <CardNotice base={base} />
          <Commitments base={base} />
          {allowsSection(caps.sectionAccess, '/ticketing') && <PendingReceipts base={base} />}
        </>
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
          synthetic={synthetic}
          refreshPermissions={async () => {
            await query.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
              exact: true,
            });
          }}
        />
      ) : (
        <WorkflowList base={base} />
      );
    case 'payment-vouchers':
    case 'receive-vouchers':
    case 'contra-vouchers': {
      if (route === 'payment-vouchers' && id === 'supplier')
        return <SupplierPaymentList base={base} />;
      if (route === 'payment-vouchers' && id === 'supplier-new')
        return <SupplierPaymentEditor base={base} />;
      const voucher =
        route === 'contra-vouchers'
          ? 'contra'
          : route === 'payment-vouchers'
            ? 'payment'
            : 'receive';
      return id === 'new' ? (
        voucher === 'contra' ? (
          <ContraVoucherEditor base={base} />
        ) : (
          <CashVoucherEditor base={base} kind={voucher} />
        )
      ) : id ? (
        <WorkflowDetail
          base={base}
          id={id}
          voucher={voucher}
          synthetic={synthetic}
          refreshPermissions={async () => {
            await query.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
              exact: true,
            });
          }}
        />
      ) : voucher === 'receive' ? (
        <ReceiveVoucherList base={base} />
      ) : (
        <WorkflowList base={base} voucher={voucher} />
      );
    }
    case 'hotel-invoices':
    case 'incentive-invoices':
    case 'quotations':
    case 'tax-invoices':
      return (
        <CommercialVoucher
          key={route}
          base={base + '/' + route}
          kind={
            route === 'hotel-invoices'
              ? 'hotel'
              : route === 'incentive-invoices'
                ? 'incentive'
                : route === 'quotations'
                  ? 'quotation'
                  : 'tax-invoice'
          }
          id={id}
        />
      );
    case 'cheque-deposit':
    case 'cheque-payment':
    case 'cheque-receive':
      return (
        <ChequeWorkspace
          synthetic={synthetic}
          key={route}
          kind={
            route === 'cheque-deposit'
              ? 'deposit'
              : route === 'cheque-payment'
                ? 'payment'
                : 'receive'
          }
        />
      );
    case 'bank-review':
      return <BankReview base={base} synthetic={synthetic} />;
    case 'close-review':
      return <CloseReview base={base} />;
    case 'approvals':
      return <PaymentApprovals base={base} id={id} />;
    case 'posted':
      return id ? <PostedDetail base={base} id={id} /> : <Report base={base} kind="journals" />;
    case 'ledger':
      return <Report base={base} kind="account" />;
    case 'general-statement':
      return <Report base={base} kind="account" statement />;
    case 'trial-balance':
      return <Report base={base} kind="trial-balance" synthetic={synthetic} />;
    case 'balance-sheet':
      return <FinancialStatement key={route} base={base} kind="position" synthetic={synthetic} />;
    case 'cash-flow':
      return <FinancialStatement key={route} base={base} kind="cash" synthetic={synthetic} />;
    case 'profit-loss':
    case 'cash-book':
    case 'receipts-and-payments':
      return <ManagementReports key={route} base={base} view={route} synthetic={synthetic} />;
    case 'agent-statement':
    case 'source-statement':
      return (
        <PartyStatement
          key={route}
          base={base}
          supplier={route === 'source-statement'}
          synthetic={synthetic}
        />
      );
    case 'cash-customer':
      return <CashCustomer base={base} id={id} />;
    case 'report-settings':
      return <ReportSettings base={base} />;
    case 'ticketing':
      if (!id && permissions.includes('travel.ticketing.read')) return <SaleRegister base={base} />;
      return (
        <TicketingWorkspace
          base={base}
          id={id}
          canCreateRefund={
            permissions.includes('travel.ticketing.draft') &&
            permissions.includes('travel.ticketing.cost') &&
            allowsSection(caps.sectionAccess, '/ticketing/refund', 'create')
          }
        />
      );
    case 'ticket-dashboard':
      return <TicketReports base={base} id={id} />;
    case 'ticket-parties':
      return <TicketParties base={base} />;
    case 'user-access':
      if (id === 'events') return <EventsPage />;
      if (id === 'register') return <RegisterPage />;
      if (id === 'accessibility') return <AccessibilityPage />;
      if (id === 'roles') return <AccessTools />;
      if (id === 'history') return <AccessTools history />;
      return <Notice title="Choose a page from User Accessibility" />;
    case 'master-entry': {
      if (id === 'branch') return <BranchInfo base={base} />;
      if (id === 'account') return <MasterAccounts />;
      if (id === 'agent')
        return <TicketParties key="agents" base={base} agentsOnly synthetic={synthetic} />;
      if (id === 'supplier')
        return <TicketParties key="suppliers" base={base} suppliersOnly synthetic={synthetic} />;
      if (id === 'customer')
        return <TicketParties key="customers" base={base} synthetic={synthetic} customersOnly />;
      if (id === 'asset') return <MasterAssetRegister />;
      if (id === 'fiscal-year') return <MasterFiscalYear />;
      const entry = ticketMasterKindSchema.safeParse(id);
      if (entry.success) return <TicketMasterCatalog key={entry.data} kind={entry.data} />;
      return <Notice title="Choose a master entry from the menu" />;
    }
    default:
      return (
        <Notice title="This accounting page is unavailable" tone="error">
          <WorkspaceLink href={base}>Open workspace</WorkspaceLink>
        </Notice>
      );
  }
}
