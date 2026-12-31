import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandSound } from './command-sound';
import { ApiError } from './api-error';
import { workspaceRequest } from './workspace-request';
import {
  changeSounds,
  connectSounds,
  defaultSounds,
  muted,
  playFeedback,
  previewSound,
  readSounds,
  soundState,
} from './sound-feedback';

const tickets = 'travel/ticketing/documents';
const account = 'accounting/accounts';
const scope = { actorId: 'a', companyId: 'c', generation: 'g', tenantId: 't' };
describe('confirmed outcomes', () => {
  it.each([
    [account, 'POST', {}, {}, 'added'],
    [account + '/id', 'PATCH', {}, {}, 'updated'],
    ['operations/calendar/id', 'DELETE', {}, {}, 'deleted'],
    ['accounting/journal-workflows', 'POST', {}, {}, 'saved'],
    [tickets, 'POST', { recordReceipt: true }, { status: 'pending_accounting' }, 'saved'],
    [tickets, 'PATCH', { correctReceipt: true }, { status: 'draft' }, 'updated'],
    [
      'business/expenses',
      'POST',
      { action: 'archive-preset', operationId: 'operation' },
      {},
      'deleted',
    ],
    [
      'accounting/payment-approvals/id/decision',
      'POST',
      { decision: 'approve' },
      { state: 'awaiting_second' },
      'submitted',
    ],
    [
      tickets,
      'POST',
      { postVoucher: true, draft: { kind: 'receipt' } },
      { status: 'draft' },
      'saved',
    ],
    [tickets, 'POST', { recordReceipt: true }, { journalId: 'j' }, 'posted'],
    [tickets, 'POST', { draft: { kind: 'receipt' } }, { journalId: 'j' }, 'received'],
    [tickets + '/id/submit', 'POST', {}, { status: 'pending' }, 'submitted'],
    [tickets + '/id/post', 'POST', {}, {}, undefined],
    ['travel/ticketing/refunds/id/post', 'POST', {}, { journalId: 'j' }, 'refunded'],
    ['travel/ticketing/refunds/id/approve', 'POST', {}, {}, 'approved'],
    ['accounting/payment-approvals/id/decision', 'POST', { decision: 'reject' }, {}, 'rejected'],
    [
      'accounting/payment-approvals/id/decision',
      'POST',
      { decision: 'approve' },
      { status: 'posting_blocked' },
      'error',
    ],
    [
      'accounting/payment-approvals/id/decision',
      'POST',
      { decision: 'approve' },
      { status: 'posted' },
      'posted',
    ],
    ['business/payroll/preview', 'POST', { operationId: 'k' }, {}, undefined],
    ['business/payroll', 'POST', { operationId: 'k', action: 'preview' }, {}, undefined],
    ['travel/ticketing/masters', 'GET', {}, {}, undefined],
    ['travel/ticketing/refunds/search', 'POST', { operationId: 'k' }, {}, undefined],
    ['local/seri', 'POST', { action: 'sync' }, {}, undefined],
    ['accounting/accounts', 'POST', { operationId: 'k' }, { success: false }, 'error'],
  ] as const)('checks %s %s %j %j', (path, method, input, result, cue) => {
    expect(commandSound(path, method, input, result)).toBe(cue);
  });
});

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup() {
  const tones: number[] = [];
  const storage = new Map<string, string>();
  const browser = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, v: string) => storage.set(key, v),
    },
    setTimeout,
    clearTimeout,
  });
  class FakeAudio {
    state = 'running';
    currentTime = 0;
    createGain() {
      const param = {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      };
      return { connect: vi.fn(), disconnect: vi.fn(), gain: param };
    }
    createOscillator() {
      return {
        connect: () => this.createGain(),
        start: vi.fn(),
        stop: vi.fn(),
        frequency: {
          setValueAtTime(hz: number) {
            tones.push(hz);
          },
          exponentialRampToValueAtTime: vi.fn(),
        },
      };
    }
    suspend() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.stubGlobal('AudioContext', FakeAudio);
  close = connectSounds(scope);
  browser.dispatchEvent(new Event('pointerdown'));
  return { tones, storage, browser };
}
describe('shared sound player', () => {
  it.each(['http', 'queued-action'] as const)(
    'waits for %s and never replays one operation',
    async (transport) => {
      vi.useFakeTimers();
      const { tones } = setup();
      const options = { method: 'POST', body: { operationId: 'op1', recordReceipt: true } };
      let confirm: (value: { journalId: string }) => void = () => {
        throw new Error('No request');
      };
      const pending = new Promise<{ journalId: string }>((resolve) => {
        confirm = resolve;
      });
      const send = vi.fn(() => pending);
      const run = () => workspaceRequest('g', tickets, 'c', options, send, transport);
      const request = run();
      expect(tones).toEqual([]);
      confirm({ journalId: 'j' });
      await expect(request).resolves.toEqual({ journalId: 'j' });
      expect(tones).toEqual([580, 920]);
      await run();
      playFeedback('saved', scope, 'op1');
      expect(tones).toHaveLength(2);
      const failure = new ApiError(422, 'INVALID_INPUT');
      await expect(
        workspaceRequest('g', tickets, 'c', options, () => Promise.reject(failure), transport),
      ).rejects.toBe(failure);
      expect(tones).toEqual([580, 920, 390]);
      vi.advanceTimersByTime(550);
      const outage = new ApiError(503, 'UNAVAILABLE');
      const fail = vi.fn(() => Promise.reject(outage));
      await expect(workspaceRequest('g', tickets, 'c', options, fail, transport)).rejects.toBe(
        outage,
      );
      expect(fail).toHaveBeenCalledTimes(1);
      expect(tones.slice(-2)).toEqual([320, 280]);
    },
  );
  it('ignores stale responses, hidden tabs and bursts', () => {
    const { tones } = setup();
    playFeedback('saved', { ...scope, generation: 'old' });
    playFeedback('saved', { ...scope, companyId: 'other' });
    playFeedback('saved');
    playFeedback('saved');
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    playFeedback('chat');
    expect(tones).toEqual([720]);
  });
  it('remembers a staff preference per company without saving session or transaction information', () => {
    const { tones, storage, browser } = setup();
    changeSounds({ volume: 60, disabled: ['posted'] });
    playFeedback('posted');
    expect(tones).toEqual([]);
    previewSound('posted');
    expect(tones).toHaveLength(2);
    expect([...storage.keys()]).toEqual(['erp.sounds.v1:t:c:a']);
    close = connectSounds({ ...scope, actorId: 'b' });
    expect(soundState().prefs).toEqual(defaultSounds);
    close = connectSounds({ ...scope, companyId: 'other' });
    expect(soundState().prefs).toEqual(defaultSounds);
    close = connectSounds({ ...scope, generation: 'new' });
    expect(soundState().prefs.volume).toBe(60);
    browser.dispatchEvent(new Event('keydown'));
    changeSounds({ enabled: false });
    previewSound('saved');
    playFeedback('received');
    expect(tones).toHaveLength(2);
  });
  it('resumes when quiet mode ends, respecting muted individual events', () => {
    vi.useFakeTimers();
    const { tones } = setup();
    changeSounds({ quietUntil: Date.now() + 3600000, disabled: ['added'] });
    playFeedback('chat');
    previewSound('posted');
    expect(tones).toEqual([]);
    vi.advanceTimersByTime(3600002);
    expect(muted(soundState().prefs)).toBe(false);
    playFeedback('added');
    playFeedback('saved');
    expect(tones).toEqual([720]);
  });
  it('works when storage or audio is blocked and sanitizes saved preferences', async () => {
    const { browser } = setup();
    expect(readSounds('{')).toEqual(defaultSounds);
    expect(readSounds('{"volume":500,"enabled":"false","disabled":["unknown"]}')).toEqual(
      defaultSounds,
    );
    vi.stubGlobal('AudioContext', undefined);
    browser.localStorage.getItem = () => {
      throw Error('Blocked');
    };
    browser.localStorage.setItem = () => {
      throw Error('Blocked');
    };
    close = connectSounds(scope);
    changeSounds({ volume: 33 });
    expect(soundState()).toMatchObject({ unavailable: true, temporary: true });
    await expect(
      workspaceRequest('g', account, 'c', { method: 'POST' }, () => Promise.resolve({ id: 'new' })),
    ).resolves.toEqual({ id: 'new' });
  });
});
