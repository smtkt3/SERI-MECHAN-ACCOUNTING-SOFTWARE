'use client';

import { useShortcut, type ShortcutSender } from './chat-preferences';
export interface View {
  roles: readonly string[];
  branch: boolean;
  rank: boolean;
  ledger: boolean;
  direct: boolean;
  cash: boolean;
  owner?: boolean;
}
export function myPrompts(v: View) {
  if (v.owner) return ['Subscription health', 'Unpaid', 'Risk review', 'Top plans'];
  const roles = v.roles.join(' ').toLowerCase();
  const finance = v.ledger && /account|finance|owner|admin/.test(roles);
  return [
    ...new Set([
      ...(v.branch ? ['Tickets today'] : []),
      ...(v.direct ? ['Cash sales today'] : []),
      ...(/cashier|collector/.test(roles)
        ? ['Collections today', ...(v.cash ? ['Cash coverage'] : [])]
        : []),
      ...(finance ? ['Profit and expenses', 'Daily priorities'] : []),
      ...(v.rank ? ['Top routes', 'Receipt review'] : []),
      'Sales this month',
      'Financial overview',
    ]),
  ].slice(0, 5);
}
export function Prompts({
  items,
  shortcut,
  run,
  busy = false,
}: {
  items: string[];
  shortcut?: ShortcutSender | undefined;
  run: (s: string) => void;
  busy?: boolean;
}) {
  const { pin, pick, status, pending, load } = useShortcut(shortcut);
  const list = items.includes(pin) ? [pin, ...items.filter((x) => x !== pin)] : items;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) load();
      }}
      style={{ marginBlock: 6 }}
    >
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Your shortcuts</summary>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingBlock: 6 }}>
        {list.map((item) => (
          <button
            type="button"
            key={item}
            aria-label={'Run shortcut · ' + item}
            disabled={busy}
            onClick={() => {
              run(item);
            }}
          >
            {item}
          </button>
        ))}
      </div>
      <label>
        {shortcut ? 'First shortcut' : 'First shortcut this session'}{' '}
        <select
          disabled={pending}
          aria-label="First shortcut"
          style={{ maxWidth: '100%' }}
          value={items.includes(pin) ? pin : ''}
          onChange={(e) => {
            pick(e.target.value);
          }}
        >
          <option value="">Automatic</option>
          {items.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      {status && <small role="status">{status}</small>}
    </details>
  );
}
export function Teach({ items, apply }: { items: string[]; apply: (q: string) => void }) {
  return (
    <details style={{ marginBlock: 8, whiteSpace: 'normal' }}>
      <summary>Teach this question</summary>
      <p>
        Choose the report you meant. This shortcut lasts until you leave this assistant or clear the
        conversation.
      </p>
      <select
        aria-label="Remember this answer"
        value=""
        onChange={(e) => {
          apply(e.target.value);
        }}
      >
        <option value="">Choose a report</option>
        {items.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </details>
  );
}
