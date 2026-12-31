import { turnFor } from './seri-conversation';
import { blocked, normalizeAsk } from './dialogue';
export const school = [
  'Sales today',
  'Tickets today',
  'Customers today',
  'Financial overview',
  'Cash sales today',
  'Payment split today',
  'Payables',
  'Receivables',
];
export const ownerSchool = [
  'Subscription health',
  'Subscription trend',
  'Unpaid',
  'Support',
  'Renewals',
  'Top plans',
];
export class SessionAnswers {
  private choices = new Map<string, string>();
  private misses = new Map<string, number>();
  constructor(private readonly admin = false) {}
  private key(q: string) {
    if (blocked(normalizeAsk(q))) return;
    const t = turnFor(q, undefined, this.admin);
    if (
      !t?.words.length ||
      (/^(?:why|yesterday|today|and|how about|what about|compare that|same for|this month|last month)\b/.test(
        t.words.join(' '),
      ) &&
        t.words.length < 4)
    )
      return;
    return t.words.join(' ');
  }
  eligible(q: string) {
    return !!this.key(q);
  }
  learn(q: string, report: string) {
    const k = this.key(q);
    if (!k || !(this.admin ? ownerSchool : school).includes(report)) return false;
    this.choices.set(k, report);
    this.misses.delete(k);
    return true;
  }
  get(q: string) {
    return this.choices.get(this.key(q) ?? '');
  }
  missed(q: string) {
    const key = this.key(q);
    if (!key) return 0;
    const n = (this.misses.get(key) ?? 0) + 1;
    this.misses.set(key, n);
    return n;
  }
  clear() {
    this.choices.clear();
    this.misses.clear();
  }
}
