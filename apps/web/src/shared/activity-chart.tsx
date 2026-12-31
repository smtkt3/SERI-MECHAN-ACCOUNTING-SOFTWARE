'use client';
import { useState } from 'react';
export interface Column {
  label: string;
  value: string;
  height: string;
  count: number;
}
export function ActivityChart({
  bars,
  title,
  unit,
}: {
  bars: Column[];
  title: string;
  unit: string;
}) {
  const [selected, set] = useState<number>();
  const active = bars[selected ?? bars.length - 1] ?? bars.at(-1);
  if (!active) return null;
  return (
    <details style={{ marginBlock: 10, whiteSpace: 'normal' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{title}</summary>
      <div style={{ overflowX: 'auto', marginBlock: 8 }}>
        <div
          style={{
            display: 'flex',
            minWidth: Math.max(180, bars.length * 25),
            height: 84,
            gap: 3,
            alignItems: 'end',
            borderBottom: '1px solid #8da6bc',
          }}
        >
          {bars.map((b, i) => (
            <button
              type="button"
              key={b.label}
              aria-pressed={active === b}
              aria-label={b.label + ' · ' + b.value + ' ' + unit}
              onFocus={() => {
                set(i);
              }}
              onClick={() => {
                set(i);
              }}
              style={{
                border: 0,
                padding: 0,
                flex: 1,
                minWidth: 22,
                height: '100%',
                display: 'flex',
                alignItems: 'end',
                background: 'transparent',
                cursor: 'pointer',
              }}
            >
              <span
                style={{
                  height: b.height,
                  minHeight: 2,
                  width: '100%',
                  background: active === b ? '#097663' : '#78a6da',
                  borderRadius: '4px 4px 0 0',
                }}
              />
            </button>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <small>{bars[0]?.label}</small>
        <small>{bars.at(-1)?.label}</small>
      </div>
      <div aria-live="polite">
        {active.label} ·{' '}
        <strong>
          {active.value} {unit}
        </strong>
        {unit !== 'businesses' && <> · {active.count} tickets</>}
      </div>
    </details>
  );
}
