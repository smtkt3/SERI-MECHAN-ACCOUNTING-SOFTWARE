import { afterEach, expect, it, vi } from 'vitest';
import { infer } from '../../shared/server/seri-qwen';
import { interpret } from '../../shared/seri-conversation';
vi.mock('server-only', () => ({}));
vi.mock('node:fs/promises', () => ({
  readFile: async () => 'A'.repeat(64),
}));
const turn = { words: ['what', 'about', 'yesterday'], previous: 'tickets' };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('falls back to the last safe report if the model times out', async () => {
  vi.stubEnv('LOCALAPPDATA', 'synthetic');
  const request = vi.fn().mockRejectedValue(new DOMException('Deadline', 'TimeoutError'));
  vi.stubGlobal('fetch', request);
  const result = await infer(turn, 'MY');
  expect(result).toBeNull();
  expect(interpret(turn, result?.topic ?? 'unclear')).toBe('Tickets yesterday');
  if (['win32', 'linux'].includes(process.platform)) expect(request).toHaveBeenCalledTimes(1);
});
it('rejects incomplete responses, unapproved topics and extraneous generated content', async () => {
  vi.stubEnv('LOCALAPPDATA', 'synthetic');
  for (const item of [
    { topic: 'support' },
    { topic: 'tickets', html: 'hello' },
    { topic: 'https://invalid.test' },
  ]) {
    const request = vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(item) } }],
      }),
    );
    vi.stubGlobal('fetch', request);
    expect(await infer(turn, 'MY')).toBeNull();
    if (['win32', 'linux'].includes(process.platform)) expect(request).toHaveBeenCalledTimes(1);
  }
});
it('accepts only a completed, permitted single topic even on the faster decoder', async () => {
  vi.stubEnv('LOCALAPPDATA', 'synthetic');
  for (const result of [
    { content: 'support' },
    { content: 'tickets', stopped_limit: true },
    { content: 'tickets https://invalid.test' },
    { content: 'tickets' },
  ]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(result)));
    const response = await infer(turn, 'MY');
    if (
      result.content === 'tickets' &&
      !result.stopped_limit &&
      ['win32', 'linux'].includes(process.platform)
    )
      expect(response?.topic).toBe('tickets');
    else expect(response).toBeNull();
  }
});
it('shares concurrent identical classifications but isolates cancellation and scope', async () => {
  if (!['win32', 'linux'].includes(process.platform)) return;
  vi.stubEnv('LOCALAPPDATA', 'synthetic');
  const request = vi.fn().mockResolvedValue(Response.json({ content: 'tickets' }));
  vi.stubGlobal('fetch', request);
  const ac = new AbortController();
  const a = infer(turn, 'MY', ac.signal),
    b = infer(turn, 'MY'),
    c = infer(turn, 'ADMIN');
  ac.abort();
  expect(await c).toBeNull();
  expect(await a).toBeNull();
  expect((await b)?.topic).toBe('tickets');
  expect(request).toHaveBeenCalledTimes(1);
});
