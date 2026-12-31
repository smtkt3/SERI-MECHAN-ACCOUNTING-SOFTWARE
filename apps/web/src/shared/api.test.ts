import { afterEach, describe, expect, it, vi } from 'vitest';
import { erp } from './api';

describe('workspace request recovery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('recovers a transient read once within the original session and company', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 'ERP_UNAVAILABLE' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal('fetch', read);
    await expect(
      erp('generation', 'operations/exceptions', { tenantId: 'tenant', companyId: 'hq' }),
    ).resolves.toEqual({ items: [] });
    expect(read).toHaveBeenCalledTimes(2);
    const [first, second] = read.mock.calls;
    expect(second?.[0]).toBe(first?.[0]);
    expect(second?.[1].headers['x-workspace-session']).toBe('generation');
  });

  it('treats a broken successful JSON response as a failed read and accepts an empty 204', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(new Response('{'))
      .mockResolvedValueOnce(new Response('{'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', read);
    await expect(erp('generation', 'document')).rejects.toMatchObject({
      code: 'INVALID_SERVICE_RESPONSE',
    });
    await expect(erp('generation', 'document')).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it.each(['POST', 'PATCH', 'PUT'])('never replays a failed %s request', async (method) => {
    const write = vi.fn().mockRejectedValue(new TypeError('Connection interrupted'));
    vi.stubGlobal('fetch', write);
    await expect(
      erp('generation', 'document', undefined, {}, { method, body: {} }),
    ).rejects.toMatchObject({ code: 'ERP_UNAVAILABLE' });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('cancels during recovery and never repeats a throttled read', async () => {
    const controller = new AbortController();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 429 }));
    vi.stubGlobal('fetch', fetcher);
    const read = erp('generation', 'document', undefined, {}, { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 10);
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    await expect(erp('generation', 'document')).rejects.toMatchObject({ status: 429 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not multiply an exhausted session check into more attempts', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 'AUTH_UNAVAILABLE' }, { status: 503 }));
    vi.stubGlobal('fetch', read);
    await expect(erp('generation', 'document')).rejects.toMatchObject({ status: 503 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('stops if the read is cancelled or access is denied', async () => {
    const controller = new AbortController();
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 403 }))
      .mockImplementationOnce(() => {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      });
    vi.stubGlobal('fetch', read);
    await expect(erp('generation', 'document')).rejects.toMatchObject({ status: 403 });
    await expect(
      erp('generation', 'document', undefined, {}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
