import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { journalDraftLineSchema } from '@erp/contracts';

export interface ReceivingPart {
  accountId: string;
  amount: string;
  description?: string | undefined;
}
export function distributeReceipt(
  total: string,
  first: string,
  others: readonly ReceivingPart[],
  paying = false,
) {
  const side = paying ? 'funding' : 'receiving';
  let remaining = decimal(total);
  const used = new Set([first]);
  for (const part of others) {
    if (!part.accountId) return { issue: 'Choose a ' + side + ' account for every split.' };
    if (used.has(part.accountId)) return { issue: 'Use each ' + side + ' account once.' };
    used.add(part.accountId);
    if (
      !journalDraftLineSchema.shape.amount.safeParse(part.amount).success ||
      decimal(part.amount).decimalPlaces() > 2
    )
      return { issue: 'Enter a positive split amount with up to two decimal places.' };
    remaining = remaining.minus(part.amount);
  }
  if (!remaining.gt(0))
    return { issue: 'Leave a positive amount for the first ' + side + ' account.' };
  return {
    first: remaining.toFixed(),
    parts: [{ accountId: first, amount: remaining.toFixed() }, ...others],
  };
}

export function allocationPreview(due: string | undefined, received: string, allocated: string) {
  if (due === undefined) return {};
  const outstanding = decimal(due),
    tender = decimal(received);
  const planned = decimal(allocated);
  const matched = planned.lt(tender) ? planned : tender;
  const applied = matched.gt(outstanding) ? outstanding : matched;
  return {
    applied: applied.toFixed(4),
    remaining: outstanding.minus(applied).toFixed(4),
    excess: tender.gt(outstanding) ? tender.minus(outstanding).toFixed(4) : undefined,
  };
}

// Respect the open items returned by the scoped server. Never assign the remainder to another party.
export function allocateInOrder(
  items: readonly { id: string; remaining: string }[],
  amount: string,
) {
  let remaining = decimal(amount);
  const allocations: { itemId: string; amount: string }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (allocations.length >= 60 || !remaining.gt(0)) break;
    const due = decimal(item.remaining);
    if (!due.gt(0) || seen.has(item.id)) continue;
    seen.add(item.id);
    const applied = due.lte(remaining) ? due : remaining;
    allocations.push({ itemId: item.id, amount: applied.toFixed(4) });
    remaining = remaining.minus(applied);
  }
  return allocations;
}
