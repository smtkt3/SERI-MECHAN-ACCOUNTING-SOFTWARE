import { timingSafeEqual } from 'node:crypto';
import { sabreEnsRelaySchema } from '@erp/contracts';
import { z } from 'zod';
import { parseSabreEnsXml } from '@/shared/server/sabre-ens';

const signature = /^[0-9a-f]{64}$/;
const maxBytes = 64 * 1024;
const tokenShape = z.object({
  access_token: z.string().min(10),
  expires_in: z.number().positive(),
});
type Relay = z.output<typeof sabreEnsRelaySchema>;
interface Bearer {
  value: string;
  until: number;
}
let bearer: Bearer | undefined;
let renew: Promise<Bearer> | undefined;

function status(code: number) {
  return new Response(null, { status: code, headers: { 'cache-control': 'no-store' } });
}

async function permitted(params: Promise<{ token: string }>) {
  const expected = process.env.SABRE_ENS_CALLBACK_TOKEN;
  const { token } = await params;
  if (!expected || !signature.test(expected) || !signature.test(token)) return false;
  return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(expected, 'hex'));
}

async function body(request: Request) {
  if (!request.body || (request.headers.get('content-encoding') ?? 'identity') !== 'identity')
    throw new Error('Invalid body');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      throw new Error('ENS payload too large');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

async function authenticate(relay: Relay) {
  if (bearer && bearer.until > Date.now()) return bearer;
  renew ??= (async () => {
    const response = await fetch(relay.authOrigin + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
      headers: { apikey: relay.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: relay.email, password: relay.password }),
    });
    if (!response.ok) throw new Error('ENS relay authentication failed');
    const token = tokenShape.parse(await response.json());
    bearer = { value: token.access_token, until: Date.now() + (token.expires_in - 20) * 1000 };
    return bearer;
  })().finally(() => {
    renew = undefined;
  });
  return renew;
}

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  return (await permitted(params)) && process.env.SABRE_ENS_RELAY
    ? new Response('OK', { status: 202, headers: { 'cache-control': 'no-store' } })
    : status(404);
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!(await permitted(params)) || !process.env.SABRE_ENS_RELAY) return status(404);
  let event;
  try {
    event = parseSabreEnsXml(await body(request));
  } catch {
    return status(400);
  }
  try {
    const relay = sabreEnsRelaySchema.parse(JSON.parse(process.env.SABRE_ENS_RELAY));
    if (
      process.env.ERP_WEB_SYNTHETIC !== '1' &&
      [relay.apiOrigin, relay.authOrigin].some((origin) => !origin.startsWith('https://'))
    )
      return status(503);
    const auth = await authenticate(relay);
    const response = await fetch(relay.apiOrigin + '/api/v1/travel/ticketing/sabre/ens/notify', {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
      headers: {
        authorization: 'Bearer ' + auth.value,
        'content-type': 'application/json',
        'x-tenant-id': relay.tenantId,
        'x-company-id': relay.companyId,
      },
      body: JSON.stringify(event),
    });
    if (response.status === 401 && bearer === auth) bearer = undefined;
    if (response.status === 202) return status(202);
    return status(response.status === 403 ? 403 : 503);
  } catch {
    return status(503);
  }
}
