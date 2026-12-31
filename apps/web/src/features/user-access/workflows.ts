import type { RoleDto, WorkspaceWorkflow } from '@erp/contracts';

type AccessAction = 'view' | 'create' | 'update' | 'cancel' | 'backdate';
interface Workflow {
  title: string;
  permissions: Partial<Record<AccessAction, readonly string[]>>;
}

const ledger = ['accounting.ledger.read'];
const journalWrite = ['accounting.journal.create'];
const travelRead = ['travel.ticketing.read'];
const travelWrite = ['travel.ticketing.draft'];
const masterRead = ['travel.master.read'];
const masterWrite = ['travel.master.manage'];
const statement = ['travel.reporting.read'];
const accessRead = ['identity.user.read', 'identity.role.read', 'identity.permission.read'];
const accessManage = ['identity.role.assign'];
const invitationRead = ['identity.invitation.read'];
const journal = {
  view: ledger,
  create: journalWrite,
  update: journalWrite,
  cancel: ledger,
  backdate: ['accounting.journal.backdate'],
};
const master = { view: masterRead, create: masterWrite, update: masterWrite };
const cheque = { view: ledger, create: journalWrite };
const invoice = { view: ['travel.ticketing.cost'], create: travelWrite, update: travelWrite };
const reports = { view: ledger };

export const workflows: Record<WorkspaceWorkflow, Workflow> = {
  account: {
    title: 'Account',
    permissions: {
      view: ['accounting.account.read'],
      create: ['accounting.account.create'],
      update: ['accounting.account.update'],
    },
  },
  agent: { title: 'Agent Management', permissions: { ...master, cancel: masterWrite } },
  'agent-statement': { title: 'Agent Statement', permissions: { view: statement } },
  asset: {
    title: 'Asset Info',
    permissions: { ...cheque, update: journalWrite, cancel: journalWrite },
  },
  'balance-sheet': { title: 'Balance Sheet', permissions: reports },
  carrier: { title: 'Carriers Info', permissions: { ...master, cancel: masterWrite } },
  'cash-book': { title: 'Cash Book', permissions: reports },
  'cash-flow': { title: 'Cash Flow', permissions: reports },
  'cash-customer': { title: 'Cash Customer', permissions: { view: statement } },
  'cheque-deposit': { title: 'Cheque Deposit', permissions: cheque },
  'cheque-payment': { title: 'Cheque Payment', permissions: cheque },
  'cheque-receive': { title: 'Cheque Receive', permissions: cheque },
  compare: { title: 'Ticket Compare', permissions: { view: ['travel.ticketing.cost'] } },
  contra: { title: 'Contra Voucher', permissions: journal },
  customer: { title: 'Customer Info', permissions: { ...master, cancel: masterWrite } },
  events: {
    title: 'Events',
    permissions: {
      view: ['identity.permission.read'],
      create: ['identity.permission.read', ...accessManage],
      update: ['identity.permission.read', ...accessManage],
    },
  },
  'fiscal-year': {
    title: 'Fiscal Year',
    permissions: {
      view: ['accounting.financial_year.read'],
      create: ['accounting.financial_year.manage'],
    },
  },
  dashboard: { title: 'Dashboard', permissions: { view: [] } },
  hotel: { title: 'Hotel Info', permissions: { ...master, cancel: masterWrite } },
  'hotel-invoice': { title: 'Hotel Invoice', permissions: invoice },
  'incentive-invoice': { title: 'Incentive Invoice', permissions: invoice },
  'profit-loss': { title: 'Income & Expense', permissions: reports },
  journal: { title: 'Journal Voucher', permissions: journal },
  payment: { title: 'Payment Voucher', permissions: journal },
  quotation: { title: 'Quotation', permissions: invoice },
  receipt: {
    title: 'Receipt',
    permissions: {
      view: travelRead,
      create: travelWrite,
      update: travelWrite,
      cancel: travelWrite,
    },
  },
  'receipt-voucher': {
    title: 'Receive Voucher',
    permissions: {
      view: travelRead,
      create: ['travel.ticketing.collect'],
      update: ['travel.ticketing.collect'],
    },
  },
  'receipts-payments': { title: 'Receipts and Payments', permissions: reports },
  receive: { title: 'Receive Voucher', permissions: journal },
  refund: {
    title: 'Refund',
    permissions: {
      view: ['travel.ticketing.cost'],
      create: travelWrite,
      update: travelWrite,
      cancel: travelWrite,
    },
  },
  'refund-compare': { title: 'Refund Compare', permissions: { view: ['travel.ticketing.cost'] } },
  register: {
    title: 'Register',
    permissions: {
      view: ['identity.role.read', ...invitationRead],
      create: ['identity.user.invite'],
      cancel: ['identity.invitation.cancel'],
    },
  },
  route: { title: 'Route Info', permissions: { ...master, cancel: masterWrite } },
  sector: { title: 'Sectors Info', permissions: { ...master, cancel: masterWrite } },
  supplier: { title: 'Supplier Info', permissions: { ...master, cancel: masterWrite } },
  source: { title: 'Sources Info', permissions: { ...master, cancel: masterWrite } },
  'source-statement': { title: 'Source Statement', permissions: reports },
  'tax-invoice': { title: 'Tax Invoice', permissions: invoice },
  accessibility: {
    title: 'Accessibility',
    permissions: { view: accessRead, create: accessManage, cancel: accessManage },
  },
  'general-statement': { title: 'General Statement', permissions: reports },
  setting: {
    title: 'Report Settings',
    permissions: {
      view: ['accounting.configuration.read'],
      update: ['accounting.posting_config.manage'],
    },
  },
  'trial-balance': { title: 'Trial Balance', permissions: reports },
};

export const actions = [
  ['view', 'View'],
  ['create', 'Create'],
  ['update', 'Edit'],
  ['cancel', 'Cancel or deactivate'],
  ['backdate', 'Backdate'],
] as const satisfies readonly (readonly [AccessAction, string])[];

export function delegableCompanyRoles(
  roles: readonly RoleDto[] | undefined,
  permissions: readonly string[],
) {
  return (roles ?? []).filter(
    (role) =>
      role.scopeLevel === 'company' &&
      role.status === 'active' &&
      role.permissions.every((code) => permissions.includes(code)),
  );
}
