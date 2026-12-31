import { z } from 'zod';
import { clientLookupResult } from '@erp/contracts';

type Kind = 'booking' | 'payment';
const provider = z.strictObject({
  endpoint: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
      !url.hostname.endsWith('.local')
    );
  }),
  token: z
    .string()
    .min(16)
    .max(4096)
    .regex(/^[!-~]+$/),
});
const registry = z.record(
  z.uuid(),
  z.strictObject({ booking: provider.optional(), payment: provider.optional() }),
);
export function clientConnectors(id: string, config = process.env.ERP_CLIENT_CONNECTORS) {
  if (!config) return {};
  try {
    return registry.parse(JSON.parse(config))[id] ?? {};
  } catch {
    return {};
  }
}

// The adapter contract is read-only. Neither raw responses nor lookup keys go into history.
export async function checkClientConnector(id: string, kind: Kind, reference?: string) {
  const connection = clientConnectors(id)[kind];
  if (!connection) return null;
  try {
    const target = new URL(connection.endpoint);
    if (reference) target.searchParams.set('reference', reference);
    else target.searchParams.set('health', '1');
    const response = await fetch(target, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + connection.token, Accept: 'application/json' },
    });
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.startsWith('application/json')
    ) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    let content = '';
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const bytes: unknown = chunk.value;
      if (!(bytes instanceof Uint8Array)) {
        await reader.cancel();
        return null;
      }
      content += decoder.decode(bytes, { stream: true });
      if (content.length > 4096) {
        await reader.cancel();
        return null;
      }
    }
    const body: unknown = JSON.parse(content + decoder.decode());
    if (!reference) return z.strictObject({ ok: z.literal(true) }).parse(body);
    const row = clientLookupResult.parse(body);
    return row.kind === kind && row.reference === reference ? row : null;
  } catch {
    return null;
  }
}
