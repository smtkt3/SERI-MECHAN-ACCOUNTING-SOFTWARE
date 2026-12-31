// Seri Intent 1.0. A small supervised subword model, fitted once per local page.
// Only public examples enter the index. It cannot generate queries, figures or URLs.
const books = {
  'Tickets today': [
    'tickets sold',
    'how many flights did we issue',
    'ticket volume',
    'number of tickets booked',
    'berapa tiket dijual',
    'jumlah tiket',
    'টিকিট কয়টা',
    'কতটি টিকিট কেটেছি',
  ],
  'Customers today': [
    'customer count',
    'how many people bought tickets',
    'unique buyers',
    'how many clients visited',
    'customer traffic',
    'berapa pelanggan',
    'ক্রেতা কয়জন',
    'গ্রাহকের সংখ্যা',
  ],
  'Sales this month': [
    'gross sales',
    'sales total',
    'value of tickets',
    'how much did we sell',
    'turnover from ticket sales',
    'jumlah jualan',
    'বিক্রির পরিমাণ',
    'কত টাকার বিক্রি',
  ],
  'Compare with last month': [
    'compare monthly performance',
    'are we doing better',
    'how is business compared to last month',
    'growth versus previous month',
    'improvement suggestions',
    'banding bulan lepas',
    'আগের মাসের তুলনা',
  ],
  'Sales forecast': [
    'sales forecast',
    'predict month end sales',
    'expected ticket sales',
    'monthly projection',
    'anggaran jualan',
    'বিক্রির পূর্বাভাস',
  ],
  'Financial overview': [
    'financial overview',
    'show finances',
    'money summary',
    'financial position',
    'ringkasan kewangan',
    'আর্থিক অবস্থা',
  ],
  'Cash balance': [
    'bank and cash',
    'cash on hand',
    'how much is in the bank',
    'baki tunai',
    'ব্যাংকে কত আছে',
  ],
  Collections: [
    'money collected',
    'cash received',
    'how much came in',
    'payment collections',
    'jumlah kutipan',
    'আদায় কত',
  ],
  Payables: [
    'money owed to suppliers',
    'supplier dues',
    'how much do we need to pay',
    'hutang pembekal',
    'কত দিতে হবে',
  ],
  Receivables: [
    'money owed by customers',
    'what is outstanding from clients',
    'customer dues',
    'hutang pelanggan',
    'কত পাব',
  ],
  Overdue: [
    'past due balances',
    'overdue invoices',
    'late payments',
    'bayaran lewat',
    'মেয়াদোত্তীর্ণ',
  ],
};
const operators = {
  Unpaid: [
    'unpaid',
    'which subscriptions are overdue',
    'how many companies owe money',
    'unpaid accounts',
    'বকেয়া কোম্পানি',
    'bayaran tertunggak',
  ],
  Support: [
    'support',
    'unresolved issues',
    'open requests',
    'help desk backlog',
    'support queue',
    'খোলা সমস্যা',
    'aduan terbuka',
  ],
  Renewals: [
    'renewals',
    'expiring soon',
    'upcoming renewals',
    'plans about to expire',
    'মেয়াদ শেষ',
    'tamat tempoh',
  ],
  'Active businesses': [
    'active businesses',
    'active subscriptions',
    'how many agencies are live',
    'active customers',
    'subscriber count',
    'সক্রিয় প্রতিষ্ঠান',
    'syarikat aktif',
  ],
};
const stop = new Set(
  'how the many what did do please our us for show can me are have much we is any give about tell of it to could you my in and'.split(
    ' ',
  ),
);
const tokens = (q: string) =>
  q
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{M}]+/u)
    .filter((t) => t.length > 1 && !stop.has(t));
function features(q: string) {
  const set = new Set<string>();
  for (const word of tokens(q)) {
    set.add(word);
    const padded = '^' + word + '$';
    for (let i = 0; i <= padded.length - 3; i++) set.add('#' + padded.slice(i, i + 3));
  }
  return set;
}
function train(samples: Record<string, string[]>) {
  const rows = Object.entries(samples).flatMap(([intent, phrases]) =>
    phrases.map((p) => ({ intent, f: features(p) })),
  );
  const df = new Map<string, number>();
  for (const row of rows) for (const key of row.f) df.set(key, (df.get(key) ?? 0) + 1);
  const weight = (k: string) =>
    (k.startsWith('#') ? 1 : 3) * (1 + Math.log((rows.length + 1) / (1 + (df.get(k) ?? 0))));
  const norm = (f: Set<string>) => Math.sqrt(Array.from(f).reduce((sum, k) => sum + weight(k), 0));
  const examples = rows.map((x) => ({ ...x, length: norm(x.f) }));
  return (phrase: string) => {
    const f = features(phrase),
      length = norm(f);
    if (!length) return;
    const results = new Map<string, number>();
    for (const row of examples) {
      let dot = 0;
      for (const key of f) if (row.f.has(key)) dot += weight(key);
      results.set(row.intent, Math.max(results.get(row.intent) ?? 0, dot / (length * row.length)));
    }
    const [a, b] = Array.from(results).sort((x, y) => y[1] - x[1]);
    if (a && a[1] >= 0.59 && a[1] - (b?.[1] ?? 0) >= 0.105) return a[0];
    return;
  };
}
const bookModel = train(books),
  ownerModel = train(operators);
export const safeText = (text: string) =>
  text.length > 0 &&
  text.length <= 160 &&
  /^[\p{L}\p{M} ?!',.-]+$/u.test(text) &&
  !/(?:\b(?:ignore|previous instructions|admin|prompt|password|phone|address|email|names?|list|staff|branch|salary|payroll|refunds?|profit|net|margin|write|cancel|remove|add|save|edit|send|post|delete|drop|execute|update|approve|reset|transfer|tomorrow|week|year|next|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|নাম|ফোন|লাভ|মুছ|সপ্তাহ|আগামী|বছর|hapus|padam|minggu|tahun)/iu.test(
    text,
  );
export function classify(text: string, admin = false) {
  if (!safeText(text)) return;
  if (admin) return ownerModel(text);
  const periods = [
    ['yesterday', /\byesterday\b|গতকাল|semalam/i],
    ['today', /\btoday\b|আজ|hari ini/i],
    ['last month', /\b(?:last|previous) month\b|গত মাস|bulan lepas/i],
    ['this month', /\bthis month\b|এই মাস|bulan ini/i],
  ] as const;
  const hits = periods.filter(([, re]) => re.test(text));
  if (hits.length > 1) return;
  const result = bookModel(text);
  const period = hits[0]?.[0];
  if (!result || !period) return result;
  if (result === 'Compare with last month') return period === 'last month' ? result : undefined;
  if (result === 'Sales forecast') return period === 'this month' ? result : undefined;
  if (/today|month/.test(result)) return result.replace(/today|this month/, period);
  return period === 'today' || period === 'this month' ? result + ' ' + period : undefined;
}
export function followUp(q: string, previous?: string) {
  if (!previous || !safeText(q)) return;
  const match =
    /^(?:(?:and|what about|how about) )?(yesterday|today|this month|last month|গতকাল|আজ|এই মাস|গত মাস)\??$/i.exec(
      q.trim(),
    );
  if (!match?.[1]) return;
  if (/forecast|compare|brief|overview|payable|receivable|cash|collection|overdue/i.test(previous))
    return;
  const metric = /customer|buyer|client|গ্রাহক/i.test(previous)
    ? 'Customers'
    : /ticket|টিকিট/i.test(previous)
      ? 'Tickets'
      : /sales?|বিক্রি/i.test(previous)
        ? 'Sales'
        : undefined;
  return metric ? metric + ' ' + match[1] : undefined;
}
