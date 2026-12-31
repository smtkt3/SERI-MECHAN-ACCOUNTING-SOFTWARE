import { webSettings } from '@/shared/server/settings';

// Railway forwards only this authenticated management endpoint. Never proxy
// browser cookies, caller-selected URLs or proxy headers to the private API.
async function relay(req: Request) {
  if (
    process.env.ERP_SUBSCRIBER_RELAY !== '1' ||
    process.env.ERP_WEB_USERNAME_DOMAIN !== 'subscriber.serimechan.localhost'
  )
    return new Response(null, { status: 404 });
  const bearer = req.headers.get('authorization') ?? '';
  if (!/^Bearer [\w.-]{20,8192}$/.test(bearer) || req.headers.has('origin'))
    return new Response(null, { status: 403 });
  const post = req.method === 'POST';
  if (
    post &&
    (!req.headers.get('content-type')?.startsWith('application/json') ||
      !req.headers.get('content-length') ||
      !(Number(req.headers.get('content-length')) <= 16384))
  )
    return new Response(null, { status: 413 });
  const api = webSettings().api;
  if (api !== 'http://127.0.0.1:3001') return new Response(null, { status: 503 });
  try {
    // Only fixed, authenticated operator endpoints in the desktop installation.
    const channel = new URL(req.url).searchParams.get('channel');
    const suffix =
      channel === null
        ? ''
        : channel === 'eligibility' && !post
          ? '/operator-eligibility'
          : channel === 'workspace' && post
            ? '/client-control'
            : channel === 'delegated' && post
              ? '/delegated'
              : null;
    if (suffix === null || (suffix && process.env.ERP_SUBSCRIBER_LOCAL_SUPABASE !== '1'))
      return new Response(null, { status: 404 });
    const response = await fetch(api + '/api/v1/subscriptions' + suffix, {
      method: post ? 'POST' : 'GET',
      headers: { authorization: bearer, ...(post ? { 'Content-Type': 'application/json' } : {}) },
      ...(post ? { body: await req.text() } : {}),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(32000),
    });
    return new Response(response.body, {
      status: response.status,
      headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
export const GET = relay;
export const POST = relay;
