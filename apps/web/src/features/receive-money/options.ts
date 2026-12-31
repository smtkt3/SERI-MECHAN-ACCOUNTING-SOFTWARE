import { accessSections, allowsPage, type SectionAccess } from '@erp/contracts';

export const ledgerTypes = {
  general: {
    label: 'General receipt',
    classification: '',
    hint: 'Choose the account to credit for each incoming amount.',
  },
  commission: {
    label: 'Commission income',
    classification: 'income',
    hint: 'Use only for new commission. Check the original sale for commission already included.',
  },
  loan: {
    label: 'Loan received',
    classification: 'liability',
    hint: 'Credit the loan liability for the principal received.',
  },
  capital: {
    label: 'Capital contribution',
    classification: 'equity',
    hint: 'Choose the approved contribution account.',
  },
  income: {
    label: 'Other income',
    classification: 'income',
    hint: 'For income that has not already been recognised.',
  },
} as const;
export function ledgerType(value: string | null) {
  return value && Object.hasOwn(ledgerTypes, value)
    ? (value as keyof typeof ledgerTypes)
    : 'general';
}
export const ticketEntry = '/ticketing/new-receipt';
export const ticketHistory = '/ticketing/receipt-vouchers';
export const ledgerEntry = '/receive-vouchers/new';
export const ledgerHistory = '/receive-vouchers';
export function canSettle(
  permissions: readonly string[],
  access: SectionAccess | undefined,
  supplier: boolean,
) {
  const section = supplier ? '/payment-vouchers/supplier' : ticketEntry;
  const item = accessSections.find((s) => s.path === section);
  return (
    !!item &&
    item.requires.every((p) => permissions.includes(p)) &&
    (!supplier || permissions.includes('travel.master.read')) &&
    allowsPage(access, section, 'view') &&
    allowsPage(access, section, 'create')
  );
}
export function partySettlement(base: string, party: string, supplier: boolean) {
  return (
    base +
    (supplier ? '/payment-vouchers/supplier-new?supplierId=' : ticketEntry + '?customerId=') +
    encodeURIComponent(party)
  );
}
export function moneyOptions(
  permissions: readonly string[],
  access: SectionAccess | undefined,
  credits: boolean,
) {
  const has = (...names: string[]) => names.every((p) => permissions.includes(p));
  const can = (path: string, create = false) => {
    const item = accessSections.find((x) => x.path === path);
    return (
      !!item &&
      has(...item.requires) &&
      allowsPage(access, path, 'view') &&
      (!create || allowsPage(access, path, 'create'))
    );
  };
  const types: { key: string; title: string; path: string }[] = [];
  const history: { title: string; path: string }[] = [];
  if (can(ticketEntry, true)) {
    types.push({ key: 'collection', title: 'Receive Payment', path: ticketEntry });
  }
  if (
    credits &&
    can(ticketEntry, true) &&
    has('travel.ticketing.collect', 'accounting.journal.create', 'accounting.journal.post')
  )
    types.push({ key: 'advance', title: 'Receive Advance', path: '/credits' });
  if (can(ledgerHistory, true) && has('accounting.account.read', 'accounting.journal.create'))
    types.push({ key: 'general', title: 'General Receipt', path: ledgerEntry });
  if (can(ticketEntry)) history.push({ title: 'Ticket collections', path: ticketHistory });
  if (can(ledgerHistory)) history.push({ title: 'General receipts', path: ledgerHistory });
  if (credits) history.push({ title: 'Advances', path: '/credits' });
  if (can('/cheque-receive')) history.push({ title: 'Cheques', path: '/cheque-receive' });
  return { types, history };
}
