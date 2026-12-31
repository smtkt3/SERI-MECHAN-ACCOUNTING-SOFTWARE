import {
  allowsSection,
  journalDraftLineSchema,
  type JournalDraft,
  type LedgerManagementReport,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { Capabilities } from '@/entities/workspace';
import { groupedDigits } from '@/shared/format';
import { balances } from '@/features/banking/balances';

type Line = JournalDraft['lines'][number];

export function canPreviewContra({
  permissions,
  sectionAccess: access,
}: Pick<Capabilities, 'permissions' | 'sectionAccess'>) {
  return (
    permissions.includes('accounting.account.read') &&
    permissions.includes('accounting.ledger.read') &&
    allowsSection(access, '/cash-book') &&
    (!access || (access.scope !== 'own' && access.privateFields.includes('bankBalance')))
  );
}

function money(value: string) {
  return parseFinancialDecimal(value, {
    name: 'Transfer balance',
    precision: 80,
    scale: 4,
    maxIntegerDigits: 76,
    allowNegative: true,
    allowZero: true,
  });
}
export function transferAmount(value: string) {
  const amount = money(value);
  return groupedDigits(amount.toFixed(amount.decimalPlaces() > 2 ? 4 : 2));
}

export function previewContra(
  report: LedgerManagementReport,
  date: string,
  currency: string,
  lines: JournalDraft['lines'],
  entry: { accountId: string; debit: string; credit: string },
) {
  if (report.from !== date || report.to !== date || report.baseCurrency !== currency) return;
  try {
    if (!balances(report)) return;
    const current = new Map(report.groups.map((group) => [group.accountId, group.closing]));
    if (current.size !== report.groups.length) return;
    function apply(line: Line) {
      const before = current.get(line.accountId);
      if (before === undefined || line.currency !== currency || line.classification !== 'asset')
        return;
      const next =
        line.direction === 'debit'
          ? money(before).plus(line.amount)
          : money(before).minus(line.amount);
      current.set(line.accountId, next.toFixed());
      return { before: transferAmount(before), after: transferAmount(next.toFixed()) };
    }
    const steps = lines.map(apply);
    const available = current.get(entry.accountId);
    const active = (v: string) => v !== '' && !/^0(?:\.0{1,4})?$/.test(v);
    const debit = active(entry.debit.trim()),
      credit = active(entry.credit.trim());
    const proposal = journalDraftLineSchema.safeParse({
      accountId: entry.accountId,
      direction: debit ? 'debit' : 'credit',
      amount: (debit ? entry.debit : entry.credit).trim(),
      currency,
      classification: 'asset',
    });
    const after =
      debit !== credit &&
      proposal.success &&
      !lines.some(
        (line) => line.accountId === entry.accountId && line.direction !== proposal.data.direction,
      )
        ? apply(proposal.data)?.after
        : undefined;
    return {
      steps,
      before: available === undefined ? undefined : transferAmount(available),
      after,
    };
  } catch {
    // A malformed or over-range report must never present an invented zero balance.
    return;
  }
}
