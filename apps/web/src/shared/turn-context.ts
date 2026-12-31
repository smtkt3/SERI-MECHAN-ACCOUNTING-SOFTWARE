import { blocked, normalizeAsk, windowOf, dialogue, type Plan } from './dialogue';
export const eraseIntent = (s: string) =>
  /^(?:clear (?:chat|history|conversation)|forget (?:that|everything)|start over|new conversation|reset chat|নতুন করে শুরু|mula semula)$/.test(
    normalizeAsk(s),
  );
export function continuity(text: string, history: readonly string[], owner = false): Plan {
  const q = normalizeAsk(text),
    last = history[0];
  if (!last || blocked(q)) return {};
  if (/^(?:again|repeat|refresh|refresh that|same again|check again|আবার|sekali lagi)$/.test(q))
    return { report: last };
  if (/^(?:go back|previous question|before that|আগের প্রশ্ন)$/.test(q))
    return history[1]
      ? { report: history[1] }
      : { message: 'No earlier question in this conversation.' };
  const when = windowOf(q);
  if (when === 'ambiguous') return { message: 'Please choose just one period.' };
  const follow =
    /^(?:(?:and|what about|how about|same for|same thing for|show me|for|now|আর|bagaimana) )?(?:today|yesterday|this month|last month|previous month|month to date|hari ini|semalam|bulan ini|bulan lepas|আজ|গতকাল|এই মাস|গত মাস)$/.test(
      q,
    );
  if (owner) {
    if (follow || /^(what changed|compare that|and growth|why)$/.test(q))
      return when === 'today' || when === 'yesterday'
        ? { message: 'Subscriber trends are monthly. I can compare the latest two months.' }
        : { report: 'Subscription trend' };
    return {};
  }
  if (follow && when) {
    if (last.startsWith('Receipt review')) return { report: 'Receipt review ' + when };
    const rank = /^Top (agents|airlines|staff|customers|routes|branches)/.exec(last)?.[0];
    if (rank) return { report: rank + ' ' + when };
    const name = last.startsWith('Profit and expenses')
      ? 'Profit and expenses'
      : dialogue(last).report?.split(' ')[0];
    if (name && ['Tickets', 'Sales', 'Customers', 'Profit and expenses'].includes(name))
      return { report: name + ' ' + when };
    return {
      message: 'Which report should I use for ' + when + '?',
      options: ['Sales ' + when, 'Tickets ' + when, 'Profit and expenses ' + when],
    };
  }
  const metric =
    /^(?:and|what about|how about|same for|instead show) (tickets|sales|customers|expenses|profit)$/.exec(
      q,
    )?.[1];
  const old = windowOf(normalizeAsk(last));
  if (metric && old && old !== 'ambiguous') return dialogue(metric + ' ' + old);
  if (
    /^(?:compare that|compared to last month|is that better|how does that compare|what about last month compared to this month)$/.test(
      q,
    )
  ) {
    return last.startsWith('Profit and expenses')
      ? { report: 'Profit and expenses this month' }
      : last.startsWith('Top ')
        ? {
            message: 'Choose a period to review the rankings side by side in this conversation.',
            options: ['this month', 'last month'].map((period) =>
              last.replace(/(?:today|yesterday|this month|last month)$/, period),
            ),
          }
        : { report: 'Compare with last month' };
  }
  return {};
}
