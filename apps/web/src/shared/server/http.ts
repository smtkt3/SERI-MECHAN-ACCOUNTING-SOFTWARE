import 'server-only';
import { webSettings } from './settings';

import { recordFailure, requestId } from './request-trace';

export function problem(status: number, code: string, error?: unknown) {
  recordFailure(status, code, error);
  return Response.json(
    { status, code, correlationId: requestId() },
    { status, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

export function protectsMutation(request: Request) {
  return (
    request.headers.get('origin') === webSettings().app &&
    request.headers.get('x-erp-action') === 'same-origin' &&
    !['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site') ?? '')
  );
}

export async function requestJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader || !request.headers.get('content-type')?.startsWith('application/json')) return null;
  const decode = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 640_000) {
        await reader.cancel();
        return null;
      }
      text += decode.decode(value, { stream: true });
    }
    return JSON.parse(text + decode.decode()) as unknown;
  } catch {
    return null;
  }
}

export function safeReturn(value: string | null | undefined) {
  return value && /^\/workspace(?:\/[a-zA-Z0-9-]+)*\/?$/.test(value) ? value : '/workspace';
}
