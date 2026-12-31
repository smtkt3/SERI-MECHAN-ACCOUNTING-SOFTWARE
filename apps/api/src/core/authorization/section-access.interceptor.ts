import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { map, mergeMap, type Observable } from 'rxjs';
import {
  allowsSection,
  expiredAccess,
  type SectionAccess,
  type SectionAction,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { requestRoute } from '../../common/request-route';
import { DatabaseLifecycleService } from '../database/database-lifecycle.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedFastifyRequest,
  type AuthenticatedRequestContext,
} from '../tenancy/authenticated-context';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const value = (v: unknown) => (typeof v === 'string' ? v : '');
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const workflow = (kind: string) =>
  kind === 'journal'
    ? '/journals'
    : ['payment', 'receive', 'contra'].includes(kind)
      ? '/' + kind + '-vouchers'
      : '';
const invoice = (kind: string) =>
  kind === 'quotation'
    ? '/quotations'
    : kind === 'tax-invoice'
      ? '/tax-invoices'
      : ['hotel', 'incentive'].includes(kind)
        ? '/' + kind + '-invoices'
        : '';
const ticket = (kind: string) =>
  kind === 'sale'
    ? '/ticketing'
    : kind === 'receipt'
      ? '/ticketing/new-receipt'
      : ['supplier_payment', 'supplier_correction'].includes(kind)
        ? '/payment-vouchers/supplier'
        : '';
const party = (kind: string) =>
  kind === 'agent'
    ? '/master-entry/agent'
    : kind === 'direct'
      ? '/master-entry/customer'
      : kind === 'supplier'
        ? '/master-entry/supplier'
        : '';
const master = (kind: string) => '/master-entry/' + kind;
function deny(): never {
  throw new DomainRuleViolationError({
    statusCode: 403,
    slug: 'section-denied',
    code: 'SECTION_ACCESS_DENIED',
    message: 'This action is unavailable in your workspace.',
  });
}
interface Key {
  id: string;
  kind: string;
  own: boolean;
  assigned: boolean;
  in_branch: boolean;
}
function visible(key: Key, p: SectionAccess) {
  return (
    p.scope === 'company' ||
    (p.scope === 'own' ? key.own : p.scope === 'assigned' ? key.assigned : key.in_branch)
  );
}
function stripSensitive(v: unknown, p: SectionAccess): unknown {
  if (Array.isArray(v)) return v.map((x) => stripSensitive(x, p));
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(object(v)).map(([name, x]) => {
      const hide =
        (!p.privateFields.includes('cost') &&
          /^(cost|costPrice|supplierAmount|supplierCost|costAmount|totalCost|supplierTax|costing|purchaseCost|supplierBase|supplierFare)$/i.test(
            name,
          )) ||
        (!p.privateFields.includes('margin') && /margin|markup/i.test(name)) ||
        (!p.privateFields.includes('profit') &&
          /^(?:grossProfit|netProfit|profit|earnings|netIncome|operatingProfit|retainedEarnings)$/i.test(
            name,
          )) ||
        (!p.privateFields.includes('customerBalance') &&
          object(v).kind !== 'supplier' &&
          /^(customerBalance|receivable|outstanding|remaining|creditLimit|limitBalance|balance|due)$/i.test(
            name,
          )) ||
        (!p.privateFields.includes('supplierBalance') &&
          object(v).kind === 'supplier' &&
          ['overdue', 'applicableCredits', 'availableCredit'].includes(name)) ||
        (!p.privateFields.includes('supplierBalance') &&
          /^(supplierBalance|outstandingBills|payable|outstanding|remaining)$/i.test(name)) ||
        (!p.privateFields.includes('bankBalance') &&
          /^(bankBalance|cashBalance|cashOpening|cashClosing|accountBalance)$/i.test(name));
      return [name, hide ? null : stripSensitive(x, p)];
    }),
  );
}

function assertBranchInput(input: unknown, branch: string) {
  if (!input || typeof input !== 'object') return;
  for (const [key, item] of Object.entries(input)) {
    if ((key === 'branchId' || key === 'branch') && item && item !== branch) deny();
    if (key === 'branchIds' && Array.isArray(item) && item.some((id) => id !== branch)) deny();
    if (typeof item === 'object') assertBranchInput(item, branch);
  }
}

// Additional company limits can only narrow grants verified by the existing guards.
@Injectable()
export class SectionAccessInterceptor implements NestInterceptor {
  constructor(private readonly db: DatabaseLifecycleService) {}
  private async keys(ctx: AuthenticatedRequestContext, family: string, ids: string[]) {
    const valid = ids.filter((id) => uuid.test(id));
    if (!valid.length) return new Map<string, Key>();
    const rows = await this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), (tx) =>
      tx.$queryRaw<Key[]>(
        Prisma.sql`SELECT * FROM platform.section_record_keys(${family},ARRAY[${Prisma.join(valid)}]::uuid[])`,
      ),
    );
    return new Map(rows.map((row) => [row.id, row]));
  }
  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const ctx = req.authContext,
      p = ctx?.sectionAccess;
    if (ctx?.branchView?.id) {
      assertBranchInput(req.body, ctx.branchView.id);
      assertBranchInput(req.query, ctx.branchView.id);
    }
    if (ctx?.branchView?.id && !p && requestRoute(req).includes('/travel/ticketing/reports/')) {
      return next.handle().pipe(
        map((output: unknown) => {
          const data = object(output);
          if (Array.isArray(data.branches))
            data.branches = data.branches.filter((b) => object(b).id === ctx.branchView?.id);
          return output;
        }),
      );
    }
    if (!ctx || !p) return next.handle();
    const params = object(req.params),
      q = object(req.query),
      b = object(req.body);
    const path = requestRoute(req)
      .replace(/^\/api\/v1\//, '')
      .replace(/:(\w+)/g, (_, key: string) => value(params[key]));
    const read = req.method === 'GET';
    if (
      read &&
      /^(me(\/(permissions|companies|branches|tenants))?|companies\/[a-f0-9-]+)$/.test(path)
    )
      return next.handle();
    if (expiredAccess(p) || ctx.scopeLevel !== 'company') deny();
    const can = (s: string, a: SectionAction = 'view') => !!s && allowsSection(p, s, a);
    const need = (s: string, a: SectionAction = 'view') => {
      if (!can(s, a)) deny();
    };
    const any = (...keys: string[]) => {
      if (!keys.some((k) => can(k))) deny();
    };
    const get = async (family: string, id: string) => {
      const key = (await this.keys(ctx, family, [id])).get(id.toLowerCase());
      if (!key || !visible(key, p)) deny();
      return key.kind;
    };
    const draft = object(b.draft),
      inv = object(b.invoice);
    const [, area = '', id = '', op = ''] = path.split('/');
    const last = path.split('/').at(-1) ?? '';
    const action: SectionAction = read
      ? 'view'
      : /cancel|withdraw|reject|disable|deactivate|discard|revoke/.test(last) ||
          b.active === false ||
          b.state === 'cancelled'
        ? 'cancel'
        : /^(post|approve|review|submit|reconcile|officer-approval)$/.test(last)
          ? 'post'
          : req.method === 'PATCH' || b.id || b.documentId || uuid.test(id)
            ? 'edit'
            : 'create';
    let family = '';
    let section: string;
    const financial =
      (p.scope === 'company' || p.scope === 'branch') &&
      p.privateFields.includes('supplierBalance') &&
      p.privateFields.includes('bankBalance');
    const shared = () => {
      any(
        '/journals',
        '/payment-vouchers',
        '/receive-vouchers',
        '/contra-vouchers',
        '/master-entry/asset',
        '/cheque-payment',
        '/cheque-deposit',
        '/cheque-receive',
        '/hotel-invoices',
        '/ticketing',
        '/ticketing/new-receipt',
        '/ticketing/refund',
        '/ledger',
        '/general-statement',
        '/bank-review',
        '/report-settings',
      );
    };
    // Section and field grants still apply. The database narrows source
    // rows before totals, pagination, lookups, and exports are calculated.
    const restricted = p.branchIds !== undefined || p.scope === 'branch';
    if (restricted) {
      const selected = p.branchIds?.[0];
      if (!selected || (ctx.branchView && ctx.branchView.id !== selected)) deny();
      if (
        path.startsWith('users/branch-access') ||
        path.startsWith('branches') ||
        path.startsWith('invitations') ||
        path.startsWith('users/') ||
        (!read && path === 'users')
      )
        deny();
      if (!read && draft.kind === 'sale' && draft.branchId !== selected) deny();
    }

    if (read && path === 'workspace/usage') {
      if (restricted) deny();
      need('/settings');
      return next.handle();
    }
    if (path === 'accounting/service-vouchers' || path.startsWith('accounting/service-vouchers/')) {
      if (read && q.view === 'report') need('/service-reports');
      else if (read && (q.view === 'menu' || q.view === 'setup'))
        any('/services', '/voucher-builder');
      else if (id === 'template') need('/voucher-builder', b.id ? 'edit' : 'create');
      else {
        need(
          '/services',
          read ? undefined : id === 'activity' ? 'post' : b.documentId ? 'edit' : 'create',
        );
        if (b.submit === true) need('/services', 'post');
      }
    } else if (path === 'business/payroll' || path.startsWith('business/payroll/')) {
      if (
        id === 'settings' ||
        (read && req.query && value((req.query as Record<string, unknown>).tab) === 'settings')
      ) {
        need('/settings#payroll', read ? undefined : path.endsWith('/approve') ? 'post' : 'edit');
      } else {
        need(
          '/payroll',
          read
            ? undefined
            : path.endsWith('/review') || path.endsWith('/release')
              ? 'post'
              : id === 'employees' && b.id
                ? 'edit'
                : 'create',
        );
      }
    } else if (path.startsWith('accounting/payment-approvals')) {
      if (id === 'settings') need('/settings#approval-rules', read ? undefined : 'edit');
      else if (id === 'invoices') {
        const key = invoice(value(draft.kind));
        need(key, b.documentId ? 'edit' : 'create');
      } else if (id !== 'worker') need('/approvals', read ? undefined : 'post');
    } else if (path.startsWith('accounting/journal-workflows')) {
      if (id === 'direct') {
        if (read)
          any(
            '/contra-vouchers',
            '/payment-vouchers',
            '/receive-vouchers',
            '/journals',
            '/hotel-invoices',
            '/incentive-invoices',
          );
        else {
          section = b.invoice
            ? invoice(value(inv.kind))
            : workflow(value(draft.voucherKind) || 'journal');
          need(section, 'create');
          need(section, 'post');
        }
      } else if (id === 'contra-accounts') need('/contra-vouchers');
      else if (id === 'receive-register' || id === 'receive-options') {
        need('/receive-vouchers');
        if (id === 'receive-register') family = 'workflow';
      } else if (!id && read) {
        if (q.voucherKind) {
          section = workflow(value(q.voucherKind));
          need(section);
        } else need('/approvals');
        family = 'workflow';
      } else if (!id) {
        need(workflow(value(draft.voucherKind) || 'journal'), 'create');
      } else if (id === 'reversals') {
        need('/journals', 'create');
        need('/posted');
      } else {
        section = workflow(await get('workflow', id));
        if (op === 'draft' && workflow(value(draft.voucherKind) || 'journal') !== section) deny();
        // A queue permission never overrides the permissions for the underlying voucher.
        need(section, action);
      }
    } else if (path.startsWith('accounting/ledger/')) {
      if (id === 'management') {
        const view = value(q.view);
        if (!['cash-book', 'profit-loss', 'receipts-and-payments'].includes(view)) deny();
        need('/' + view);
      } else if (id === 'financial-statements') {
        any('/cash-flow', '/balance-sheet');
        if (q.detail !== undefined) {
          need(q.detail === 'cash' ? '/cash-flow' : '/balance-sheet');
          need('/posted');
        }
      } else if (id === 'trial-balance') need('/trial-balance');
      else if (id === 'account') any('/ledger', '/general-statement');
      else if (id === 'journals') need('/posted');
      else deny();
    } else if (path.startsWith('accounting/')) {
      if (path === 'accounting/accounts/export' && read) need('/master-entry/account', 'print');
      else if (area === 'accounts' && read && !can('/master-entry/account')) {
        if (id && !['groups', 'tree'].includes(id)) deny();
        shared();
      } else if (area === 'financial-years' && read && !can('/master-entry/fiscal-year')) shared();
      else if (area === 'currencies' && read)
        any('/settings/currencies', '/journals', '/report-settings', '/ticketing');
      else if (area === 'exchange-rates' && read)
        any('/settings/currencies', '/ticketing', '/report-settings');
      else if (area === 'configuration' && id === 'readiness') any('/readiness', '/close-review');
      else if (area === 'close-reviews') need('/close-review', read ? 'view' : 'edit');
      else if (area === 'bank-reconciliations') need('/bank-review', read ? 'view' : 'edit');
      else if (area === 'configuration' && id === 'refund-policy')
        need(
          '/settings#refund-posting-policy',
          read ? 'view' : last === 'submit' ? 'edit' : 'post',
        );
      else if (area === 'dimensions' && read) shared();
      else {
        const key =
          area === 'accounts'
            ? '/master-entry/account'
            : area === 'financial-years'
              ? '/master-entry/fiscal-year'
              : ['currencies', 'exchange-rates'].includes(area)
                ? '/settings/currencies'
                : ['posting-configuration', 'control-accounts', 'dimensions'].includes(area)
                  ? '/report-settings'
                  : '';
        need(key, action);
        if (b.active === false) need(key, req.method === 'PATCH' || b.id ? 'edit' : 'create');
      }
    } else if (path.startsWith('travel/ticketing/')) {
      const route = id;
      const resource = op;
      if (route === 'cards') {
        if (resource === 'options') need('/ticketing');
        else if (resource === 'settings' || b.action === 'configure')
          need('/master-entry/account', read ? 'view' : 'edit');
        else if (resource === 'operations') shared();
        else {
          if (p.scope === 'own' || !p.privateFields.includes('bankBalance')) deny();
          need('/ticketing/new-receipt', read ? 'view' : 'post');
          if (b.kind === 'chargeback') need('/payment-vouchers', 'post');
        }
      } else if (route === 'credits') {
        if (p.scope !== 'company' || !p.privateFields.includes('customerBalance')) deny();
        if (!read && (b.action === 'approve' || b.action === 'reject')) need('/approvals', 'post');
        else {
          need('/ticketing/new-receipt', read ? 'view' : 'post');
          if (!read && (b.payout || b.action === 'pay' || b.action === 'request'))
            need('/payment-vouchers', 'post');
        }
      } else if (route === 'party-transfers') {
        need('/approvals', read ? 'view' : 'post');
        if (
          p.scope === 'own' ||
          !p.privateFields.includes('cost') ||
          !p.privateFields.includes('customerBalance')
        )
          deny();
      } else if (route === 'receipt-controls') {
        need('/ticketing');
        if (!p.privateFields.includes('cost') || !p.privateFields.includes('customerBalance'))
          deny();
        if (!read) {
          if (b.action === 'settings') need('/settings#approval-rules', 'edit');
          else if (b.action === 'decide' && (b.decision === 'approve' || b.decision === 'reject'))
            need('/approvals', 'post');
          else {
            need('/ticketing', 'edit');
            need('/ticketing', 'post');
            if (object(b.change).kind === 'payment') {
              need('/ticketing/new-receipt', 'edit');
              need('/ticketing/new-receipt', 'post');
            }
          }
        }
      } else if (route === 'sales-register') {
        need('/ticketing');
        if ('ancillaryGroup' in b) {
          need('/ticket-dashboard');
          if (
            !p.privateFields.includes('cost') ||
            !p.privateFields.includes('profit') ||
            !p.privateFields.includes('margin')
          )
            deny();
        }
        family = 'ticket';
        if (p.scope === 'own') b.preparer = 'me';
      } else if (route === 'documents') {
        if (!resource && read) {
          if (q.kind) need(ticket(value(q.kind)));
          else any('/ticketing', '/ticketing/new-receipt', '/payment-vouchers/supplier');
          family = 'ticket';
        } else {
          const kind = resource ? await get('ticket', resource) : value(draft.kind);
          if (resource && draft.kind && draft.kind !== kind) deny();
          section = ticket(kind);
          need(section, last === 'check' ? 'post' : action);
          if (!read && (b.correctReceipt === true || b.postChange === true)) {
            if (kind !== 'sale') deny();
            need('/ticketing', 'edit');
            need('/ticketing', 'post');
            if (!p.privateFields.includes('cost') || !p.privateFields.includes('customerBalance'))
              deny();
            if (b.collectionPlan) {
              need('/ticketing/new-receipt', 'edit');
              need('/ticketing/new-receipt', 'post');
            }
          }
          if (!read && b.recordReceipt === true) need(section, 'post');
          if (!read && b.collectionPlan !== undefined && b.collectionPlan !== null) {
            if (!(
              restricted &&
              p.receiptCollection &&
              ctx.effectivePermissions.has('travel.ticketing.collect')
            )) {
              need('/ticketing/new-receipt', 'create');
              if (b.recordReceipt === true) need('/ticketing/new-receipt', 'post');
            }
          }
          if (!read && p.scope === 'assigned' && !resource) deny();
        }
      } else if (route === 'vouchers') {
        const doc = resource || value(b.documentId);
        const kind = doc ? await get('invoice', doc) : value(read ? q.kind : draft.kind);
        if (doc && draft.kind && kind !== draft.kind) deny();
        need(invoice(kind), action);
        if (!doc && read) family = 'invoice';
      } else if (route === 'cash-customers') {
        if (resource === 'phone') any('/ticketing', '/cash-customer');
        else need('/cash-customer');
      } else if (route === 'compare') need('/ticketing/compare');
      else if (route === 'refunds') {
        if (resource === 'compare') need('/ticketing/refund-compare');
        else if (resource === 'rule')
          need('/settings#refund-rules', read ? 'view' : last === 'approve' ? 'post' : 'edit');
        else need('/ticketing/refund', last === 'search' ? 'view' : action);
      } else if (route === 'parties' || route === 'masters') {
        if (resource === 'receipt-options')
          any('/ticketing', '/ticketing/new-receipt', '/ticketing/refund');
        else if (resource === 'routine' && !path.includes('/parties') && read)
          any(...Object.keys(p.sections).filter((s) => s.startsWith('/master-entry/')));
        else {
          const isParty =
            route === 'parties' ||
            path.includes('/parties') ||
            (resource === 'routine' && ['agent', 'direct'].includes(value(b.kind)));
          const entity = value(b.id) || path.split('/').find((s) => uuid.test(s));
          const kind = entity
            ? await get(isParty ? 'party' : 'master', entity)
            : value(read ? q.kind : b.kind);
          if (entity && b.kind && b.kind !== kind) deny();
          const page = isParty ? party(kind) : master(kind);
          if (isParty && !read && (b.control !== undefined || b.autoCreatePayable !== undefined)) {
            need('/master-entry/account', 'edit');
            if (b.autoCreatePayable !== undefined) need('/master-entry/account', 'create');
          }
          if (read && !can(page) && !entity && kind === 'hotel') need('/hotel-invoices');
          else if (read && !can(page) && !entity && ['carrier', 'sector'].includes(kind))
            any('/quotations', '/tax-invoices', '/master-entry/route', '/ticketing');
          else if (
            read &&
            !can(page) &&
            !entity &&
            ['route', 'source'].includes(kind) &&
            q.includeInactive !== 'true'
          )
            need('/ticketing');
          else need(page, action);
          if (b.active === false) need(page, entity ? 'edit' : 'create');
        }
      } else if (route === 'lookups')
        any(
          '/ticketing',
          '/ticketing/new-receipt',
          '/ticketing/refund',
          '/ticketing/compare',
          '/payment-vouchers/supplier',
          '/agent-statement',
          '/source-statement',
          '/master-entry/account',
          '/master-entry/agent',
          '/master-entry/customer',
          '/master-entry/source',
          '/master-entry/supplier',
          '/tax-invoices',
          '/quotations',
          '/hotel-invoices',
          '/ticket-dashboard',
          '/cash-customer',
        );
      else if (route === 'statements') {
        const type = await get('party', resource);
        need(type === 'supplier' ? '/source-statement' : '/agent-statement');
      } else if (route === 'receipt-permissions') {
        need('/user-access/accessibility', read ? 'view' : 'edit');
      } else if (route === 'receipt-pricing') {
        need('/settings#receipt-pricing', read ? 'view' : 'edit');
      } else if (route === 'commission-tax' || route === 'receipt-losses') {
        if (
          p.scope !== 'company' ||
          !p.privateFields.includes('cost') ||
          !p.privateFields.includes('margin') ||
          !p.privateFields.includes('profit')
        )
          deny();
        need(route === 'receipt-losses' ? '/ticket-dashboard' : '/commission-tax');
      } else if (route === 'reports') {
        need('/ticket-dashboard');
      } else if (route === 'sabre' || route === 'iur') {
        if (resource === 'configuration') need('/settings#sabre');
        else if (last === 'diagnostic') need('/ticketing/developer-hub');
        else {
          need('/ticketing/sabre', read ? 'view' : last === 'link' ? 'edit' : 'create');
          if (last === 'draft') need('/ticketing', 'create');
        }
      } else if (route === 'report-defaults') {
        if (read) any('/report-settings', '/ticketing');
        else need('/report-settings', 'edit');
      } else if (route === 'receiving-accounts') need('/master-entry/account', 'edit');
      else if (route === 'collection-sources' || route === 'open-items')
        need('/ticketing/new-receipt');
      else if (route === 'supplier-items') need('/payment-vouchers/supplier');
      else deny();
    } else if (path === 'operations/chat') {
      need('/chat');
      if (b.action === 'room') need('/chat', 'edit');
      if (['send', 'room', 'react', 'help'].includes(value(b.action)) || b.typing === true)
        need('/chat', 'create');
    } else if (path.startsWith('business/controls/')) {
      const cash = path === 'business/controls/daily-cash';
      if (cash) {
        if (
          !p.privateFields.includes('bankBalance') ||
          (p.scope !== 'company' && p.scope !== 'branch')
        )
          deny();
        if ((restricted || ctx.branchView?.companyWide === false) && !ctx.branchView?.id) deny();
      } else if (p.scope !== 'company' || ctx.branchView?.companyWide === false) deny();
      need('/calendar');
      if (cash) {
        need('/cash-book');
        if (!read) need('/journals', 'create');
      } else if (path.endsWith('/fixed-assets'))
        need('/master-entry/asset', read ? 'view' : 'edit');
      else deny();
    } else if (path.startsWith('business/expenses')) {
      if (p.scope !== 'company' || ctx.branchView?.companyWide === false) deny();
      need(
        '/payment-vouchers',
        read || b.action === 'download'
          ? 'view'
          : b.action === 'create' || b.action === 'preset'
            ? 'create'
            : b.action === 'cancel' || b.action === 'archive-preset'
              ? 'cancel'
              : 'edit',
      );
      need('/calendar');
    } else if (path.startsWith('operations/calendar')) {
      need('/calendar', action);
      if (op || id === 'worker') deny();
      if (!read && action === 'cancel' && !b.id) deny();
      if (!financial && (id === 'accounts' || b.billId || b.accountId)) deny();
      if (b.id) {
        const storedKind = await get('calendar', value(b.id));
        if (!financial && ['bill', 'payable'].includes(storedKind)) deny();
        if (action === 'cancel') need('/calendar', 'edit');
      }
      if (p.scope === 'assigned' && !read && b.assigneeId !== ctx.userId) deny();
      if (read && !id) family = 'calendar';
    } else if (path === 'operations/diagnostics' && read) need('/ticketing/developer-hub');
    else if (path.startsWith('operations/exceptions'))
      need('/exceptions', last === 'export' ? 'print' : action);
    else if (path === 'finance/cheques' || path === 'finance/cheques/search')
      need('/cheque-' + value(b.kind), last === 'search' ? 'view' : 'create');
    else if (path.startsWith('assets/register')) need('/master-entry/asset', action);
    else if (path === 'integrations/portal-settings/branding') {
      if (read && q.document !== 'settings') shared();
      else need('/settings#branding', read ? 'view' : 'edit');
    } else if (path === 'integrations/portal-settings')
      need('/settings#myinvois', read ? 'view' : 'edit');
    else if (path.startsWith('integrations/bsp')) {
      if (path.endsWith('/settings')) need('/settings#bsplink', read ? 'view' : 'edit');
      else need('/airline-review', action);
    } else if (path === 'departments' && read) shared();
    else if (path.startsWith('workspace-events')) need('/user-access/events', action);
    else if (path === 'roles' || path === 'permissions') {
      if (!read) deny();
      any('/user-access/roles', '/user-access/accessibility', '/user-access/register');
    } else if (path === 'users' || path.startsWith('users/') || path.startsWith('invitations')) {
      if (path.includes('section')) deny();
      if (read) any('/user-access/register', '/user-access/accessibility', '/settings#staff');
      else need('/user-access/register', action);
    } else deny();
    return next.handle().pipe(
      mergeMap(async (output: unknown) => {
        const data = object(output);
        if (restricted && Array.isArray(data.branches))
          data.branches = data.branches.filter((b) => object(b).id === p.branchIds?.[0]);
        if (
          restricted &&
          (path === 'users' ||
            Array.isArray(data.staff) ||
            Array.isArray(data.assignees) ||
            Array.isArray(data.users))
        ) {
          const ids = await this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), (tx) =>
            tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT platform.branch_colleagues() AS id`),
          );
          const permitted = new Set(ids.map((o) => o.id));
          for (const k of path === 'users' ? ['items'] : ['staff', 'users', 'assignees']) {
            const list = data[k];
            if (Array.isArray(list)) {
              const filtered = list.filter((item) =>
                permitted.has(value(object(item).userId ?? object(item).id)),
              );
              data[k] = filtered;
              if (path === 'users' && 'total' in data) data.total = filtered.length;
            }
          }
        }
        if (id === 'direct' && read && Array.isArray(data.kinds)) {
          data.kinds = data.kinds.filter((k) => {
            const page = workflow(value(k)) || invoice(value(k));
            return can(page, 'create') && can(page, 'post');
          });
          if (!can('/hotel-invoices') && !can('/incentive-invoices')) delete data.accounts;
        }
        if (path.endsWith('/financial-statements')) {
          if (!can('/balance-sheet')) data.position = [];
          if (!can('/cash-flow')) {
            data.cashAccounts = [];
            data.exceptions = [];
          }
          for (const period of [object(data.current), object(data.comparative)]) {
            if (!can('/balance-sheet')) {
              period.hasPositionHistory = false;
              // Keep exact zero for the shared reconciliation check. Withhold all other values.
              if (!/^0(?:\.0+)?$/.test(value(period.positionDifference)))
                period.positionDifference = null;
            }
            if (!can('/cash-flow')) {
              period.hasCashHistory = false;
              period.movements = {};
              for (const key of [
                'cashOpening',
                'cashClosing',
                'cashDifference',
                'cashPositionClosing',
                'unclassifiedCount',
                'negativeCash',
              ])
                period[key] = null;
              if (!/^0(?:\.0+)?$/.test(value(period.cashPositionDifference)))
                period.cashPositionDifference = null;
            }
          }
        }
        if (
          path.startsWith('travel/ticketing/documents/') &&
          !p.privateFields.includes('customerBalance')
        ) {
          delete data.saleItem;
        }
        if (data.receiptEdit) {
          const info = object(data.receiptEdit);
          if (!p.privateFields.includes('cost') || !p.privateFields.includes('customerBalance')) {
            delete data.receiptEdit;
          } else {
            if (!can('/ticketing', 'edit') || !can('/ticketing', 'post')) {
              info.canEdit = false;
              info.canPostChange = false;
            }
            if (!can('/ticketing/new-receipt')) {
              delete info.payments;
              delete data.collectionPlan;
              delete data.originalCollectionPlan;
              if (Array.isArray(info.changes)) {
                for (const change of info.changes) {
                  const item = object(change);
                  if (Array.isArray(item.fields))
                    item.fields = item.fields.filter((f) => object(f).label !== 'Payment');
                }
              }
            }
            if (
              !can('/ticketing/new-receipt') ||
              !can('/ticketing/new-receipt', 'create') ||
              !can('/ticketing/new-receipt', 'edit') ||
              !can('/ticketing/new-receipt', 'post')
            )
              info.canAdjustCollection = false;
          }
        }
        if (path.startsWith('travel/ticketing/collection-sources') && !can('/ticketing')) {
          data.canOpenSource = false;
          if (Array.isArray(data.items))
            for (const item of data.items) object(item).canOpenSource = false;
        }
        if (path.endsWith('/lookups')) {
          if (!can('/master-entry/account', 'edit')) delete data.partyControls;
          if (!can('/master-entry/source') && !can('/master-entry/supplier'))
            delete data.supplierSources;
          if (
            !can('/master-entry/source') &&
            !can('/master-entry/supplier') &&
            !can('/payment-vouchers/supplier')
          )
            delete data.supplierAccount;
          if (
            !can('/master-entry/account') &&
            !can('/ticketing') &&
            !can('/ticketing/new-receipt') &&
            !can('/payment-vouchers/supplier') &&
            !can('/ticketing/refund')
          )
            data.accounts = [];
          for (const k of ['parties', 'customers', 'suppliers']) {
            const arr = data[k];
            if (Array.isArray(arr))
              data[k] = arr.filter((v) => {
                const kind = value(object(v).kind);
                if (!can(party(kind)) && !(kind === 'supplier' && can('/master-entry/source')))
                  delete object(v).control;
                return (
                  can(party(kind)) ||
                  (kind === 'supplier'
                    ? can('/master-entry/source') ||
                      can('/payment-vouchers/supplier') ||
                      can('/source-statement') ||
                      can('/ticketing', 'create')
                    : can('/ticketing') ||
                      can('/ticketing/new-receipt') ||
                      can('/ticketing/refund') ||
                      can('/agent-statement') ||
                      can('/quotations') ||
                      can('/tax-invoices'))
                );
              });
          }
        }
        if (family === 'calendar' && !financial) {
          data.bills = [];
          data.selectedBill = null;
          data.canLinkBill = false;
          data.canLinkAccount = false;
          data.financialVersion = null;
          if (Array.isArray(data.items))
            data.items = data.items.filter(
              (x) => !['bill', 'payable'].includes(value(object(x).kind)),
            );
        }
        if (family && Array.isArray(data.items)) {
          const items = data.items;
          const keyOf = (v: unknown) => value(object(v).id) || value(object(v).workflowId);
          const keys =
            p.scope === 'company' || p.scope === 'branch'
              ? undefined
              : await this.keys(ctx, family, items.map(keyOf));
          const rows = items.filter((v) => {
            const key = keys?.get(keyOf(v));
            if (keys && (!key || !visible(key, p))) return false;
            if (family === 'ticket')
              return can(ticket(value(object(v).kind) || (key?.kind ?? 'sale')));
            if (family === 'workflow' && !q.voucherKind && can('/approvals'))
              return can(workflow(value(object(v).voucherKind) || 'journal'));
            return true;
          });
          data.items = rows;
          if (keys || rows.length !== items.length) {
            if ('total' in data) data.total = rows.length;
            if ('savedOutsideFilters' in data) data.savedOutsideFilters = null;
            delete data.snapshot;
          }
        }
        return stripSensitive(
          Array.isArray(output) || typeof output !== 'object' || output === null ? output : data,
          p,
        );
      }),
    );
  }
}
