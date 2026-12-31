import { normalizeAsk } from '../../shared/dialogue';
import type { Guide } from './workspace-help';

// The application menu is the index. Restrict candidates to the current user's visible links
// before ranking public help text. No accounting values or generated URLs are involved.
export const extra: Record<string, string> = {
  '/': 'Check the company, selected branch and reporting date. Open the related register to trace posted entries behind a figure.',
  '/quotations':
    'Choose the customer, check the validity period and verify quantities and prices. An estimate alone does not record cash received.',
  '/tax-invoices':
    'Check the customer identity, tax registration details, invoice lines and tax before using the print action.',
  '/cheque-deposit':
    'Match the received cheque number and amount, then check the deposit date, destination bank and clearing status.',
  '/cheque-payment':
    'Confirm the beneficiary, cheque date, issuing bank and amount. Review the cheque status before recording another payment.',
  '/cheque-receive':
    'Choose the payer. Verify the cheque number, bank, date and amount. Check its deposit and clearing status separately.',
  '/service-reports':
    'Choose the service type and date range. Compare invoiced sales, payments and unpaid amounts by customer.',
  '/general-statement':
    'Select the party and period. Trace debits and credits from the opening amount to the closing balance.',
  '/master-entry/carrier':
    'Look up the airline before adding one. Verify the carrier code and ticket prefix against the issued ticket.',
  '/master-entry/hotel':
    'Find the hotel first. Check its contact and address details before using it on an invoice.',
  '/master-entry/sector':
    'Check origin, destination and direction. Search for the sector before adding it to a route.',
  '/user-access/register':
    'Check the user’s status and membership. Review their assigned branches and roles before changing access.',
  '/user-access/events':
    'Filter by date and user to investigate sign-in or access events. Verify the event time and outcome.',
  '/settings#approval-rules':
    'Check the document type and applicable approval rules. Compare the current workflow and the permitted staff roles.',
  '/voucher-builder':
    'Choose a voucher type and review the fields, required values and account mapping before using it.',
  '/settings#payroll':
    'Check the effective payroll policy, employee setup, salary and advance accounts before preparing a run.',
  '/settings#refund-posting-policy':
    'Review how customer refunds and supplier credits are recorded, including their applicable accounts.',
  '/report-settings':
    'Check the company’s reporting period, currency and available accounting settings before reviewing a report.',
  '/settings#myinvois':
    'Check company configuration and document status. Resolve validation messages before any resubmission.',
  '/settings#bsplink':
    'Review the configured source and import settings. Compare the settlement period and file with the airline records.',
  '/settings#sabre':
    'Check the configured office and connection status. Keep credentials out of chat.',
  '/settings#client-demo':
    'Open the guided walkthrough and follow the steps for the feature you want to review.',
};
const words = (s: string) =>
  normalizeAsk(s)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(
      (w) =>
        w.length > 2 &&
        !/^(how|what|where|about|the|for|from|use|can|why|help|section|page|this|with|does|show|when|find|please|tell|which|would|into|our|info|open|work|your|and|could|there|want|need|add|create|look|explain)$/.test(
          w,
        ),
    );
export function retrieve(text: string, links: Guide[], tips: Record<string, string>) {
  const q = normalizeAsk(text);
  const visible = links.filter((l) => /^\/(?!\/)[a-z0-9/#-]*$/.test(l.path));
  const one = (path: string) => visible.find((l) => l.path === path);
  const description = (l: Guide) =>
    tips[l.path] ?? 'Open the section and review the actions your account can use.';
  const show = (items: Guide[]) => ({
    answer: items.map((l) => l.group + ' → ' + l.title + '\n' + description(l)).join('\n\n'),
    sources: items.map((l) => ({ report: l.path, label: l.title })),
  });
  if (
    /difference|differ|compare|versus| vs /.test(q) &&
    q.includes('journal') &&
    q.includes('contra')
  ) {
    const pair = visible.filter((l) => l.path === '/journals' || l.path === '/contra-vouchers');
    if (pair.length === 2) return show(pair);
  }
  if (
    /(?:not showing|cannot see|missing|cant see|unavailable|not listed)/.test(q) &&
    /receiving account|bank|maybank|cimb/.test(q)
  ) {
    const account = one('/master-entry/account');
    if (account)
      return {
        ...show([account]),
        answer:
          'Check the selected branch and transaction date. Verify that the account is active, enabled for receipts and classified as Bank or Cash.\n' +
          description(account),
      };
  }
  if (q.includes('receipt') && /pending|missing|not showing/.test(q)) {
    const receipt = one('/ticketing');
    if (receipt)
      return {
        ...show([receipt]),
        answer:
          'Open Data List and check the entry date, user and branch filters. Open the receipt to verify posting status and the linked journal. A pending document is excluded from posted totals. Check its outstanding actions before creating another sale.',
      };
  }
  if (
    !/^(?:what (?:is|does)|why|where|how (?:do i|can i|to)|show me how|explain|help|guide|open |cara |কিভাবে)/.test(
      q,
    ) ||
    /this page|which route|how many|how much|today|yesterday/.test(q)
  )
    return;
  const tokens = [...new Set(words(q))];
  if (!tokens.length) return;
  const ranked = visible
    .map((l) => {
      const title = words(l.title),
        body = words(description(l));
      const matches = tokens.filter((t) => title.includes(t));
      const exact = normalizeAsk(l.title);
      const score =
        ((' ' + q + ' ').includes(' ' + exact + ' ') ? 40 : 0) +
        matches.length * 8 +
        tokens.filter((t) => body.includes(t)).length;
      return { l, score };
    })
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score < 3 || best.score === ranked[1]?.score) return;
  return show([best.l]);
}
