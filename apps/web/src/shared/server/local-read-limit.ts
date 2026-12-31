import 'server-only';

// Both local workspaces use small API pools. Reserve headroom for submissions.
// Slots only regulate admission. They never share a session or a response.
export class ReadSlots {
  private active = 0;
  private readonly waiting = new Set<() => void>();
  constructor(private readonly capacity: number) {}

  async run<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.active < this.capacity) this.active++;
    else {
      if (this.waiting.size >= 48) throw new Error('Local read queue full');
      await new Promise<void>((resolve, reject) => {
        const enter = () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          this.waiting.delete(enter);
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('Read cancelled', 'AbortError'),
          );
        };
        this.waiting.add(enter);
        signal.addEventListener('abort', cancel, { once: true });
      });
    }
    try {
      signal.throwIfAborted();
      return await read();
    } finally {
      // Transfer this slot before waking the oldest waiter.
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else this.active--;
    }
  }
}

const state = globalThis as typeof globalThis & {
  erpLocalReads?: ReadSlots;
  erpLocalPasswords?: ReadSlots;
  erpLocalUsers?: ReadSlots;
  erpLocalStartup?: ReadSlots;
};

// Password verification is CPU intensive on a shared demo host. A small, separate
// queue keeps a burst of new logins from starving already authenticated users.
// The caller's original deadline includes waiting. Never retry the exchange.
export function localPasswordGrant<T>(signal: AbortSignal, grant: () => Promise<T>) {
  return (state.erpLocalPasswords ??= new ReadSlots(2)).run(signal, grant);
}

// Keep bursts of identity rechecks out of the password queue.
export function localUserRead<T>(signal: AbortSignal, read: () => Promise<T>) {
  return (state.erpLocalUsers ??= new ReadSlots(4)).run(signal, read);
}

// Next compiles the shell and route handlers separately in the same process.
// Queue only local GETs, counting the wait against the original deadline.
export async function workspaceFetch(
  destination: URL | string,
  init: RequestInit & { signal: AbortSignal },
  synthetic: boolean,
  active: () => Promise<boolean>,
  startup = false,
) {
  if (!synthetic || (init.method && init.method !== 'GET')) return fetch(destination, init);
  const slots = (state.erpLocalReads ??= new ReadSlots(4));
  const read = () =>
    slots.run(init.signal, async () => {
      if (!(await active())) return new Response(null, { status: 401 });
      init.signal.throwIfAborted();
      return fetch(destination, init);
    });
  if (
    !startup ||
    init.body ||
    !['/api/v1/me', '/api/v1/me/permissions', '/api/v1/me/companies'].includes(
      new URL(destination).pathname,
    )
  )
    return read();
  // Cold local membership queries can hit PostgreSQL's statement deadline.
  // Limit concurrent startup queries and retry only a transient, read-only
  // failure once. Never reuse another user's result, retry a denial, send a
  // password again, or extend the caller's overall deadline.
  const startupSlots = (state.erpLocalStartup ??= new ReadSlots(2));
  const attempt = () => startupSlots.run(init.signal, read);
  try {
    const first = await attempt();
    if (![500, 502, 503, 504].includes(first.status)) return first;
    await first.body?.cancel().catch(() => undefined);
  } catch (error) {
    if (!(error instanceof TypeError) || init.signal.aborted) throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 200 + Math.floor(Math.random() * 200)));
  return attempt();
}
