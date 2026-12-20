// Same-container namespace only. The public gateway denies this private path.
export async function GET() {
  if (!['MY', 'BD'].includes(process.env.ERP_ACCESS_MAIL ?? ''))
    return new Response(null, { status: 403 });
  const r = await fetch('http://127.0.0.1:54879/api/v1/health/ready', {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(4500),
  }).catch(() => null);
  await r?.body?.cancel();
  return new Response(null, {
    status: r?.ok ? 200 : 503,
    headers: { 'cache-control': 'no-store' },
  });
}
export async function POST(req: Request) {
  const site = process.env.ERP_ACCESS_MAIL;
  if (
    !['MY', 'BD'].includes(site ?? '') ||
    !/^127\.0\.0\.1:(54880|4868)$/.test(req.headers.get('host') ?? '')
  )
    return new Response(null, { status: 403 });
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const k of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) {
    const v = req.headers.get(k);
    if (!v) return new Response(null, { status: 403 });
    headers.set(k, v);
  }
  const raw = await req.text();
  if (raw.length > 65536) return new Response(null, { status: 413 });
  const r = await fetch('http://seritrip-private-edge-gate-1:8108/' + site + '/hook', {
    method: 'POST',
    body: raw,
    headers,
    signal: AbortSignal.timeout(4600),
    cache: 'no-store',
    redirect: 'error',
  }).catch(() => null);
  return Response.json(
    r?.ok ? {} : { error: { http_code: 403, message: 'Mail not available for this identity.' } },
    { status: r?.ok ? 200 : 403 },
  );
}
