import { createRemoteJWKSet, jwtVerify } from 'jose';
import { site } from './profile.mjs';

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
};
export const deny = (status: number) => new Response(null, { status, headers: privateHeaders });

interface Staging {
  ACCESS_ISSUER?: string;
  ACCESS_AUDIENCE?: string;
  RELEASE?: string;
  MALAYSIA: {
    getByName: (name: string) => { fetch: (request: Request) => Promise<Response> };
  };
}

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
let issuer: string | undefined;
async function verify(request: Request, env: Staging): Promise<boolean> {
  const audience = env.ACCESS_AUDIENCE;
  const domain = env.ACCESS_ISSUER;
  const assertion = request.headers.get('cf-access-jwt-assertion');
  if (
    !audience ||
    !/^[a-f0-9]{64}$/.test(audience) ||
    !domain ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain) ||
    !assertion ||
    assertion.length > 16384
  ) {
    return false;
  }
  if (!keys || issuer !== domain) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', domain), { timeoutDuration: 4000 });
    issuer = domain;
  }
  const { payload } = await jwtVerify(assertion, keys, {
    algorithms: ['RS256'],
    audience,
    issuer: domain,
    requiredClaims: ['exp', 'iat', 'sub'],
  });
  return payload.type === 'app' && Boolean(payload.sub);
}

function permitted(request: Request) {
  const { origin, pathname } = new URL(request.url);
  const headers = request.headers;
  if (origin !== site || headers.has('upgrade') || headers.has('authorization')) return false;
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (
    !read &&
    (headers.get('origin') !== site ||
      ![null, 'same-origin'].includes(headers.get('sec-fetch-site')))
  )
    return false;
  if (pathname === '/client-demo') return read || request.method === 'POST';
  if (
    pathname === '/' ||
    pathname === '/sign-in' ||
    pathname === '/reset-password' ||
    /^\/workspace(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(pathname) ||
    /^\/_next\/static\/(?:[a-zA-Z0-9()_~./[\]-]|%5[BbDd])+$/.test(pathname)
  )
    return read;
  // Next's session route and its enumerated ERP BFF are the only JSON surfaces.
  if (pathname === '/api/session' || /^\/api\/erp(?:\/[a-zA-Z0-9_-]+)+$/.test(pathname)) {
    const methods = pathname === '/api/session' ? ['POST'] : ['POST', 'PATCH', 'PUT'];
    return (
      read ||
      (methods.includes(request.method) &&
        headers.get('x-erp-action') === 'same-origin' &&
        /^application\/json(?:;|$)/i.test(headers.get('content-type') ?? ''))
    );
  }
  return false;
}

function sanitize(request: Request) {
  const headers = new Headers();
  for (const key of [
    'accept',
    'accept-language',
    'content-type',
    'origin',
    'sec-fetch-site',
    'x-correlation-id',
    'x-erp-action',
    'x-workspace-session',
    'rsc',
    'next-router-state-tree',
    'next-router-prefetch',
    'next-router-segment-prefetch',
    'next-url',
  ]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  const action = request.headers.get('next-action');
  if (action && new URL(request.url).pathname === '/client-demo')
    headers.set('next-action', action);
  const cookies = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => /^(__Host-erp-workspace=[a-zA-Z0-9_-]+|erp-client-walkthrough=sample)$/.test(c));
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  headers.set('x-forwarded-host', new URL(site).host);
  headers.set('x-forwarded-proto', 'https');
  headers.set('x-forwarded-port', '443');
  return new Request(request, { headers, redirect: 'manual' });
}

export async function handle(request: Request, env: Staging): Promise<Response> {
  if (!permitted(request)) return deny(404);
  if (!env.RELEASE || !/^[a-f0-9]{64}$/.test(env.RELEASE)) return deny(503);
  if (!(await verify(request, env).catch(() => false))) return deny(403);
  try {
    // One object per reviewed image. No customer identifier or URL selects an instance.
    const target = env.MALAYSIA.getByName('my-staging-' + env.RELEASE);
    const upstream = await target.fetch(sanitize(request));
    const response = new Response(upstream.body, upstream);
    const location = response.headers.get('location');
    if (location && new URL(location, site).origin !== site) return deny(502);
    for (const [key, value] of Object.entries(privateHeaders)) response.headers.set(key, value);
    return response;
  } catch {
    // A lost response may already have committed a write. Never retry here.
    return deny(503);
  }
}
