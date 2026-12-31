'use client';
import { useEffect, useState } from 'react';
const defaults = { model: true, recent: true, alerts: true };
type Pref = typeof defaults;
export function settings(raw: string | null): Pref {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<Pref> | null;
    if (
      v &&
      typeof v.model === 'boolean' &&
      typeof v.recent === 'boolean' &&
      typeof v.alerts === 'boolean'
    )
      return { model: v.model, recent: v.recent, alerts: v.alerts };
  } catch {
    /* corrupt preferences are ignored */
  }
  return defaults;
}
export function useControls(key: string) {
  const [state, set] = useState(defaults),
    [temporary, warn] = useState(false),
    [count, bump] = useState(0);
  useEffect(() => {
    function load() {
      try {
        set(settings(localStorage.getItem(key)));
      } catch {
        warn(true);
      }
    }
    load();
    window.addEventListener('storage', load);
    return () => {
      window.removeEventListener('storage', load);
    };
  }, [key]);
  function toggle(k: keyof Pref) {
    const next = { ...state, [k]: !state[k] };
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      warn(true);
    }
  }
  return {
    ...state,
    count,
    temporary,
    toggle,
    used: () => {
      bump((v) => v + 1);
    },
  };
}
export function AssistantControls({
  value,
  clear,
}: {
  value: ReturnType<typeof useControls>;
  clear: () => void;
}) {
  return (
    <details style={{ marginBlock: 8, fontSize: 13 }}>
      <summary style={{ cursor: 'pointer' }}>Assistant settings</summary>
      {(['model', 'recent', 'alerts'] as const).map((k, i) => (
        <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBlock: 8 }}>
          <input
            type="checkbox"
            style={{ width: 16, minHeight: 16, height: 16 }}
            checked={value[k]}
            onChange={() => {
              value.toggle(k);
              clear();
            }}
          />
          {
            [
              'Local language suggestions',
              'Save my conversations on this system',
              'Show priority alerts',
            ][i]
          }
        </label>
      ))}
      <small>
        {value.count} questions this session ·{' '}
        {value.temporary ? 'Settings temporary' : 'Settings on this device'} · No cloud AI
      </small>
    </details>
  );
}
