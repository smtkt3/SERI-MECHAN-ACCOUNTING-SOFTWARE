// A short earcon identifies an outcome. No recorded media, remote requests or business data.
export const soundGroups = {
  changes: 'Record changes',
  transactions: 'Transactions & approvals',
  notifications: 'Notifications',
  chat: 'Staff chat',
  alerts: 'Errors & reminders',
};

type Group = keyof typeof soundGroups;
type Pattern = readonly [label: string, group: Group, pitch: number, secondPitch?: number];
export const cues = {
  added: ['Added', 'changes', 640, 850],
  saved: ['Saved', 'changes', 720],
  updated: ['Updated', 'changes', 590],
  deleted: ['Deleted', 'changes', 550, 380],
  exported: ['Export ready', 'changes', 810],
  submitted: ['Submitted', 'transactions', 490, 590],
  posted: ['Posted to ledger', 'transactions', 580, 920],
  received: ['Payment received', 'transactions', 760, 1020],
  refunded: ['Refund posted', 'transactions', 840, 610],
  approved: ['Approved', 'transactions', 670, 800],
  rejected: ['Rejected', 'transactions', 460, 320],
  notification: ['New inbox item', 'notifications', 920],
  chat: ['New message', 'chat', 800, 690],
  validation: ['Check input', 'alerts', 390],
  error: ['Action failed', 'alerts', 320, 280],
  session: ['Session warning', 'alerts', 490, 490],
} as const satisfies Record<string, Pattern>;
export type Cue = keyof typeof cues;
export const cueKeys = Object.keys(cues) as Cue[];
export const groupKeys = Object.keys(soundGroups) as Group[];
interface Preferences {
  enabled: boolean;
  quietUntil: number;
  volume: number;
  disabled: Cue[];
}
export const defaultSounds: Preferences = {
  enabled: true,
  quietUntil: 0,
  volume: 25,
  disabled: [],
};
export function readSounds(value: string | null): Preferences {
  if (!value) return defaultSounds;
  try {
    const data: unknown = JSON.parse(value);
    if (!data || typeof data !== 'object') return defaultSounds;
    const raw = data as Record<string, unknown>;
    const disabled = raw.disabled;
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      volume:
        typeof raw.volume === 'number' &&
        Number.isInteger(raw.volume) &&
        raw.volume >= 0 &&
        raw.volume <= 100
          ? raw.volume
          : defaultSounds.volume,
      quietUntil:
        typeof raw.quietUntil === 'number' &&
        raw.quietUntil > Date.now() &&
        raw.quietUntil <= Date.now() + 3600000
          ? raw.quietUntil
          : 0,
      disabled: Array.isArray(disabled) ? cueKeys.filter((key) => disabled.includes(key)) : [],
    };
  } catch {
    return defaultSounds;
  }
}
export function muted(p: Preferences) {
  return !p.enabled || p.quietUntil > Date.now() || !p.volume;
}
interface Session {
  generation: string;
  companyId: string;
}
type Scope = Session & { actorId: string; tenantId: string };
export interface State {
  prefs: Preferences;
  temporary: boolean;
  unavailable: boolean;
}
const initial: State = { prefs: defaultSounds, temporary: false, unavailable: false };
let state = initial;
const listeners = new Set<() => void>();
export function listenSounds(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const soundState = () => state;
export const soundServerState = () => initial;
function publish(update: Partial<State>) {
  state = { ...state, ...update };
  listeners.forEach((fn) => {
    fn();
  });
}
let active: ReturnType<typeof createPlayer> | undefined;
export function connectSounds(scope: Scope) {
  active?.close();
  const player = createPlayer(scope);
  active = player;
  return () => {
    if (active === player) {
      active = undefined;
      player.close();
    }
  };
}
export function changeSounds(update: Partial<Preferences>) {
  active?.change({ ...state.prefs, ...update });
}
export function playFeedback(cue: Cue, scope?: Session, operation?: string) {
  // This boundary is deliberately independent of mutation completion and retries.
  try {
    active?.play(cue, scope, operation, false);
  } catch {
    /* Optional audio must never interrupt work. */
  }
}
export function previewSound(cue: Cue) {
  active?.play(cue, undefined, undefined, true);
}
function createPlayer(scope: Scope) {
  const key = ['erp.sounds.v1', scope.tenantId, scope.companyId, scope.actorId].join(':');
  let timer: number | undefined;
  let context: AudioContext | undefined;
  let closed = false;
  let output: GainNode | undefined;
  const heard = new Set<string>();
  const last = new Map<Cue, number>();
  function apply(prefs: Preferences, temporary = false) {
    window.clearTimeout(timer);
    if (prefs.quietUntil > Date.now()) {
      timer = window.setTimeout(
        () => {
          apply({ ...prefs, quietUntil: 0 }, temporary);
        },
        prefs.quietUntil - Date.now() + 1,
      );
    }
    if (muted(prefs)) {
      output?.disconnect();
      if (context?.state === 'running') void context.suspend().catch(() => undefined);
    }
    publish({ prefs, temporary });
  }
  function load() {
    try {
      apply(readSounds(window.localStorage.getItem(key)));
    } catch {
      apply(defaultSounds, true);
    }
  }
  function sync(event: StorageEvent) {
    if (event.key === null || event.key === key) {
      load();
      if (context?.state === 'suspended' && !muted(state.prefs)) unlock();
    }
  }
  function change(prefs: Preferences) {
    try {
      window.localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      apply(prefs, true);
      return;
    }
    apply(prefs);
    if (!muted(prefs)) unlock();
  }
  function unavailable() {
    if (!closed) publish({ unavailable: true });
  }
  function unlock() {
    if (closed || muted(state.prefs)) return;
    try {
      context ??= new AudioContext();
      if (context.state === 'suspended') void context.resume().catch(unavailable);
      if (state.unavailable) publish({ unavailable: false });
    } catch {
      unavailable();
    }
  }
  function gesture() {
    if (context?.state !== 'running') unlock();
  }
  function play(cue: Cue, source: Session | undefined, id: string | undefined, preview: boolean) {
    if (
      closed ||
      (source && (scope.generation !== source.generation || scope.companyId !== source.companyId))
    )
      return;
    const prefs = state.prefs;
    if (!preview) {
      if (id) {
        if (heard.has(id)) return;
        heard.add(id);
        if (heard.size > 128) heard.delete(heard.values().next().value ?? '');
      }
      if (prefs.disabled.includes(cue) || document.visibilityState === 'hidden') return;
      const now = performance.now();
      const gap = cue === 'notification' || cue === 'chat' ? 1800 : 400;
      const key = cue === 'validation' ? 'error' : cue;
      if (now - (last.get(key) ?? -Infinity) < gap) return;
      last.set(key, now);
    }
    if (muted(prefs)) return;
    if (preview) unlock();
    if (context?.state !== 'running') {
      if (preview) unavailable();
      return;
    }
    try {
      const audio = context;
      const pattern: Pattern = cues[cue];
      output?.disconnect();
      const bus = audio.createGain();
      output = bus;
      bus.gain.value = (prefs.volume / 100) * 0.18;
      bus.connect(audio.destination);
      const pulse = (hz: number, when: number) => {
        const tone = audio.createOscillator();
        const envelope = audio.createGain();
        tone.frequency.setValueAtTime(hz, when);
        tone.frequency.exponentialRampToValueAtTime(hz * 0.97, when + 0.09);
        envelope.gain.setValueAtTime(0, when);
        envelope.gain.linearRampToValueAtTime(1, when + 0.009);
        envelope.gain.exponentialRampToValueAtTime(0.0001, when + 0.155);
        tone.connect(envelope).connect(bus);
        tone.onended = () => {
          tone.disconnect();
          envelope.disconnect();
        };
        tone.start(when);
        tone.stop(when + 0.16);
      };
      const start = audio.currentTime + 0.004;
      pulse(pattern[2], start);
      if (pattern[3]) pulse(pattern[3], start + 0.098);
    } catch {
      unavailable();
    }
  }
  publish({ ...initial, unavailable: typeof AudioContext === 'undefined' });
  load();
  window.addEventListener('storage', sync);
  window.addEventListener('pointerdown', gesture, true);
  window.addEventListener('keydown', gesture, true);
  return {
    play,
    change,
    close() {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener('storage', sync);
      window.removeEventListener('pointerdown', gesture, true);
      window.removeEventListener('keydown', gesture, true);
      output?.disconnect();
      if (context) void context.close().catch(() => undefined);
      state = initial;
    },
  };
}
