import { normalizeAsk, windowOf, blocked } from '../../shared/dialogue';
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export function taskDraft(raw: string, today: string) {
  const text =
    /^(?:please )?(?:remind me(?: to)?|(?:add|create|schedule|prepare)(?: a)? (?:calendar )?(?:reminder|task)(?: to| for)?|ingatkan saya)\s+(.+)$/i.exec(
      raw.trim(),
    )?.[1];
  if (!text || text.length > 150) return;
  const date = new Date(today + 'T00:00:00Z');
  const match =
    /(?:^|\s)(?:on |for )?(today|tomorrow|esok|আগামীকাল|(?:next )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b/i.exec(
      text.replace(/আগামীকাল/g, 'tomorrow'),
    );
  const cleaned = text.replace(/আগামীকাল/g, 'tomorrow');
  if (!match?.[1]) return { missing: true } as const;
  const title = (cleaned.slice(0, match.index) + ' ' + cleaned.slice(match.index + match[0].length))
    .replace(/^[,\s]+|[,\s?.]+$/g, '')
    .replace(/^(?:to |for )/i, '')
    .trim();
  if (
    !title ||
    /\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|yesterday|at \d|am|pm)\b|\d{1,2}[:/-]\d{1,2}/i.test(
      title,
    )
  )
    return { missing: true } as const;
  const word = match[1].toLowerCase().replace('next ', '');
  const next = days.indexOf(word);
  const offset = word === 'today' ? 0 : next < 0 ? 1 : (next - date.getUTCDay() + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + offset);
  return { missing: false, title, date: date.toISOString().slice(0, 10) } as const;
}
export function prepared(text: string, admin = false) {
  const q = normalizeAsk(text);
  if (blocked(q)) return;
  if (
    /^(?:(?:prepare|draft|create|make|give me|show) (?:a |the )?)?(?:management|business|daily management|executive|morning) (?:brief|summary|report|briefing)$/.test(
      q,
    )
  )
    return admin ? 'Subscription health' : 'Management summary';
  if (admin) return;
  const p = windowOf(q);
  if (p === 'ambiguous') return;
  if (
    /^(?:prepare|create|compare|show|draft|make|run) (?:(?:the|a|this months|last months) )?(?:profit(?: and loss)?|income|expenses?|revenue|p&l)(?: report| statement| change)?(?: for)?(?: today| yesterday| this month| last month)?$/.test(
      q,
    )
  )
    return (
      'Profit and expenses ' + (p ?? (q.includes('last months') ? 'last month' : 'this month'))
    );
  return undefined;
}
