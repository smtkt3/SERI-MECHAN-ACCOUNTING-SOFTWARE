// Private rehearsal only. The tunnel shares this network namespace.
import Fastify from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { pathToFileURL } from 'node:url';
import { request } from 'node:http';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

const sites = new Map([
  ['my-staging.seritrip.com', ['MY', 'my', 54880, '__Host-erp-workspace']],
  ['bd-staging.seritrip.com', ['BD', 'bd', 4868, 'erp-bd-ui-workspace']],
  ['admin.seritrip.com', ['ADMIN', 'my', 4867, 'sm_platform_local']],
]);
const countryHosts = new Set(['my-staging.seritrip.com', 'bd-staging.seritrip.com']);
const recordsCookie = 'erp-bd-local-records';
const allowedCookies = (site, cookie) => (site === 'BD' ? [cookie, recordsCookie] : [cookie]);

// Keep sign-in counters in this process only. The only listener is in the
// connector's namespace. Never log or relay Cloudflare's client address.
function signInBudget() {
  const attempts = new Map();
  let reset = 0;
  return (host, address) => {
    const now = Date.now();
    if (now >= reset) {
      attempts.clear();
      reset = now + 60_000;
    }
    const key = host + '/' + (typeof address === 'string' && isIP(address) ? address : 'unknown');
    const count = attempts.get(key) ?? 0;
    if (count >= 15 || (!count && attempts.size >= 4096)) return false;
    attempts.set(key, count + 1);
    return true;
  };
}
const requestFields = [
  'accept',
  'content-type',
  'x-erp-action',
  'x-platform-action',
  'next-action',
  'next-router-state-tree',
  'next-router-prefetch',
  'rsc',
  'next-url',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'accept-language',
  'x-workspace-session',
  'x-correlation-id',
];
const responseFields = [
  'content-type',
  'content-security-policy',
  'content-disposition',
  'x-action-revalidated',
  'x-nextjs-revalidated',
  'vary',
  'retry-after',
  'x-correlation-id',
];
const readMethods = new Set(['GET', 'HEAD']);
const issuer = 'https://gentle-recipe-d528.cloudflareaccess.com';

// The destination is always a fixed private Docker address. Preserve the existing
// application's own origin validation with an explicit, fixed Host on that hop.
function privateRequest(url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const target = request(
      url,
      { method, headers: Object.fromEntries(headers), signal },
      (response) => {
        try {
          const resultHeaders = new Headers();
          for (let i = 0; i < response.rawHeaders.length; i += 2)
            resultHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
          const empty = method === 'HEAD' || [204, 205, 304].includes(response.statusCode);
          if (empty) response.resume();
          resolve(
            new Response(empty ? null : Readable.toWeb(response), {
              status: response.statusCode,
              headers: resultHeaders,
            }),
          );
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    );
    target.on('error', reject);
    target.end(body);
  });
}
export function createGate(
  settings,
  keys = createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs')),
  relay = privateRequest,
) {
  const mode = settings.COUNTRY_LOGIN ?? 'access';
  if (!['access', 'application'].includes(mode)) throw Error('Invalid country login mode.');
  const allowAttempt = signInBudget();
  const audiences = [...sites.values()].map(([site]) => settings['AUD_' + site]);
  if (
    !/^[^\s@,]+@[^\s@,]+$/.test(settings.OWNER_EMAIL ?? '') ||
    !audiences.every((x) => /^[a-f0-9]{64}$/i.test(x)) ||
    new Set(audiences).size !== 3
  )
    throw Error('Requires one owner email and three distinct Cloudflare Access audiences.');
  const gate = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 16 * 1024 * 1024,
    requestTimeout: 30000,
    connectionTimeout: 35000,
    routerOptions: { maxParamLength: 4096 },
    exposeHeadRoutes: false,
  });
  gate.removeAllContentTypeParsers();
  gate.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  gate.setErrorHandler((err, _req, reply) =>
    reply.code(err.statusCode === 413 ? 413 : 502).send('Request unavailable'),
  );
  gate.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'strict-transport-security': 'max-age=86400',
    });
    const host = req.headers.host;
    if (
      settings.mail &&
      host === 'my-staging.seritrip.com' &&
      req.method === 'POST' &&
      req.raw.url === '/api/email-events' &&
      !req.headers.origin &&
      !req.headers.cookie &&
      req.headers['svix-id']
    )
      return;
    const route = sites.get(host);
    const token = req.headers['cf-access-jwt-assertion'];
    const origin = 'https://' + host;
    const path = req.raw.url.split('?')[0];
    if (
      !route ||
      !path.startsWith('/') ||
      /\/\/|\\|%(?:2f|5c|2e|00|25)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path) ||
      /^\/(?:auth(?:\/|$)|cdn-cgi|__nextjs|_next(?!\/static\/))/i.test(path) ||
      (/^\/api(?:\/|$)/i.test(path) &&
        !(route[0] === 'MY' && /^\/api\/(?:session$|subscriber$|erp\/)/.test(path)) &&
        !(route[0] === 'ADMIN' && path === '/api/control' && req.method === 'POST')) ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (!readMethods.has(req.method) &&
        (req.headers.origin !== origin || req.headers['sec-fetch-site'] !== 'same-origin')) ||
      (route[0] === 'ADMIN' &&
        !readMethods.has(req.method) &&
        (path !== '/api/control' || req.method !== 'POST'))
    )
      return reply.code(403).send('Private staging');
    if (mode === 'application' && countryHosts.has(host)) {
      const my = route[0] === 'MY';
      const read = readMethods.has(req.method);
      const asset = path.startsWith('/_next/static/');
      const workspace =
        /^\/workspace(?:\/[a-z0-9_-]+)*\/?$/i.test(path) || (!my && path === '/bd-vat');
      const session = my && path === '/api/session';
      const api = my && (path.startsWith('/api/erp/') || path === '/api/subscriber');
      const login = path === '/sign-in' || path === '/reset-password';
      const page = path === '/' || login || workspace || path === '/client-demo';
      const action = !my && req.method === 'POST' && page && !!req.headers['next-action'];
      if (
        !(read && (asset || page)) &&
        !action &&
        !api &&
        !(session && (read || req.method === 'POST'))
      ) {
        return reply.code(403).send('Unavailable');
      }
      const hasSession = (req.headers.cookie ?? '')
        .split(';')
        .some((c) => c.trim().startsWith(route[3] + '=') && c.trim().length > route[3].length + 1);
      if (!hasSession && read && (workspace || path === '/')) {
        const dest = workspace ? '/sign-in?returnTo=' + encodeURIComponent(path) : '/sign-in';
        return reply.code(307).header('location', dest).send();
      }
      if (!hasSession && (api || (action && !login))) {
        return reply.code(401).send({ status: 401, code: 'SESSION_EXPIRED' });
      }
      if (
        !read &&
        (session || (action && login)) &&
        !allowAttempt(host, req.headers['cf-connecting-ip'])
      ) {
        return reply
          .code(429)
          .header('retry-after', '60')
          .send({ status: 429, code: 'RATE_LIMITED' });
      }
      // A country request never establishes an operator identity. During
      // cutover, keep validating any Access assertion the edge still sends.
      if (token === undefined) return;
    }
    if (typeof token !== 'string' || !token || token.length > 16384)
      return reply.code(403).send('Private staging');
    try {
      const audience = settings['AUD_' + route[0]];
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'iat', 'sub', 'email'],
      });
      if (
        typeof payload.email !== 'string' ||
        payload.email.toLowerCase() !== settings.OWNER_EMAIL.toLowerCase() ||
        !payload.sub ||
        (Array.isArray(payload.aud) && payload.aud.length !== 1)
      )
        return reply.code(403).send('Private staging');
    } catch {
      return reply.code(403).send('Private staging');
    }
  });
  if (settings.mail)
    gate.post('/api/email-events', { bodyLimit: 65536 }, async (req, reply) => {
      const result = await settings.mail.processEvent(req.headers, req.body?.toString() ?? '');
      if (result === 'retry') return reply.code(503).send();
      return reply.code(result === true ? 200 : 403).send();
    });
  gate.route({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    url: '/*',
    handler: async (req, reply) => {
      const host = req.headers.host;
      const [site, stack, port, cookie] = sites.get(host);
      const upstream = 'http://seritrip-private-' + stack + '-database-1:' + port;
      const publicOrigin = 'https://' + host;
      const expected = site === 'MY' ? publicOrigin : 'http://127.0.0.1:' + port;
      const url = new URL(req.raw.url, upstream);
      if (url.origin !== upstream) return reply.code(403).send('Private staging');
      const headers = new Headers();
      for (const name of requestFields)
        if (typeof req.headers[name] === 'string') headers.set(name, req.headers[name]);
      if (req.headers.origin) headers.set('origin', expected);
      headers.set('host', new URL(expected).host);
      headers.set('x-forwarded-host', new URL(expected).host);
      headers.set('x-forwarded-proto', new URL(expected).protocol.slice(0, -1));
      const cookies = allowedCookies(site, cookie);
      const parts = (req.headers.cookie ?? '').split(';').map((c) => c.trim());
      const selected = [];
      for (const key of cookies) {
        const found = parts.filter((c) => c.startsWith(key + '='));
        if (found.length > 1) return reply.code(403).send('Private staging');
        if (found.length) selected.push(found[0]);
      }
      if (selected.length) headers.set('cookie', selected.join('; '));
      const result = await relay(url, {
        method: req.method,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(29000),
        body: readMethods.has(req.method) ? undefined : req.body,
      });
      for (const key of responseFields)
        if (result.headers.has(key)) reply.header(key, result.headers.get(key));
      for (const name of ['location', 'x-action-redirect']) {
        const value = result.headers.get(name);
        if (!value) continue;
        const dest = new URL(value, publicOrigin);
        if (
          ![publicOrigin, expected, upstream].includes(dest.origin) ||
          dest.pathname.startsWith('//')
        ) {
          await result.body?.cancel();
          return reply.code(502).send('Invalid redirect');
        }
        reply.header(name, dest.pathname + dest.search + dest.hash);
      }
      for (const value of result.headers.getSetCookie()) {
        if (
          cookies.some((key) => value.startsWith(key + '=')) &&
          !/;\s*domain=/i.test(value) &&
          /;\s*httponly(?:;|$)/i.test(value)
        )
          reply.header('set-cookie', value + (/;\s*secure(?:;|$)/i.test(value) ? '' : '; Secure'));
      }
      reply.code(result.status);
      return result.body ? reply.send(result.body) : reply.send();
    },
  });
  return gate;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mail =
    process.env.STAGING_MAIL_ENABLED === '1'
      ? await (await import('./staging-mail.mjs')).startMail()
      : undefined;
  await createGate({ ...process.env, mail }).listen({ host: '127.0.0.1', port: 8080 });
}
