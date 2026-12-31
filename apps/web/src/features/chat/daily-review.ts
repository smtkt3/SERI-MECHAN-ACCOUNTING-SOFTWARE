import { normalizeAsk } from '../../shared/dialogue';
export const dailyAsk = (q: string) =>
  /^(?:what should i (?:do|focus on|check)(?: today| next)?|todays priorities|daily priorities|what needs attention|apa perlu disemak|আজ কি করব)$/.test(
    normalizeAsk(q),
  );
export function prioritiesFor(alerts: string[], cash: boolean, receipts: boolean) {
  const unresolved = alerts.some((v) => /partial|unavailable|undated|reconcil|unverified/i.test(v));
  if (unresolved) return ['Financial overview'];
  const choices = [];
  if (cash && alerts.some((v) => v.startsWith('Supplier'))) choices.push('Cash coverage');
  if (alerts.some((v) => /overdue|due today/i.test(v))) choices.push('Overdue');
  if (receipts) choices.push('Receipt review today');
  choices.push('Sales forecast');
  return choices.slice(0, 3);
}
