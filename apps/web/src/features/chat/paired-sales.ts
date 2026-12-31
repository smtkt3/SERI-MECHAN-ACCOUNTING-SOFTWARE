import { blocked, normalizeAsk, windowOf } from '../../shared/dialogue';
import { groupedDigits as exact } from '../../shared/format';
import { scopePoint, start, type Scope, type Read, type Point } from './seri-insights';
import { money } from './financial-overview';

export function pairedAsk(text: string, prior = '') {
  const q = normalizeAsk(text);
  if (blocked(q) || q.length > 140) return;
  if (
    /^(?:compare )?(?:(?:sales|tickets|customers) )?(?:today (?:vs|versus|and|compared (?:to|with)) yesterday|yesterday (?:vs|and|versus) today|daily comparison|hari ini dan semalam|আজ ও গতকাল)$/.test(
      q,
    )
  )
    return 'Daily comparison';
  if (
    !/ticket|customer|sales|daily comparison|গ্রাহক|টিকিট|বিক্রি/i.test(prior) ||
    /^(?:top|receipt)/i.test(prior)
  )
    return;
  const old = prior === 'Daily comparison' ? 'today' : windowOf(normalizeAsk(prior));
  if (old !== 'today' && old !== 'yesterday') return;
  if (
    /^(?:why|why is that|what changed|is that better|explain that|compare that|break it down|kenapa|কেন)$/.test(
      q,
    )
  )
    return old === 'today' ? 'Daily comparison' : 'Yesterday vs prior day';
  const now = windowOf(q);
  if (
    (now === 'today' || now === 'yesterday') &&
    old !== now &&
    /^(?:(?:and|how about|what about|same for|now|ar|আর|bagaimana) )?(?:today|yesterday|ajke|gotokal|আজ|গতকাল|hari ini|semalam)$/.test(
      q,
    )
  )
    return 'Daily comparison';
  return undefined;
}
export function salesDelta(a: Point, b: Point, unit: string) {
  function line(title: string, x: string, y: string, cash = false) {
    const delta = money(x).minus(money(y)),
      sign = delta.gt('0') ? '+' : '';
    const percent = money(y).gt('0')
      ? ' (' + sign + delta.times('100').div(y).toFixed(1) + '%)'
      : '';
    return (
      title + ' · ' + (cash ? unit + ' ' : '') + sign + exact(delta.toFixed(cash ? 4 : 0)) + percent
    );
  }
  const block = (p: Point) => [
    p.to,
    'Tickets · ' + String(p.tickets),
    'Distinct direct customers · ' + String(p.customers),
    'Buying agents · ' + String(p.buyingAgents),
    'Gross sales · ' + unit + ' ' + exact(p.amount),
  ];
  return [
    ...block(a),
    ...block(b),
    line('Ticket change', String(a.tickets), String(b.tickets)),
    line('Customer change', String(a.customers), String(b.customers)),
    line('Gross sales change', a.amount, b.amount, true),
    ...(a.tickets && b.tickets
      ? [
          'Average per ticket · ' +
            unit +
            ' ' +
            exact(money(a.amount).div(String(a.tickets)).toFixed(4)) +
            ' vs ' +
            unit +
            ' ' +
            exact(money(b.amount).div(String(b.tickets)).toFixed(4)),
        ]
      : []),
    'Sales are before refunds. Changes show volume and value, without attributing a cause.',
  ].join('\n');
}
export async function compareDays(
  day: string,
  prior: boolean,
  scope: Scope,
  read: Read,
  signal: AbortSignal,
) {
  const get = async (offset: number) => {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - offset);
    const end = d.toISOString().slice(0, 10),
      params = { from: start(end), to: end, asOf: end };
    const value = scopePoint(await read(params, signal), scope, end, true);
    return {
      value,
      source: {
        label: 'Sales report · ' + end,
        report: '/ticket-dashboard?' + new URLSearchParams(params).toString(),
      },
    };
  };
  const [a, b] = await Promise.all([get(prior ? 1 : 0), get(prior ? 2 : 1)]);
  return {
    answer:
      salesDelta(a.value, b.value, scope.baseCurrency) +
      (prior ? '' : '\nToday may still be incomplete.'),
    sources: [a.source, b.source],
  };
}
