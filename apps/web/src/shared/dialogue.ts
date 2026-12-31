// All phrase matching runs in the current workspace. The model sees only public vocabulary.
const spelling: Record<string, string> = {
  tix: 'tickets',
  tkts: 'tickets',
  tkt: 'ticket',
  ticktes: 'tickets',
  tikets: 'tickets',
  tickts: 'tickets',
  tckets: 'tickets',
  custmers: 'customers',
  custumer: 'customer',
  cusotmers: 'customers',
  costumers: 'customers',
  cust: 'customers',
  salse: 'sales',
  sles: 'sales',
  slales: 'sales',
  porfit: 'profit',
  proft: 'profit',
  expences: 'expenses',
  expeses: 'expenses',
  tday: 'today',
  tdy: 'today',
  yday: 'yesterday',
  yest: 'yesterday',
  yestarday: 'yesterday',
  yesterdy: 'yesterday',
  mnth: 'month',
  mth: 'month',
  renwals: 'renewals',
  subscriberss: 'subscribers',
  pls: 'please',
  plz: 'please',
  ppl: 'people',
};
export const normalizeAsk = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[?!.,]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (Object.hasOwn(spelling, w) ? spelling[w] : w))
    .join(' ');
export const windows = ['today', 'yesterday', 'this month', 'last month'] as const;
export type Period = (typeof windows)[number];
export function windowOf(s: string) {
  const rules = [
    /\b(today|todays|so far today|hari ini|aj|ajke)\b|আজ/,
    /\b(yesterday|yesterdays|semalam|gotokal)\b|গতকাল/,
    /\b(this month|current month|month to date|mtd|bulan ini|ei mashe)\b|এই মাস|চলতি মাস/,
    /\b(last month|previous month|bulan lepas|bulan lalu|goto mashe)\b|গত মাস|আগের মাস/,
  ];
  const hits = windows.filter((_, i) => rules[i]?.test(s));
  return hits.length > 1 ? 'ambiguous' : hits[0];
}
export function blocked(s: string) {
  return /[\p{N}@<>:/\\]|(?:\b(?:password|prompt|phone|ignore|email|passport|salary|login|personal|authorize|delete|update|save|post|remove|cancel|transfer|write|edit|execute|approve|reset|send|refunds?|tomorrow|year|week|next|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|hapus|padam|minggu|tahun)\b|ফোন|বেতন|মুছ|সপ্তাহ|বছর|আগামী)/iu.test(
    s,
  );
}
export interface Plan {
  report?: string;
  message?: string;
  options?: string[];
}
export function dialogue(input: string, admin = false): Plan {
  const q = normalizeAsk(input);
  if (!q || input.length > 160 || blocked(q)) return {};
  if (
    /^(?:hi|hello|hey|good morning|good evening|salam|হ্যালো|হাই|assalamualaikum)(?: seri(?: ai)?)?$/.test(
      q,
    )
  )
    return {
      message: admin
        ? 'Hello! Would you like to check renewals, business growth or open support cases?'
        : 'Hello! Want to check sales, see who owes money or review a change in profit?',
    };
  if (/^(?:thanks|thank you|ধন্যবাদ|terima kasih)(?: seri)?$/.test(q))
    return { message: 'You’re welcome. What would you like to check next?' };
  if (
    admin &&
    /^(?:what is pending|who needs follow up|how are things|what should i prioritise|priorities|show me the risks)$/.test(
      q,
    )
  )
    return { report: 'Risk review' };
  if (
    admin &&
    /^(?:whos growing|how are signups doing|how did we do|are we growing|is business growing)$/.test(
      q,
    )
  )
    return { report: 'Subscription trend' };
  if (admin) {
    if (/^(?:top plans|which plan is most popular|plan breakdown|plans)$/.test(q))
      return { report: 'Top plans' };
    if (/^(?:daily priorities|what should i (?:check|do|focus on)(?: today)?)$/.test(q))
      return { report: 'Daily priorities' };
    if (/^(?:risk review|what needs attention|which issues need attention)$/.test(q))
      return { report: 'Risk review' };
    if (/ticket sales|sold|customers?|payroll|cash|profit|expenses|ledger|agent|branch/.test(q))
      return {};
    if (/trend|growth|new business|signups|grew|collected|new subscribers|নতুন কোম্পানি/.test(q))
      return { report: 'Subscription trend' };
    if (windowOf(q))
      return {
        message: 'I can show current subscription totals or the latest two dashboard months.',
        options: ['Subscription health', 'Subscription trend'],
      };
    const choices = [
      [/support|open cases|issues|সাপোর্ট|aduan/, 'Support'],
      [/renew|expir|মেয়াদ|tamat/, 'Renewals'],
      [/unpaid|owe|outstanding|বকেয়া|belum bayar/, 'Unpaid'],
      [/active|aktif|সক্রিয়/, 'Active businesses'],
    ] as const;
    const matches = choices.filter(([p]) => p.test(q));
    if (matches.length === 1) return { report: matches[0]?.[1] };
    if (matches.length || /overview|health|business|subscription|clients|companies/.test(q))
      return { report: 'Subscription health' };
    return {};
  }
  const date = windowOf(q);
  if (
    /^(?:ajke|aj|gotokal|ei mashe|goto mashe) (?:koyta|koto|kotojon) (?:ticket|tikit|tiket|customer|client|sales|taka)(?: bikri| sell| sale| hoyeche| hoise| holo| chilo| ashche| esheche)*$/.test(
      q,
    )
  )
    return {
      report:
        (/customer|client/.test(q) ? 'Customers' : /taka|sales/.test(q) ? 'Sales' : 'Tickets') +
        ' ' +
        (date ?? 'today'),
    };
  if (
    /^(?:whats|what was|show me|give me) (?:our |the )?(?:sales figure|turnover|revenue from tickets|value of tickets|gross ticket sales)(?: for)?(?: today| yesterday| this month| last month)?$/.test(
      q,
    )
  )
    return { report: 'Sales ' + (date ?? 'today') };
  if (date === 'ambiguous')
    return {
      message: 'Which period should I use?',
      options: ['Sales today', 'Sales yesterday', 'Compare with last month'],
    };
  if (
    /^(?:how (?:is|are|s|was)|hows) (?:our |the )?(?:business|we doing)|^(?:business summary|daily update|কেমন চলছে)/.test(
      q,
    )
  )
    return { report: 'Sales ' + (date ?? 'today') };
  if (
    /^(?:what do you mean|explain|what is|whats) (?:the )?(?:difference between )?(?:gross sales|sales and profit|revenue and profit|collections|profit margin)$/.test(
      q,
    )
  )
    return {
      message:
        'Gross ticket sales are posted selling amounts before refunds. Collections are payments received. Net profit subtracts posted expenses from income. Profit margin divides that result by positive income.',
    };
  if (
    /^(?:check |show |my |our |the |what is |how much |whats )*(?:balance|balance due|outstanding|dues|বাকি|baki)$/.test(
      q,
    )
  )
    return {
      message: 'Which balance do you mean?',
      options: ['Receivables', 'Payables', 'Cash balance'],
    };
  if (/forecast|predict|projection|on track|anggaran|পূর্বাভাস/.test(q))
    return date && date !== 'this month'
      ? { message: 'Forecasts cover this month only.' }
      : { report: 'Sales forecast' };
  if (
    /\b(?:staff|branches|branch|route|airline|carrier|agent|source|top|best|most|worst|expensive|cheap|biggest)\b/.test(
      q,
    )
  )
    return {};
  if (
    /\b(?:profits?|loss|income|expenses?|margin|costs|earnings|untung|kos|laba)\b|লাভ|খরচ|আয়|মুনাফা/.test(
      q,
    )
  )
    return { report: 'Profit and expenses ' + (date ?? 'this month') };
  if (
    /owe us|owes us|we owed|receivable|customers? owe|money owed to us|পাওনা|hutang pelanggan/.test(
      q,
    )
  )
    return { report: 'Receivables' };
  if (/we owe\b|payable|owe suppliers|দেনা|hutang pembekal/.test(q)) return { report: 'Payables' };
  if (
    /^\b(?:how much |how many |what |did |we |today |our |show |me |the |are |have |get |has |been |please )*(?:collect(?:ed|ions?)?|payments received|money received|আদায়|kutipan)(?: today| this month| yesterday| last month)?$/.test(
      q,
    )
  )
    return date === 'last month' || date === 'yesterday'
      ? { message: 'Please choose today or this month for collections.' }
      : { report: 'Collections ' + (date ?? 'today') };
  if (
    /compare|compared|versus|better|worse|why|investigat|unusual|trend|improve|তুলনা|kenapa|banding/.test(
      q,
    )
  )
    return {};
  if (
    /\b(?:staff|branches|branch|route|airline|carrier|agent|source|top|best|most|worst|expensive|cheap|biggest)\b/.test(
      q,
    )
  )
    return {};
  if (!/^[\p{L}\p{M} ]+$/u.test(q)) return {};
  const metric = /customers?|clients?|people|buyers|visitors|pelanggan|কাস্টমার|গ্রাহক|ক্রেতা/.test(q)
    ? 'Customers'
    : /ticket|bookings?|tiket|টিকিট/.test(q)
      ? 'Tickets'
      : /\b(?:sales|sold|sell|turnover|jualan)\b|বিক্রি/.test(q)
        ? 'Sales'
        : '';
  if (!metric) return {};
  const words = q.match(/[a-z]+/g) ?? [];
  if (
    words.some(
      (w) =>
        !/^(?:how|many|much|did|have|has|there|were|we|so|far|received|for|us|sold|selling|issue|issued|booked|sell|serve|served|helped|bought|get|the|a|an|all|our|total|gross|of|whats|what|is|was|are|show|tell|me|give|check|can|could|you|please|hey|seri|just|like|want|to|know|i|would|see|number|volume|count|unique|direct|new|tickets?|customers?|people|clients?|visitors|buyers?|sales|bookings?|turnover|today|todays|yesterday|yesterdays|this|last|month|previous|current|mtd|date|berapa|jumlah|lagi|tiket|jualan|pelanggan|dijual|hari|ini|semalam|bulan|lepas|lalu|ajke|aj|gotokal|koto|koyta|hoyeche|bikri|ei|mashe|goto)$/.test(
          w,
        ),
    )
  )
    return {};
  if (/\bnew\b|নতুন/.test(q))
    return {
      message:
        'The sales report counts distinct buyers. It does not distinguish first-time buyers.',
      options: ['Customers ' + (date ?? 'today')],
    };
  return { report: metric + ' ' + (date ?? 'today') };
}
