import type { Exchange } from './seri-actions';
export interface Chat {
  id: string;
  title: string;
  updated: string;
  pinned: boolean;
  archived: boolean;
  turns: Exchange[];
}
export type ChatGroup = 'Pinned' | 'Today' | 'Yesterday' | 'Previous 7 days' | 'Older' | 'Archived';
const order: ChatGroup[] = ['Pinned', 'Today', 'Yesterday', 'Previous 7 days', 'Older', 'Archived'];
export const normalizeTitle = (name: string) =>
  Array.from(
    name
      .normalize('NFKC')
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim(),
  )
    .slice(0, 72)
    .join('');
export function titleOf(first: Exchange) {
  // Never display a raw phone, email, pasted reference or credential in an automatic title.
  const safe = first.report ?? first.question;
  if (/\d{4}|[@:/=]|\b(?:pin|otp|password|secret|token|key|passport|salary|email)\b/i.test(safe))
    return 'Private conversation';
  return normalizeTitle(safe.replace(/[?!।.]+$/u, '')) || 'Conversation';
}
const searchable = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
export function groups(
  chats: Chat[],
  zone: string,
  filter = '',
  archived = false,
  now = new Date(),
) {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const calendarDay = (d: Date) => {
    const fields = day.formatToParts(d);
    const date = ['year', 'month', 'day']
      .map((k) => fields.find((p) => p.type === k)?.value)
      .join('-');
    return Date.parse(date + 'T00:00:00Z') / 86400000;
  };
  const today = calendarDay(now),
    q = searchable(filter);
  const byDate = new Map<ChatGroup, Chat[]>();
  for (const row of [...chats].sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))) {
    if (row.archived !== archived) continue;
    if (
      q &&
      !searchable(row.title).includes(q) &&
      !row.turns.some((v) => searchable(v.question + ' ' + v.answer).includes(q))
    )
      continue;
    const age = today - calendarDay(new Date(row.updated));
    const group: ChatGroup = archived
      ? 'Archived'
      : row.pinned
        ? 'Pinned'
        : age <= 0
          ? 'Today'
          : age === 1
            ? 'Yesterday'
            : age <= 7
              ? 'Previous 7 days'
              : 'Older';
    const list = byDate.get(group) ?? [];
    list.push(row);
    byDate.set(group, list);
  }
  return order.flatMap((group) => {
    const rows = byDate.get(group);
    return rows ? [{ group, rows }] : [];
  });
}
export function changeChat(
  chats: Chat[],
  id: string,
  change: 'pin' | 'archive' | 'delete' | { title: string },
) {
  if (change === 'delete') return chats.filter((r) => r.id !== id);
  return chats.map((r) => {
    if (r.id !== id) return r;
    if (change === 'pin') return { ...r, pinned: !r.pinned };
    if (change === 'archive') return { ...r, archived: !r.archived };
    const title = normalizeTitle(change.title);
    return title ? { ...r, title } : r;
  });
}
