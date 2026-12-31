'use client';
import { useEffect, useState } from 'react';
import { localDay } from './format';
export const deliveryTimes = ['09:00', '18:00'] as const;
type Slot = (typeof deliveryTimes)[number];
interface Preference {
  times: Slot[];
  read: string;
}
export function preferenceKey(actor: string, tenant: string, company: string, branch?: string) {
  return ['seri-brief.v1', actor, tenant, company, branch ?? 'home'].join(':');
}
export function loadPreference(raw: string | null): Preference {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (value && typeof value === 'object' && 'times' in value && Array.isArray(value.times)) {
      const list: unknown[] = value.times;
      return {
        times: deliveryTimes.filter((t) => list.includes(t)),
        read:
          'read' in value &&
          typeof value.read === 'string' &&
          /^\d{4}-\d{2}-\d{2}T(09|18):00$/.test(value.read)
            ? value.read
            : '',
      };
    }
  } catch {
    /* Invalid or obsolete browser preferences default to off. */
  }
  return { times: [], read: '' };
}
export function dueBrief(zone: string, p: Preference, now: Date) {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  const slot = deliveryTimes.filter((t) => p.times.includes(t) && t <= hour + ':59').at(-1);
  if (!slot) return '';
  const id = localDay(zone, now) + 'T' + slot;
  return id > p.read ? id : '';
}
export function useBriefing(zone: string, key?: string) {
  const [stored, change] = useState<{ key?: string; pref: Preference }>({
    pref: loadPreference(null),
  });
  const [now, tick] = useState<Date>();
  const [temporary, warn] = useState(false);
  useEffect(() => {
    function sync() {
      if (!key) return;
      try {
        change({ key, pref: loadPreference(localStorage.getItem(key)) });
      } catch {
        warn(true);
      }
    }
    function update() {
      tick(new Date());
    }
    function refresh(event: StorageEvent) {
      if (event.key === key || event.key === null) sync();
    }
    sync();
    update();
    const timer = window.setInterval(update, 30000);
    window.addEventListener('storage', refresh);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      window.removeEventListener('storage', refresh);
      document.removeEventListener('visibilitychange', update);
    };
  }, [key]);
  const pref = stored.key === key ? stored.pref : loadPreference(null);
  const due = now && pref.times.length ? dueBrief(zone, pref, now) : '';
  function save(next: Preference) {
    change({ key, pref: next });
    if (key)
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        warn(true);
      }
  }
  return {
    due,
    zone,
    times: pref.times,
    temporary: !key || temporary,
    toggle: (time: Slot) => {
      tick(new Date());
      save({
        ...pref,
        times: pref.times.includes(time)
          ? pref.times.filter((x) => x !== time)
          : [...pref.times, time],
      });
    },
    mark: () => {
      if (due) save({ ...pref, read: due });
    },
  };
}
export type Briefing = ReturnType<typeof useBriefing>;
export function BriefOptions({ schedule }: { schedule: Briefing }) {
  return (
    <div
      style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBlock: 8 }}
    >
      {deliveryTimes.map((t) => (
        <label
          key={t}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}
        >
          <input
            type="checkbox"
            style={{ width: 15, height: 15, minHeight: 15, margin: 0 }}
            checked={schedule.times.includes(t)}
            onChange={() => {
              schedule.toggle(t);
            }}
          />
          {t}
        </label>
      ))}
      <small>{schedule.zone}</small>
      <small style={{ width: '100%' }}>
        In-app reminders {schedule.temporary ? 'in this session' : 'on this browser'}. Open the
        latest briefing on return. No email is sent.
      </small>
    </div>
  );
}
