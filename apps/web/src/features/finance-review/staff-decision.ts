import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import type {
  ApprovalMode,
  ApprovalMember,
  PaymentApprovalRule,
  PaymentApprovalSettings,
  StaffDecision,
  ApprovalTemplate,
} from '@erp/contracts';
import { exact } from '@/shared/format';
export type Kind = PaymentApprovalRule['kind'];
export type Labels = Record<Kind, string>;
type Restriction = NonNullable<PaymentApprovalRule['restrictions']>[number];
export const match = (
  member: ApprovalMember,
  branch: string,
  rule: Pick<Restriction, 'target' | 'targetId'>,
) =>
  rule.target === 'staff'
    ? member.id === rule.targetId
    : rule.target === 'role'
      ? member.roles.includes(rule.targetId)
      : branch === rule.targetId;

const independentDefault = (k: Kind) => k === 'refund' || k === 'supplier_correction';
export const validAmount = (s: string) => /^(0|[1-9][0-9]{0,15})(\.[0-9]{1,4})?$/.test(s);
export const validCap = (s: string) => validAmount(s) && /[1-9]/.test(s);
export const personal = (rule: PaymentApprovalRule, id: string) =>
  rule.staffRules?.find((x) => x.staffId === id)?.decision;
export const spent = (policy: PaymentApprovalSettings, id: string, kind: Kind) =>
  policy.usage?.find((x) => x.staffId === id && x.kind === kind)?.amount ?? '0';
export function assignRule(r: PaymentApprovalRule, id: string, decision?: StaffDecision) {
  const rows = (r.staffRules ?? []).filter((x) => x.staffId !== id);
  if (decision) rows.push({ staffId: id, decision });
  return { ...r, staffRules: rows.length ? rows : undefined };
}
export function applyTemplate(
  rules: PaymentApprovalRule[],
  member: ApprovalMember,
  tpl: ApprovalTemplate,
) {
  return rules.map((r) =>
    member.direct.includes(r.kind) && member.submit.includes(r.kind)
      ? assignRule(r, member.id, tpl.decisions[r.kind])
      : r,
  );
}
function gate(
  policy: PaymentApprovalSettings,
  member: ApprovalMember,
  branch: string,
  rule: PaymentApprovalRule,
  mode: ApprovalMode,
) {
  const k = rule.kind;
  if (mode === 'standard' && member.offDirect?.includes(k)) return 'Direct';
  if (!member.submit.includes(k)) return 'No access';
  if (mode === 'standard')
    return (member.offDirect ?? member.direct).includes(k) ? 'Direct' : 'Draft only';
  if (independentDefault(k) && mode === 'strict') return 'Mandatory review';
  if (!member.direct.includes(k) || mode === 'strict') return 'Review';
  const owner = policy.ownership;
  const saved =
    !independentDefault(k) && owner?.configured && k in owner.policy
      ? owner.policy[k as keyof typeof owner.policy][member.id === owner.userId ? 'owner' : 'staff']
      : undefined;
  const decision: StaffDecision = personal(rule, member.id) ??
    saved ?? {
      mode: ['sale', 'receipt', 'receive', 'advance', 'apply', 'ancillary', 'reissue'].includes(k)
        ? 'direct'
        : 'review',
    };
  if (decision.mode === 'review') return 'Review';
  if (decision.mode === 'limit' && !validCap(decision.limit)) return 'Check limit';
  let cap = decision.mode === 'limit' ? decimal(decision.limit) : null;
  if (decision.dailyLimit !== undefined) {
    if (!validCap(decision.dailyLimit)) return 'Check limit';
    const available = decimal(decision.dailyLimit).minus(decimal(spent(policy, member.id, k)));
    if (available.lte(0)) return 'Daily limit reached';
    if (!cap || available.lt(cap)) cap = available;
  }
  for (const x of rule.restrictions ?? []) {
    if (!match(member, branch, x) && !(x.target === 'branch' && !branch)) continue;
    if (x.limit === null) return 'Review';
    if (!validCap(x.limit)) return 'Check limit';
    if (!cap || decimal(x.limit).lt(cap)) cap = decimal(x.limit);
  }
  return cap ?? 'Direct';
}
export function resolveApproval(
  policy: PaymentApprovalSettings,
  member: ApprovalMember,
  branch: string,
  rule: PaymentApprovalRule,
  mode: ApprovalMode,
) {
  const result = gate(policy, member, branch, rule, mode);
  return typeof result === 'string'
    ? result
    : 'Review above ' + policy.currency + ' ' + exact(result.toFixed());
}
export function simulate(
  policy: PaymentApprovalSettings,
  member: ApprovalMember,
  branch: string,
  rule: PaymentApprovalRule,
  value: string,
) {
  const g = gate(policy, member, branch, rule, 'custom');
  if (typeof g === 'string' && ['No access', 'Check limit'].includes(g)) return g;
  if (!validAmount(value) || (!/[1-9]/.test(value) && rule.kind !== 'reissue'))
    return 'Enter a valid amount';
  const amount = decimal(value);
  if (g === 'Direct' || (typeof g !== 'string' && amount.lte(g)))
    return 'Direct · within authority';
  if (!branch && rule.assignment?.target === 'branch') return 'Choose a branch to see the reviewer';
  const reviewer = (id: string | null) =>
    policy.staff.find(
      (s) =>
        s.id === id &&
        id !== member.id &&
        (rule.kind === 'supplier_bill'
          ? s.bill
          : ['payment', 'contra', 'journal', 'receive'].includes(rule.kind)
            ? s.journal
            : s.ticket),
    );
  const candidate =
    rule.assignment && match(member, branch, rule.assignment)
      ? rule.assignment.reviewerId
      : rule.primaryId;
  const first = reviewer(candidate) ?? reviewer(rule.fallbackId);
  const prefix = g === 'Daily limit reached' ? 'Daily limit reached · ' : '';
  if (!first) return prefix + 'Review required · assign an independent reviewer';
  const names = [first.name];
  if (rule.secondId) {
    if (!rule.secondFrom || !validCap(rule.secondFrom)) return 'Check second approval threshold';
    if (amount.gte(decimal(rule.secondFrom))) {
      const second = reviewer(rule.secondId);
      if (!second || second.id === first.id)
        return 'Review required · assign an independent second reviewer';
      names.push(second.name);
    }
  }
  const backup = reviewer(rule.fallbackId);
  return (
    prefix +
    'Review required · ' +
    names.join(' → ') +
    (backup && backup.id !== first.id ? ' · Backup ' + backup.name : '') +
    (rule.emailEnabled ? ' · Email + inbox' : ' · Inbox')
  );
}
