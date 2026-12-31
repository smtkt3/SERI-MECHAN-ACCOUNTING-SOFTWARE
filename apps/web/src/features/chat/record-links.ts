import { transactionLabel } from '@erp/contracts';
// Only share a recognised workspace destination. No host, company, query,
// customer, amount, or session material is copied from the address bar.
const labels: Record<string, string> = {
  '/ticketing': 'Receipt',
  '/ticketing/refund': transactionLabel('refund'),
  '/ticketing/receipt-vouchers': transactionLabel('receive'),
  '/payment-vouchers': transactionLabel('payment'),
  '/payment-vouchers/supplier': transactionLabel('supplier_payment'),
  '/receive-vouchers': transactionLabel('receive'),
  '/contra-vouchers': transactionLabel('contra'),
  '/journals': transactionLabel('journal'),
  '/posted': 'Posted journal',
  '/ticket-dashboard': 'Ticket statement',
  '/cash-flow': 'Cash flow',
  '/cash-book': 'Cash book',
  '/balance-sheet': 'Balance sheet',
  '/profit-loss': 'Income & expense',
  '/trial-balance': 'Trial balance',
  '/ledger': 'General ledger',
  '/agent-statement': 'Agent statement',
  '/source-statement': 'Source statement',
  '/cash-customer': 'Customers',
  '/receipts-and-payments': 'Receipts and payments',
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function recordRef(path: string) {
  if (path.startsWith('/calendar?entry=') && uuid.test(path.slice(16)))
    return { path, label: 'Calendar entry', focus: path.slice(16) };
  const end = path.slice(path.lastIndexOf('/') + 1);
  const area = uuid.test(end) ? path.slice(0, path.lastIndexOf('/')) : path;
  const label = labels[area];
  return label && path.startsWith('/') ? { path, label, focus: '' } : undefined;
}
export const messageLink = (path: string) => 'Workspace link · ' + path;
export function readLink(message: string) {
  const prefix = messageLink('');
  return message.startsWith(prefix) ? recordRef(message.slice(prefix.length)) : undefined;
}
