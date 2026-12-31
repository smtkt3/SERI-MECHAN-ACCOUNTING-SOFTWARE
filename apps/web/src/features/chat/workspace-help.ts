import { extra, retrieve } from './application-index';
import { normalizeAsk } from '../../shared/dialogue';
export interface Guide {
  title: string;
  path: string;
  group: string;
}
export const tips: Record<string, string> = {
  ...extra,
  '/ticketing/compare':
    'Choose the comparison dates and source file. Check missing tickets and price differences against the receipt register before making changes.',
  '/ticketing/refund-compare':
    'Choose the refund period and compare the posted refund records with your source file. Review unmatched ticket numbers and differences separately.',
  '/hotel-invoices':
    'Choose the hotel, dates and guest. Check the charge lines, taxes and balances before submitting.',
  '/incentive-invoices':
    'Check the recipient and invoice date, add the quantity, price and tax for each line, then verify the gross and net amounts.',
  '/services':
    'Review the service, billed customer, amounts and any supplier cost before submitting the invoice.',
  '/payment-vouchers':
    'Choose the account the money is paid from. Review the recipient, reference, amount and allocation before posting.',
  '/receive-vouchers':
    'Choose the receiving cash or bank account and verify the payer, allocation, reference and amount.',
  '/receipts-and-payments':
    'Select the period. Check receipts and payments separately, then compare opening and closing totals with Cash Book.',
  '/posted':
    'Open a journal to review its source and balanced debit and credit lines. Use linked corrections for posted entries.',
  '/master-entry/asset':
    'Choose the purchase date, cost, debit and credit accounts. Review accumulated depreciation alongside present value.',
  '/master-entry/agent':
    'Search by name or code. Check the agent and credit details before selecting the record for a ticket.',
  '/master-entry/customer':
    'Check the phone number against existing profiles. Passenger names can differ from the billed customer.',
  '/approvals':
    'Check the document status and your permitted actions. Open the source record to see who prepared it and what step remains.',
  '/settings':
    'Choose a Settings submenu for currencies, staff or account preferences. Available choices depend on your access.',
  '/exceptions':
    'In Action Centre, choose Needs Action, My Tasks, Pending Review or History. Open an issue to see the evidence and use Recheck after correcting its source.',
  '/master-entry/route':
    'Choose the sector and carrier. Check the route and direction before using them on a receipt.',
  '/close-review':
    'Check the period and open exceptions first. Review posted entries and reconciliations before closing a period.',
  '/readiness':
    'Check the fiscal period, number sequences, account mappings and posting setup for the selected company.',
  '/settings#refund-rules':
    'Review the applicable dates, fees and penalty rules before calculating refunds.',
  '/user-access/roles':
    'Review the role and its assigned permissions. Branch access and private fields also affect what staff can see.',
  '/user-access/history':
    'Filter the activity log by date and actor to locate changes. Check the affected record for financial details.',
  '/ticketing/new-receipt':
    'Select the sale, check what is due and choose a receiving account. Allocate the payment and verify the resulting receive voucher in the register.',
  '/cash-customer':
    'Use the directory to find a buyer by phone or name. Direct customer totals include bank and cash payments. Choose the receipt period and use Due only for unpaid receipts.',
  '/master-entry/account':
    'Choose the group and reporting category. For an account used to collect payments, check its cash or bank type, posting status and effective date. For a company card, choose Current liability and Credit, then enable Use as purchase source.',
  '/master-entry/source':
    'Choose the purchase source and check its supplier link. A missing supplier or payable mapping can prevent posting.',
  '/master-entry/supplier':
    'Check the supplier, source and payable account together. Payment allocation needs outstanding bills for that supplier.',
  '/master-entry/fiscal-year':
    'Choose the start and end months. Check for overlapping years and confirm the accounting period is open before posting.',
  '/commission-tax':
    'Review posted ticket sales by issue date. Commission uses fare less ticket tax and is included in margin. Manual receipts have no recorded commission. Filter by source or airline and check refunds separately.',
  '/settings#receipt-pricing':
    'Choose Manual or Calculator for new receipts. Set default fare, commission and ticket tax in Route Info. Previously saved receipts keep their original pricing method.',
  '/settings#branding':
    'Upload a company logo, stamp and signature in Company Branding & Printing. Check a receipt preview before using the artwork.',
  '/settings#staff':
    'Use the staff list to check invitations and account status. Assign only the appropriate sections and branch.',
  '/settings#sign-in':
    'Use the account settings for sign-in options. For a forgotten password use the reset link on the sign-in screen. Never share codes in chat.',
  '/user-access/accessibility':
    'Select the staff member and review their sections, actions, private fields and branch scope. Check their access again after saving.',
  '/agent-statement':
    'Choose the agent and period. Compare opening balance, posted sales, collections and credits with the closing balance.',
  '/source-statement':
    'Choose a supplier or purchase source and period. Check posted supplier bills, credits, payments and the remaining balance. A company card statement includes charges, refunds and repayments.',
  '/contra-vouchers':
    'Select different cash or bank accounts. Debit the receiving account and credit the sending account. Check the difference is zero.',
  '/journals':
    'Choose a date in an open period. Add the relevant debit and credit lines and check the journal balances before posting.',
  '/ledger':
    'Select an account and period. Review opening balance, journal references, debits and credits and the closing balance.',
  '/ticketing/sabre':
    'Review the imported booking, match the customer, check ticket numbers and look for duplicates before making a receipt.',
  '/settings/currencies#rate': 'Check the effective rate for the receipt entry date.',
  '/chat':
    'Open the chat bubble to choose a colleague, group, support or Seri AI. Use the Calendar action to review a follow-up.',
  '/bank-review':
    'Compare the statement date, reference and amount with the posted bank transactions. Investigate unmatched rows before completing reconciliation.',
  '/ticketing':
    'Use New Receipt to enter a sale. Choose the source and customer, add tickets, check the payment split and submit. An ancillary can have its own purchase source. To move a posted sale, open Edit Receipt, choose the correct customer and confirm who owns the payment before requesting approval.',
  '/ticketing/refund':
    'Find the original receipt, select the tickets and check the refund amounts and accounts before saving.',
  '/calendar':
    'Select a date or hour, choose a task, note, bill or payable account, then select reminders before saving.',
  '/cash-book':
    'Choose the account and period. Compare opening balance plus receipts less payments with the closing balance.',
  '/profit-loss':
    'Select a period and check revenue, direct costs and operating expenses against the Trial Balance.',
  '/trial-balance':
    'Choose the accounting period and compare debit and credit totals. Open an account to investigate movement.',
  '/cash-flow':
    'Check opening cash, operating, investing and financing movements and reconcile closing cash to the ledger.',
  '/balance-sheet': 'Set the reporting date and compare assets with liabilities plus equity.',
  '/master-entry/branch':
    'Check the branch code and staff assignments. A staff member can see only the branches and sections granted to them.',
  '/payment-vouchers/supplier':
    'Select a supplier and funding account. Enter the payment amount and allocate it to open bills. Check the remaining balance before posting.',
  '/payroll':
    'Review the period and employee setup, then check deductions, advances and net pay before posting.',
  '/settings/currencies':
    'Choose the currency pair and effective date. Check the direction of the rate before saving.',
  '/ticket-dashboard':
    'Choose the date range and review posted sales, collections and outstanding balances separately.',
};
const norm = (s: string) =>
  normalizeAsk(s)
    .replace(/[&/-]/g, ' ')
    .replace(
      /\b(?:and|the|a|an|info|i|do|to|use|find|open|create|record|add|please|section|page|new|my|can|about|is|me|how|in|of|where|help|show|explain|for)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
const aliases: [RegExp, string][] = [
  [/salary|payroll|advance deduction|বেতন|gaji/, '/payroll'],
  [/password|sign in|authenticator/, '/settings#sign-in'],
  [/permission|staff access|restrict|user access/, '/user-access/accessibility'],
  [/invite|add (?:a )?(?:staff|user|employee)|new staff/, '/settings#staff'],
  [/supplier payment|pay (?:a |the )?supplier/, '/payment-vouchers/supplier'],
  [/exchange|currency|currencies|bdt rate/, '/settings/currencies'],
  [/fiscal|financial year|accounting period/, '/master-entry/fiscal-year'],
  [/remind|calendar|calender|schedule|ক্যালেন্ডার|kalendar/, '/calendar'],
  [/receipt voucher|receive voucher|collect a payment/, '/ticketing/new-receipt'],
  [/returning customer|cash customer|customer history/, '/cash-customer'],
  [/cash book|cashbook/, '/cash-book'],
  [/refund(?! compare)/, '/ticketing/refund'],
  [/purchase source|sources? info/, '/master-entry/source'],
  [/supplier info|add a supplier/, '/master-entry/supplier'],
  [/branch/, '/master-entry/branch'],
  [
    /receiving account|bank account|company card|credit card|chart of accounts/,
    '/master-entry/account',
  ],
  [/profit|loss statement/, '/profit-loss'],
  [/receipt|ticket sale|pnr|resit|রসিদ/, '/ticketing'],
];
export function relatedHelp(text: string, links: Guide[]) {
  const q = normalizeAsk(text);
  const result = retrieve(text, links, tips);
  if (result) return result;
  const words = norm(q)
    .split(' ')
    .filter(
      (w) =>
        w.length > 2 &&
        !/^(?:what|why|can|could|now|will|need|this|does|when|about|want|the|how|are|from|into|and|with|there|that|would|you|not|was|get|which)$/.test(
          w,
        ),
    );
  const known = links.filter((l) => /^\/(?!\/)[a-z0-9/#-]*$/.test(l.path));
  const match = known
    .map((link) => ({
      link,
      score: words.filter((w) =>
        norm(link.title)
          .split(' ')
          .some((x) => x === w || x === w + 's' || w === x + 's'),
      ).length,
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  const alias = aliases.find(([re]) => re.test(q));
  const target = alias ? known.find((l) => l.path === alias[1]) : undefined;
  const first = match[0]?.link;
  const selected =
    first && norm(q).includes(norm(first.title)) && norm(first.title).includes(' ')
      ? first
      : (target ?? first);
  if (!selected) return;
  const answer =
    tips[selected.path] ??
    (selected.group === 'Master Entry'
      ? 'Search by name or code first, then open the record to review its details.'
      : selected.group === 'Reports'
        ? 'Check the date range and branch filters before comparing posted figures.'
        : 'Open the section below to check your available actions.');
  return {
    answer: [
      selected.group + ' → ' + selected.title,
      ...(/why|missing|cant|cannot|unable|error/.test(q)
        ? ['Check the selected company, branch, permissions, date and posting status.']
        : []),
      answer,
    ].join('\n'),
    sources: [{ label: selected.title, report: selected.path }],
  };
}
export function workspaceHelp(text: string, links: Guide[], path: string) {
  const q = normalizeAsk(text);
  if (
    !/^(?:help|how (?:do|can|to)|where|guide|explain this page|open |what is this page|show me how|কিভাবে|cara )/.test(
      q,
    )
  )
    return;
  if (/^(?:how do (we|our)|how can (we|our))/.test(q)) return;
  const here = q.includes('this page') || q === 'help';
  const target = norm(q)
    .replace('exchange rate', 'currencies')
    .replace('supplier payment', 'supplier payments');
  const known = links.filter((l) => /^\/(?!\/)[a-z0-9/#-]*$/.test(l.path));
  const ranked = known
    .filter((item) =>
      here
        ? item.path === path || path.startsWith(item.path + '/')
        : target.length > 0 && target.split(' ').every((w) => norm(item.title).includes(w)),
    )
    .sort((a, b) => (here ? b.path.length - a.path.length : a.title.length - b.title.length));
  if (!ranked.length && !here) {
    const related = relatedHelp(text, links);
    if (related) return related;
  }
  if (!ranked.length && !here && !/^where|^help|^guide|^open /.test(q)) return;
  const selected = here ? ranked.slice(0, 1) : ranked.slice(0, 4);
  const first = selected[0];
  if (!first)
    return {
      answer:
        'I could not find a matching page in your menu. Try “Where is” followed by the section title.',
      sources: [],
    };
  const hint =
    tips[first.path] ??
    (first.group === 'Master Entry'
      ? 'Find a record by name or code. Check the existing entries before creating a new one.'
      : first.group === 'Reports'
        ? 'Review the report filters, period and company before checking the totals.'
        : 'Use the link below to open the section. The actions shown depend on your permissions.');
  return {
    answer:
      selected.length > 1
        ? 'Which page do you mean?'
        : first.group + ' → ' + first.title + '\n' + hint,
    sources: selected.map((l) => ({ report: l.path, label: l.title })),
  };
}
