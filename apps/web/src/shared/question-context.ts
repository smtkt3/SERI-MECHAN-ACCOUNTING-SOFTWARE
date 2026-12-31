import { normalizeAsk, windowOf } from './dialogue';
const business =
  /^(?:Cash sales|Payment split|Unpaid customers|Sales|Tickets|Customers|Repeat buyers|Refund trends|Route margins|Agent margins|Staff margins|Profit and expenses|Top (?:routes|agents|airlines|customers|branches|staff)) (today|yesterday|this month|last month)$/i;
export function conversational(input: string, previous = '', owner = false) {
  const raw = normalizeAsk(input);
  const q = raw
    .replace(
      /^(?:(?:hello |hi |hey )?seri(?: ai)? |please |pls |could you (?:please )?(?:tell me |check |show me )?|can you (?:please )?(?:tell me |check |show me )?|i(?:d| would) like to know )+/,
      '',
    )
    .replace(/ (?:thanks|thank you|please)$/, '');
  if (owner) {
    if (
      /^(?:how many |total |our )?(?:active companies|active subscribers|businesses are active|active agencies|active workspaces)$/.test(
        q,
      )
    )
      return 'Active businesses';
    if (/^(?:who is up for renewal|which subscriptions expire soon|expiring soon)$/.test(q))
      return 'Renewals';
    if (/^(?:any unpaid subscriptions|who hasnt paid|who owes subscription fees)$/.test(q))
      return 'Unpaid';
    if (previous && /^(?:are we growing|so are we improving|compare that please)$/.test(q))
      return 'Subscription trend';
    return input;
  }
  const last = business.exec(previous);
  const when = windowOf(q);
  if (when === 'ambiguous') return input;
  const interval = when ?? last?.[1] ?? 'today';
  const metric = q
    .replace(
      /\b(?:today|todays|yesterday|this month|last month|hari ini|semalam|bulan ini|bulan lepas|ajke|gotokal|aj|ei mashe|goto mashe)\b|আজকের|গতকালের|আজ|গতকাল|এই মাস|গত মাস/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    last &&
    when &&
    /^(?:and|what about|same|how about|same thing|same thing for|go back to|and for|for|আর|ar|bagaimana pula)?$/.test(
      metric,
    )
  )
    return previous.replace(/(?:today|yesterday|this month|last month)$/i, interval);
  if (
    last &&
    /^(?:how much (?:of that |of it )?(?:was|is) (?:in )?(?:cash|bank)|and by bank|cash or bank|what about cash|bank only|আর নগদ|tunai sahaja)$/.test(
      metric,
    )
  )
    return 'Payment split ' + interval;
  if (
    !when &&
    last &&
    /^(?:so )?(?:are we improving|is that better|did we improve|is it better|how did we do)$/.test(
      q,
    )
  ) {
    if (/^(?:Sales|Tickets|Customers) /.test(previous))
      return interval.includes('month') ? 'Compare with last month' : 'Daily comparison';
    if (previous.startsWith('Payment split')) return 'Compare collections';
  }
  if (!when && !last && metric !== q) return input;
  const period = when ?? 'today';
  if (
    /^(?:how much (?:did we sell|have we sold)|sales figures?|total selling|what were our sales|what did we sell|how much have we made in sales|bikri koto|koto bikri hoyeche|koto sell hoise|berapa jumlah jualan|বিক্রি কত|কত বিক্রি হয়েছে|মোট বিক্রি কত)$/.test(
      metric,
    )
  )
    return 'Sales ' + period;
  if (
    /^(?:how many (?:air )?tickets (?:did we sell|were sold|have we sold)|tickets sold|koyta ticket (?:bikri hoyeche|sell hoise)|মোট টিকিট কত|কত টিকিট বিক্রি হয়েছে|berapa tiket dijual)$/.test(
      metric,
    )
  )
    return 'Tickets ' + period;
  if (
    /^(?:koto customer|কতজন গ্রাহক|berapa orang pelanggan|how many unique buyers|how many customers did we serve)$/.test(
      metric,
    )
  )
    return 'Customers ' + period;
  if (
    /^(?:cash sell koto|cash bikri koto|jualan tunai|ক্যাশ সেল কত|how much were cash sales|cash sales figures)$/.test(
      metric,
    )
  )
    return 'Cash sales ' + period;
  if (
    /^(?:how much was paid (?:in cash|by bank)|how much cash did we receive|cash vs bank|bank and cash collections)$/.test(
      metric,
    )
  )
    return 'Payment split ' + period;
  if (
    /^(?:which (?:route|sector) (?:has the highest (?:profit|margin)|was most profitable|is most profitable|is the most profitable))$/.test(
      metric,
    )
  )
    return 'Route margins ' + (when ?? 'this month');
  if (
    /^(?:who still owes us|who owes us money|which customers owe us|unpaid cash customers)$/.test(
      metric,
    )
  )
    return 'Unpaid customers ' + period;
  if (/^(?:how|where|what is|explain|guide|why)/.test(q) && raw !== q) return q;
  return input;
}
