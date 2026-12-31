import { it, expect, vi } from 'vitest';
import { ApiError } from '@/shared/api-error';
import { resolvePosting } from './voucher-recovery';

const first = { operationId: 'first', draft: 'original' };
const edited = { operationId: 'next', draft: 'edited' };
const absent = () => new ApiError(404, 'VOUCHER_POSTING_ABSENT');
it('pins the original operation across an immediate miss and a late commit', async () => {
  const pending = { current: null };
  const status = vi.fn();
  const send = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(503, 'ERP_UNAVAILABLE'))
    .mockRejectedValueOnce(absent())
    .mockResolvedValueOnce('posted');
  await expect(resolvePosting(first, pending, send, status)).rejects.toMatchObject({
    code: 'WORKFLOW_POSTING_UNRESOLVED',
  });
  expect(pending.current).toEqual(first);
  await expect(resolvePosting(edited, pending, send, status)).resolves.toBe('posted');
  expect(send.mock.calls).toEqual([
    [first],
    [{ ...first, checkOnly: true }],
    [{ ...first, checkOnly: true }],
  ]);
  expect(status).toHaveBeenCalledWith(true);
});
it('only releases a missing operation on a separate explicit check', async () => {
  const pending = { current: first };
  const send = vi.fn().mockRejectedValue(absent());
  await expect(resolvePosting(edited, pending, send, vi.fn())).rejects.toMatchObject({
    code: 'VOUCHER_POSTING_ABSENT',
  });
  expect(send.mock.calls).toEqual([[{ ...first, checkOnly: true }]]);
  expect(pending.current).toBeNull();
});
it('does not retry an admission refusal', async () => {
  const send = vi.fn().mockRejectedValue(new ApiError(429, 'CAPACITY_BUSY'));
  await expect(resolvePosting(first, { current: null }, send, vi.fn())).rejects.toMatchObject({
    status: 429,
  });
  expect(send).toHaveBeenCalledTimes(1);
});
