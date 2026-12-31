import type { ExceptionSummary, ExceptionDetail } from '@erp/contracts';
import { summaryMoney } from '@/shared/format';

import { type actionTopics as priorities } from '@/shared/seri-conversation';
export type Question = (typeof priorities)[number];
export const briefingQuestions = [
  'What should I fix first?',
  'What is overdue?',
  'Which issues are repeating?',
  'What amounts are affected?',
  'Who needs a task?',
];
export function actionIntent(value: string): Question {
  const q = value.normalize('NFKC').trim().toLowerCase();
  if (/\b(delete|send|cancel|post|assign|approve|pay|resolve|close|transfer|reverse)\b/.test(q))
    return 'unclear';
  if (q.includes('refund')) return 'refunds';
  if (/recurr|repeat|again|frequen|multiple|trend/.test(q)) return 'repeated';
  if (/unassigned|no owner|needs? a task|staff|team|unclaimed/.test(q)) return 'team';
  if (/review|verif/.test(q)) return 'review';
  if (/overdue|late|missed|past due|tertunggak|বকেয়া/.test(q)) return 'late';
  if (/urgent|critical|first|priorit|immediate|segera|জরুরি/.test(q)) return 'urgent';
  if (/\b(my|mine|assigned|tugas)\b|আমার/.test(q)) return 'work';
  if (/bank|cheque/.test(q)) return 'bank';
  if (
    /amount|financial|balances?|money|value|affect|impact|statement|ledger|exposure|how much/.test(
      q,
    )
  )
    return 'funds';
  if (/open|action centre|summary|brief|issues?|exceptions?|today|overview|ringkasan|আজ/.test(q))
    return 'overview';
  return 'unclear';
}
export function limited(s: ExceptionSummary) {
  return !s.detectors.length || s.detectors.some((d) => d.state !== 'current');
}
export function actionAnswer(s: ExceptionSummary, intent: Question) {
  const b = s.briefing;
  const topics = b?.topics ?? [];
  const limitedText = limited(s) ? ' Some sources still need checking.' : '';
  const open = '/exceptions?view=all&openOnly=true';
  const result = (answer: string, label: string, report = open) => ({
    answer: answer + limitedText,
    sources: [{ label, report }],
  });
  const main = topics[0];
  switch (intent) {
    case 'urgent':
      return s.critical
        ? result(
            String(s.critical) +
              ' urgent. ' +
              (main?.urgent ? 'Start with ' + main.label.toLowerCase() + '.' : ''),
            'Review urgent',
            open + '&severity=critical',
          )
        : s.overdue
          ? result(
              'No urgent cases recorded. Start with ' + String(s.overdue) + ' overdue follow-ups.',
              'See overdue',
              open + '&overdue=true',
            )
          : result(
              main
                ? 'Start with ' +
                    main.label.toLowerCase() +
                    '. Review the source before taking action.'
                : 'No urgent cases recorded.',
              'Review open items',
            );
    case 'late':
      return result(
        String(s.overdue) + ' overdue follow-ups. These use task deadlines.',
        'See overdue',
        open + '&overdue=true',
      );
    case 'review':
      return result(
        String(s.awaitingVerification) +
          ' awaiting review. Verify the source before closing each case.',
        'Pending Review',
        '/exceptions?view=verification',
      );
    case 'team':
      return result(
        String(b?.unassigned ?? 0) +
          ' open items have no assignee. Check staff access before assigning.',
        'Unassigned',
        '/exceptions?view=unassigned',
      );
    case 'repeated':
      return result(
        String(b?.recurred ?? 0) +
          ' open issues have returned after a previous occurrence. ' +
          topics
            .filter((t) => t.recurring)
            .slice(0, 3)
            .map((t) => t.label + ' (' + String(t.recurring) + ')')
            .join(' · '),
        'Recurring issues',
        open + '&repeating=true',
      );
    case 'work':
      return result(
        String(s.assignedToMe) + ' open tasks assigned to you.',
        'My Tasks',
        '/exceptions?view=my',
      );
    case 'bank':
      return result(
        'Review bank and control differences against the original statements. Check the reconciliation workspace for unmatched bank lines.',
        'Reconciliation issues',
        open + '&category=reconciliations',
      );
    case 'refunds':
      return result(
        'Review the refund queue for overdue supplier recoveries. Refund drafts are tracked separately.',
        'Refund issues',
        open + '&category=refunds',
      );
    case 'funds': {
      const amounts = topics.filter((t) => t.amount !== null && t.currency);
      return {
        answer:
          (amounts.length
            ? amounts
                .slice(0, 5)
                .map(
                  (t) =>
                    t.label +
                    ' · ' +
                    String(t.currency) +
                    ' ' +
                    summaryMoney(t.amount ?? '0', t.currency ?? ''),
                )
                .join('\n') +
              '\nAmounts may overlap across issues. Check the source before taking action.'
            : 'No confirmed amounts for open cases.') + limitedText,
        sources: amounts.length
          ? amounts.slice(0, 5).map((t) => ({
              label: t.label + ' · ' + String(t.currency),
              report: open + '&rule=' + t.rule,
            }))
          : [{ label: 'Open items', report: open }],
      };
    }
    case 'overview':
      return result(
        String(s.open) +
          ' open · ' +
          String(s.critical) +
          ' urgent · ' +
          String(s.overdue) +
          ' overdue · ' +
          String(s.resolvedToday) +
          ' verified today.',
        'View Action Centre',
      );
    default:
      return {
        answer:
          'I can explain issues and find cases. Ask about priorities, affected amounts or your tasks.',
        sources: [],
      };
  }
}
export function caseAdvice(row: ExceptionDetail) {
  if (row.disposition === 'verified')
    return 'The source was verified. Check the history for the decision and supporting evidence.';
  if (row.disposition)
    return 'Review the recorded decision and source condition in the history. This is not a verified closure.';
  if (row.sourceCondition === 'unavailable')
    return 'I cannot verify this record. Recheck the source before deciding whether to close the case.';
  if (row.sourceCondition === 'cleared')
    return 'The last check found the issue cleared. Review the evidence and request independent verification if required.';
  const advice: Record<string, string> = {
    'customer-debt-due':
      'Compare the receipt with allocated collections. Check for unapplied credit before contacting the customer.',
    'supplier-debt-due':
      'Check the supplier statement and existing allocations before arranging a payment.',
    'control-mapping-missing':
      'Check the posting account mapping in Settings and recheck this case after saving.',
    'control-reconciliation':
      'Compare the affected ledger account with its open items. Check opening balances and adjustments before proposing a correction.',
    'journal-posting-recovery':
      'Check the original journal status before taking further action. Do not resubmit an uncertain posting.',
    'refund-draft':
      'Check the original ticket, fees and supplier recovery before submitting a refund.',
  };
  return advice[row.rule ?? ''] ?? row.recommendedAction;
}
