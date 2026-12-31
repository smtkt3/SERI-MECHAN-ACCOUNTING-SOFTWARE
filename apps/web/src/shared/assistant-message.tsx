import { exact } from './format';
import styles from './assistant-message.module.css';
const iso = /^\d{4}-\d{2}-\d{2}(?: – \d{4}-\d{2}-\d{2})?$/;
const shortDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
function dateText(label: string) {
  return label.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => {
    const date = new Date(d + 'T00:00:00Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(d)
      ? shortDate.format(date)
      : d;
  });
}
// Keep non-zero fractions at ledger precision. Never convert currency to a JS number.
export function readableAmount(text: string) {
  return text.replace(/\b(MYR|BDT|USD)( [+-]?[\d,]+\.\d{2})00\b/g, '$1$2');
}
export function messageParts(text: string) {
  const items = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const result: {
    kind: 'heading' | 'measure' | 'leader' | 'note' | 'caution' | 'verified';
    label: string;
    value?: string;
    detail?: string;
    keyFigure?: boolean;
  }[] = [];
  for (let i = 0; i < items.length; i++) {
    const line = items[i] ?? '',
      next = items[i + 1] ?? '';
    if (/^(Today|Month to date)$/.test(line) && iso.test(next)) {
      result.push({ kind: 'heading', label: line, value: dateText(next) });
      i++;
      continue;
    }
    const [label = '', ...rest] = line.split(' · ');
    if (
      iso.test(line) ||
      /^(?:Top .+ by posted ticket sales|Receipt review|Daily priorities|Balances as of |স্থিতি |Comparison through day |Contributions to the profit change|Businesses by plan|\d{4}-\d\d vs \d{4}-\d\d|Previous period)/.test(
        line,
      ) ||
      line.endsWith(' · Posted ledger')
    ) {
      result.push({ kind: 'heading', label: dateText(label), value: dateText(rest.join(' · ')) });
      continue;
    }
    if (/^\d+\. /.test(label) && rest.length) {
      const split = rest.findIndex((x) => /^\d+ tickets$/.test(x));
      if (split >= 0) {
        result.push({
          kind: 'leader',
          label: [label, ...rest.slice(0, split)].join(' · '),
          value: readableAmount(rest[split + 1] ?? ''),
          detail: readableAmount([rest[split], ...rest.slice(split + 2)].join(' · ')),
        });
        continue;
      }
    }
    if (rest.length) {
      const range = iso.test(rest[0] ?? '') && rest.length > 1 ? rest.shift() : undefined;
      const detail = rest.length > 1 ? rest.slice(1).join(' · ') : '';
      result.push({
        kind: 'measure',
        label: dateText(label),
        value: readableAmount(dateText(rest[0] ?? '')),
        detail: dateText(readableAmount([range, detail].filter(Boolean).join(' · '))),
        keyFigure:
          /^(Gross sales|মোট বিক্রি|বিক্রির পরিবর্তন|Net profit|Shortfall|Cash after|Estimated month-end|মাস শেষে|Active businesses|Change$)/.test(
            label,
          ),
      });
      continue;
    }
    result.push({
      kind: line.startsWith('Checked against Trial Balance')
        ? 'verified'
        : /unavailable|unverified|partial|incomplete|reconcil|undated|shortfall|could not verify|অসম্পূর্ণ/i.test(
              line,
            )
          ? 'caution'
          : 'note',
      label: dateText(line),
    });
  }
  return result;
}
export function AssistantMessage({ text, title }: { text: string; title?: string }) {
  // Keep report and comparison data at source precision until rendering.
  const parts = messageParts(
    text.replace(/(?<![\w.])-?\d[\d,]*\.\d{4}(?![\w.%])/g, (value) =>
      exact(value.replaceAll(',', '')),
    ),
  );
  return (
    <div className={styles.message} data-seri-answer="">
      {title && <div className={styles.title}>{title}</div>}
      {parts.map((part, i) => {
        if (part.kind === 'heading')
          return (
            <div key={i} className={styles.heading}>
              <strong>{part.label}</strong>
              {part.value && <span>{part.value}</span>}
            </div>
          );
        if (part.kind === 'measure' || part.kind === 'leader')
          return (
            <dl
              key={i}
              data-figure=""
              className={styles.row}
              data-emphasis={part.keyFigure ? 'true' : undefined}
              data-rank={part.kind === 'leader' || undefined}
            >
              <dt>{part.label}</dt>
              <dd>{part.value}</dd>
              {part.detail && <dd className={styles.detail}>{part.detail}</dd>}
            </dl>
          );
        return (
          <div key={i} className={styles.note} data-kind={part.kind}>
            {part.label}
          </div>
        );
      })}
    </div>
  );
}
