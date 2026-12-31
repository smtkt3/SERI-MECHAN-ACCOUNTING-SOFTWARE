import { z } from 'zod';
import { safeText } from './seri-model';

export const actionTopics = [
  'urgent',
  'work',
  'late',
  'review',
  'repeated',
  'funds',
  'refunds',
  'team',
  'bank',
  'overview',
  'unclear',
] as const;
// Only fixed public language is eligible. Never forward a raw question, filter, answer or ID.
const dictionary = new Set(
  `a an the our your us they we i me mine you and or for about from to so by in on as of that this those all is it are were was do did does have has can could please give show tell explain help hello hi hey there thanks thank what how when who which why more any many much new far compare compared versus vs better worse than last previous month monthly this today yesterday day current before now again same still end date period during going doing business performance improve suggestions volume count number amount total available left past due paid unpaid overdue out outstanding money funds cash bank balance balances hand payments payment pay owe owes owed need collect collected collections received us suppliers supplier debt debts receivable receivables payable payables customers customer clients client visitors people serve served unique distinct direct buyers buying bought agents agent bookings booked flights tickets ticket selling sell sold sales gross value profit expenses income costs changes changed down up higher lower investigation unusual explain performance revenue turnover issue issued did sales forecast predict projected projection expected financial overview finances summary trend result growth subscription health trial suspended trends active businesses accounts subscribers subscription subscriptions renew renewals renewal expiring expires expire soon support cases open requests queries pending queue signups created companies signed up hows s look looking like reach made get getting see doing been worth todays yesterdays going earned made manage work
action centre issues issue problems urgent critical priority priorities highest important first start fix checks repeated repeat repeating often occur recurring recur happens happen patterns delays since which again impact affected amounts exposure affect financial statements statement ledger overdue deadlines late unassigned assigned staff team tasks work pending verification review verify refunds refund cheque customer suppliers reconciliation focus tackle attention needs waiting me should now unresolved summary recurring risk
berapa jumlah jualan tiket dijual pelanggan hari ini bulan lepas semalam tunai hutang pembekal untung kos
আজ কত টিকিট বিক্রি হয়েছে হয়েছে গ্রাহক ক্রেতা কয়জন জন মাসে মাস এই গত গতকাল কতজন কেমন তুলনা মোট বিক্রয় পাওনা দেনা নগদ আদায় সাপোর্ট কোম্পানি বকেয়া মেয়াদ`.split(
    /\s+/,
  ),
);
export const books = {
  tickets: 'Tickets',
  customers: 'Customers',
  sales: 'Sales',
  comparison: 'Compare with last month',
  forecast: 'Sales forecast',
  cash: 'Cash balance',
  receivable: 'Receivables',
  payable: 'Payables',
  collections: 'Collections',
  overview: 'Financial overview',
  earnings: 'Profit and expenses',
  investigation: 'Sales investigation',
};
export const adminTopics = {
  active: 'Active businesses',
  renewals: 'Renewals',
  unpaid: 'Unpaid',
  support: 'Support',
  trends: 'Subscription trend',
};
export const options = (admin: boolean) => [
  ...Object.keys(admin ? adminTopics : books),
  'help',
  'unclear',
];
export const turnSchema = z.strictObject({
  words: z
    .array(
      z
        .string()
        .max(32)
        .refine((w) => dictionary.has(w)),
    )
    .min(1)
    .max(28),
  previous: z.string().max(24).optional(),
});
export type Turn = z.infer<typeof turnSchema>;
export function turnFor(text: string, previous?: string, admin = false): Turn | undefined {
  const plain = text.normalize('NFKC').trim().toLowerCase();
  if (!safeText(plain) && plain !== 'profit and expenses') return;
  const words = plain.split(/[\s?!'.,-]+/).filter(Boolean);
  const prior = previous && options(admin).find((k) => k === previous);
  const input = turnSchema.safeParse({ words, ...(prior ? { previous: prior } : {}) });
  return input.success ? input.data : undefined;
}
export const inferenceSchema = z.strictObject({
  topic: z.string().max(24),
  ms: z.int().nonnegative().max(30000),
});
export type Suggestion = z.output<typeof inferenceSchema>;
export function promptFor(turn: Turn, admin: boolean) {
  const centre = !admin && turn.previous === 'actionCentre';
  const allowed = centre ? ([...actionTopics] as string[]) : options(admin);
  if (!centre && turn.previous && !allowed.includes(turn.previous)) throw Error('Unknown topic');
  const meaning = centre
    ? 'Action Centre only. urgent = priorities and first steps. work = my tasks. late = overdue. review = verification. repeated = recurring problems. funds = amounts or financial impact. team = unassigned. bank = matching and reconciliation. refunds = refund follow-ups. overview = open issues. unclear = unsupported or any request to make changes.'
    : admin
      ? 'active = business count. renewals = expiring subscriptions. unpaid = outstanding payments. support = open service requests. trends = growth.'
      : 'tickets = number sold. customers = number of buyers. sales = value sold. comparison = compare performance. forecast = projected sales. cash = bank or cash in hand. receivable = customers owe us. payable = we owe suppliers. collections = payments received. overview = financial summary. earnings = profit or expenses. investigation = unusual sales.';
  return {
    model: 'seri-qwen3',
    temperature: 0,
    seed: 7,
    max_tokens: 20,
    messages: [
      {
        role: 'system',
        content:
          'Classify a travel business question. ' +
          meaning +
          ' help = greetings or help. unclear = unsupported. For a follow-up keep the previous topic if relevant. Return one topic only. /no_think',
      },
      {
        role: 'user',
        content:
          (turn.previous ? 'Previous topic: ' + turn.previous + '. ' : '') +
          'Question: ' +
          turn.words.join(' '),
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'result',
        strict: true,
        schema: {
          type: 'object',
          properties: { topic: { type: 'string', enum: allowed } },
          required: ['topic'],
          additionalProperties: false,
        },
      },
    },
  };
}
export function topicFor(report?: string, admin = false) {
  if (!report) return;
  return Object.entries(admin ? adminTopics : books)
    .sort((a, b) => b[1].length - a[1].length)
    .find(([, label]) => report.toLowerCase().startsWith(label.toLowerCase()))?.[0];
}
export function interpret(turn: Turn, topic: string, admin = false) {
  const q = turn.words.join(' ');
  if (!options(admin).includes(topic)) return;
  if (
    /^(?:hey|hi|hello|help|thanks|thank you|what can you do|how can you help)(?: there| me)?$/.test(
      q,
    )
  )
    return 'help';
  if (admin) {
    if (/today|yesterday|month|tickets sold|sales|customers|cash|profit|revenue/.test(q)) return;
    if (/trend|growth/.test(q)) return adminTopics.trends;
    if (/support|requests|queue|cases|সাপোর্ট/.test(q)) return adminTopics.support;
    if (/renew|expir|মেয়াদ/.test(q)) return adminTopics.renewals;
    if (/unpaid|outstanding|বকেয়া/.test(q)) return adminTopics.unpaid;
    if (/active|business|compan|subscrib|কোম্পানি/.test(q)) return adminTopics.active;
    return;
  }
  const periods = [
    /today|আজ|hari ini/,
    /yesterday|গতকাল|semalam/,
    /last month|previous month|গত মাস|bulan lepas/,
    /this month|এই মাস|bulan ini/,
  ];
  const hits = periods.map((p, i) => (p.test(q) ? i : -1)).filter((i) => i >= 0);
  if (hits.length > 1) return;
  const i = hits[0];
  const period = ['today', 'yesterday', 'last month', 'this month'][i ?? 0] ?? 'today';
  const topicHint = /customers?|clients?|visitors|buyers|people|গ্রাহক|pelanggan/.test(q)
    ? 'customers'
    : /tickets?|bookings?|flights?|টিকিট|tiket/.test(q)
      ? 'tickets'
      : /sales|sold|selling|turnover|বিক্রি|jualan/.test(q)
        ? 'sales'
        : undefined;
  if (/expenses|profit|income/.test(q)) return books.earnings;
  if (/unusual|investigat/.test(q)) return books.investigation;
  if (/forecast|project|predict|expected/.test(q))
    return i === undefined || i === 3 ? books.forecast : undefined;
  if (/compar|versus|better|worse|performance|improve|doing|growth|তুলনা/.test(q))
    return i === 0 || i === 1 ? undefined : books.comparison;
  const debtor = /receivable|owe us|owes us|we owed|পাওনা/.test(q);
  const creditor = /payable|we owe\b|suppliers?|দেনা/.test(q);
  const bank = /cash|bank|funds|নগদ|tunai/.test(q);
  const paid = /collect|received|আদায়/.test(q);
  const finance = [debtor, creditor, bank, paid].filter(Boolean).length;
  if (finance) {
    if (finance !== 1 || i === 1 || i === 2) return;
    return (
      (debtor
        ? books.receivable
        : creditor
          ? books.payable
          : bank
            ? books.cash
            : books.collections) + (i === 3 ? ' this month' : '')
    );
  }
  if (/financ|overview/.test(q) && i === undefined) return books.overview;
  if (topicHint) return books[topicHint] + ' ' + period;
  if (
    i !== undefined &&
    turn.previous &&
    /^(?:(?:what|how) about |and |for )?(?:yesterday|today|last month|this month|previous month|গতকাল|আজ|গত মাস|এই মাস|semalam|hari ini|bulan lepas|bulan ini)$/.test(
      q,
    )
  ) {
    const prior = turn.previous;
    if (prior === 'tickets' || prior === 'customers' || prior === 'sales')
      return books[prior] + ' ' + period;
  }
  if (
    (topic === 'customers' || topic === 'tickets' || topic === 'sales') &&
    /sell|earned|bought|served|issued|booked/.test(q)
  )
    return books[topic] + ' ' + period;
  return;
}
/** For the pinned local Qwen3 runner. Restrict the decoder to one public label. */
export function topicPrompt(turn: Turn, admin: boolean) {
  const spec = promptFor(turnSchema.parse(turn), admin);
  // Fixed examples give the small local classifier enough context without sending case data.
  const centre = !admin && turn.previous === 'actionCentre';
  return {
    prompt: centre
      ? `<|im_start|>system
Select one intent for the accounting Action Centre. Match the question to the closest example. Answer with the label only.
/no_think
What should I fix first? -> urgent
What is overdue? -> late
Which issues are repeating? -> repeated
What amounts are affected? -> funds
Who needs a task? -> team
My tasks -> work
Pending verification -> review
Bank reconciliation -> bank
Refund issues -> refunds
Overview of open cases -> overview
Other or asking to modify data -> unclear<|im_end|>
<|im_start|>user
${turn.words.join(' ')}?<|im_end|>
<|im_start|>assistant
<think>

</think>

`
      : spec.messages
          .map((v) => '<|im_start|>' + v.role + '\n' + v.content + '<|im_end|>\n')
          .join('') + '<|im_start|>assistant\n<think>\n\n</think>\n\n{"topic":"',
    grammar:
      'root ::= ' +
      (centre ? actionTopics : options(admin)).map((t) => JSON.stringify(t)).join(' | '),
    seed: spec.seed,
    temperature: spec.temperature,
    n_predict: spec.max_tokens,
    cache_prompt: true,
  };
}
