'use client';
import { useState } from 'react';
export function alternatives(report: string, owner = false) {
  if (owner)
    return /trend|plans/i.test(report)
      ? ['Subscription health', 'Risk review']
      : ['Subscription trend', 'Top plans'];
  if (/^(Top |Receipt review)/.test(report)) {
    const same = report.replace(/ (?:today|yesterday|this month|last month)$/, '');
    return ['today', 'this month', 'last month']
      .map((p) => same + ' ' + p)
      .filter((x) => x !== report)
      .slice(0, 2);
  }
  if (/receiv|payable|cash|collection|overdue|financial/i.test(report))
    return ['Collections today', 'Overdue', 'Receivables'].filter((v) => v !== report).slice(0, 2);
  if (/profit|expenses/i.test(report))
    return [
      'Profit and expenses last month',
      'Profit and expenses today',
      'Profit and expenses this month',
    ]
      .filter((v) => v !== report)
      .slice(0, 2);
  return ['Sales yesterday', 'Customers this month'];
}
export function AnswerTools({
  report,
  owner = false,
  ask,
  correct,
}: {
  report: string;
  owner?: boolean;
  ask: (s: string) => void;
  correct: () => void;
}) {
  const [feedback, mark] = useState<'helpful' | 'adjust'>();
  return (
    <div
      className="sc-response-tools"
      style={{
        borderTop: '1px solid #cbdcec',
        paddingTop: 8,
        marginTop: 10,
        whiteSpace: 'normal',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <small style={{ flexBasis: '100%' }}>
        {feedback === 'helpful'
          ? 'Marked helpful for this answer.'
          : feedback === 'adjust'
            ? 'Choose another report or rephrase your question.'
            : 'Continue with'}
      </small>
      {alternatives(report, owner).map((p) => (
        <button
          key={p}
          type="button"
          aria-label={'Follow up with ' + p}
          onClick={() => {
            ask(p);
          }}
        >
          {p}
        </button>
      ))}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          alignItems: 'center',
          flexBasis: '100%',
        }}
      >
        <button
          type="button"
          aria-pressed={feedback === 'helpful'}
          onClick={() => {
            mark(feedback === 'helpful' ? undefined : 'helpful');
          }}
        >
          Helpful
        </button>
        <button
          type="button"
          aria-pressed={feedback === 'adjust'}
          onClick={() => {
            mark('adjust');
            correct();
          }}
        >
          Refine answer
        </button>
        <small>Session only</small>
      </div>
    </div>
  );
}
