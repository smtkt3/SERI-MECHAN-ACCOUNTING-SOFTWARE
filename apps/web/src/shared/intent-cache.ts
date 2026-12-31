import { turnSchema, options, type Turn } from './seri-conversation';
// One short-lived cache per mounted assistant. Never retain accounting results or free text.
export class IntentCache {
  private readonly recent = new Map<string, { topic: string; until: number }>();
  private key(turn: Turn, owner: boolean) {
    const parsed = turnSchema.safeParse(turn);
    if (!parsed.success || (parsed.data.previous && !options(owner).includes(parsed.data.previous)))
      return;
    return JSON.stringify([owner, parsed.data.previous ?? '', parsed.data.words]);
  }
  get(turn: Turn, owner = false, now = Date.now()) {
    const key = this.key(turn, owner);
    if (!key) return;
    const row = this.recent.get(key);
    if (!row || now >= row.until) {
      this.recent.delete(key);
      return;
    }
    return row.topic;
  }
  save(turn: Turn, topic: string, owner = false, now = Date.now()) {
    const key = this.key(turn, owner);
    if (!key || !options(owner).includes(topic) || topic === 'unclear') return;
    this.recent.delete(key);
    if (this.recent.size >= 32) this.recent.delete(this.recent.keys().next().value ?? '');
    this.recent.set(key, { topic, until: now + 180000 });
  }
  clear() {
    this.recent.clear();
  }
}
