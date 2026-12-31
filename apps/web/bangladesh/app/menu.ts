import { accessSections } from '@erp/contracts';
import { directories, isDirectory } from './edition';
import { taxGroup, type Item } from './routes';
const aliases: Record<string, string> = {
  '/': 'overview',
  '/ticketing': 'receipt',
  '/ticketing/new-receipt': 'receipt-voucher',
  '/master-entry/customer': 'direct',
  '/payment-vouchers/supplier': 'supplier-payments',
  '/user-access/accessibility': 'permissions',
  '/settings#myinvois': 'tax-profile',
  '/settings#payroll': 'payroll-settings',
};
export const taxPages = {
  'tax-profile': 'Tax profile',
  'tax-rules': 'Tax treatments',
  'tax-invoices': 'VAT invoice · 6.3',
  'vat-purchases': 'Purchase register',
  'vat-sales': 'Sales register',
  'vat-notes': 'Credit & debit notes',
  withholding: 'Withholding · VDS & TDS',
  'vat-return': 'VAT return · 9.1',
} as const;
// Reuse the workspace catalogue for discovery only. Preview actions confer no access.
const shared: Item[] = accessSections.map(({ path, title, group, actions }) => {
  const id = aliases[path] ?? path.split(/[/#]/).at(-1) ?? '';
  return { id, title: isDirectory(id) ? directories[id] : title, group, actions };
});
// Chat is the floating workspace control, not a standalone register.
const standard = shared.filter((item) => item.id !== 'chat' && !Object.hasOwn(taxPages, item.id));
const regional: Item[] = Object.entries(taxPages).map(([id, title]) => ({
  id,
  title,
  group: taxGroup,
  actions: shared.find((item) => item.id === id)?.actions ?? ['view', 'create', 'edit', 'print'],
}));
export const menu: Item[] = [
  ...standard.slice(0, 1),
  { id: 'tickets', title: 'Ticket summary', group: 'Workspace', actions: ['view', 'print'] },
  { id: 'due', title: 'Due list', group: 'Workspace', actions: ['view', 'print'] },
  ...standard.slice(1),
  ...regional,
];
export function resolveView(id: unknown): Item {
  return (
    menu.find((page) => page.id === id) ?? {
      id: 'overview',
      title: 'Dashboard',
      group: 'Workspace',
      actions: ['view'],
    }
  );
}
