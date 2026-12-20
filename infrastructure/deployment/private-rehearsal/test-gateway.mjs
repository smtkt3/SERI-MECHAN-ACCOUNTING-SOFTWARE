import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { createGate } from './gateway.mjs';

const hosts = ['my-staging.seritrip.com', 'bd-staging.seritrip.com', 'admin.seritrip.com'];
const [AUD_MY, AUD_BD, AUD_ADMIN] = ['a', 'b', 'c'].map((s) => s.repeat(64));
const OWNER_EMAIL = 'tester@example.invalid';
const env = { AUD_MY, AUD_BD, AUD_ADMIN, OWNER_EMAIL };
const { privateKey, publicKey } = await generateKeyPair('RS256');
const issue = (aud, email = OWNER_EMAIL, exp = '1m') =>
  new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://gentle-recipe-d528.cloudflareaccess.com')
    .setAudience(aud)
    .setSubject('synthetic')
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(privateKey);
assert.throws(() => createGate({}));
assert.throws(() => createGate({ ...env, AUD_BD: AUD_MY }));
const gate = createGate(env, publicKey);
for (const [idx, host] of hosts.entries()) {
  const audience = [AUD_MY, AUD_BD, AUD_ADMIN][idx];
  const url = idx === 2 ? '/' : '/sign-in';
  const token = await issue(audience);
  const headers = { host, 'cf-access-jwt-assertion': token };
  for (const bad of [
    undefined,
    await issue('wrong'),
    await issue(audience, 'mistake@example.invalid'),
    await issue(audience, OWNER_EMAIL, -1),
    token + 'oops',
  ]) {
    const r = await gate.inject({
      url,
      headers: bad ? { host, 'cf-access-jwt-assertion': bad } : { host },
    });
    assert.equal(r.statusCode, 403);
  }
  assert.equal((await gate.inject({ headers, url: '/api/v1/health/ready' })).statusCode, 403);
  assert.equal((await gate.inject({ headers, url: '/auth/v1/token' })).statusCode, 403);
  for (const target of [
    '/api/sabre/ens/test',
    '/_next/image',
    '/api/control',
    '/__nextjs_launch-editor',
  ]) {
    assert.equal((await gate.inject({ headers, url: target })).statusCode, 403);
  }
  assert.equal(
    (await gate.inject({ headers: { ...headers, host: hosts[(idx + 1) % 3] }, url })).statusCode,
    403,
  );
  assert.equal(
    (
      await gate.inject({
        headers: { ...headers, origin: 'https://other.example' },
        url,
        method: 'POST',
      })
    ).statusCode,
    403,
  );
  if (process.env.PRIVATE_INTEGRATION === '1') {
    const r = await gate.inject({ headers, url });
    assert.equal(r.statusCode, 200, host + ' HTTP ' + r.statusCode);
    assert.match(r.body, idx === 2 ? /Super Admin/i : idx === 1 ? /Bangladesh/i : /Seri Mechan/i);
    assert.match(r.headers['cache-control'], /no-store/);
    assert.ok(
      r.body.includes(
        'Private test · ' + ['MY', 'BD', 'Super Admin'][idx] + ' · Synthetic data only',
      ),
    );
    if (idx === 0) {
      const bootstrap = await gate.inject({ headers, url: '/api/session' });
      assert.equal(bootstrap.statusCode, 401);
      assert.equal(bootstrap.json().code, 'SESSION_EXPIRED');
    }
    if (idx === 2) {
      const overview = await gate.inject({
        headers: {
          ...headers,
          origin: 'https://' + host,
          'sec-fetch-site': 'same-origin',
          'x-platform-action': '1',
          'content-type': 'application/json',
        },
        url: '/api/control',
        method: 'POST',
        payload: { action: 'overview' },
      });
      assert.equal(overview.statusCode, 200);
      assert.deepEqual(overview.json(), {
        signedOut: true,
        signIn: 'https://my-staging.seritrip.com/sign-in',
        hosted: false,
        rehearsal: false,
      });
    }
    const resources = new Set(
      [...r.body.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]),
    );
    assert.ok(resources.size > 1);
    for (const url of resources)
      assert.equal((await gate.inject({ headers, url })).statusCode, 200, url);
    process.stdout.write(host + ' HTML and ' + resources.size + ' assets checked inside Docker\n');
  }
}
await gate.close();
const mock = createGate(env, publicKey, async (url, options) => {
  assert.equal(url.hostname, 'seritrip-private-my-database-1');
  assert.equal(options.headers.get('host'), '127.0.0.1:4867');
  assert.equal(options.headers.get('origin'), 'http://127.0.0.1:4867');
  assert.equal(options.headers.get('cookie'), 'sm_platform_local=local');
  assert.equal(options.headers.get('cf-access-jwt-assertion'), null);
  assert.equal(options.headers.get('authorization'), null);
  return new Response('{}', {
    headers: {
      'Set-Cookie': 'sm_platform_local=local; Path=/api/control; HttpOnly; SameSite=Strict',
    },
  });
});
const h = {
  host: hosts[2],
  origin: 'https://' + hosts[2],
  'sec-fetch-site': 'same-origin',
  'cf-access-jwt-assertion': await issue(AUD_ADMIN),
  'content-type': 'application/json',
  authorization: 'discard',
  cookie: 'CF_Authorization=discard; sm_platform_local=local',
};
const r = await mock.inject({ url: '/api/control', method: 'POST', headers: h, payload: '{}' });
assert.equal(r.statusCode, 200);
assert.match(r.headers['set-cookie'], /Secure/);
await mock.close();
const workspace = createGate(env, publicKey, async (url, options) => {
  assert.equal(options.headers.get('x-workspace-session'), 'local-generation');
  assert.equal(options.headers.get('host'), hosts[0]);
  assert.equal(options.headers.get('cookie'), '__Host-erp-workspace=test');
  return new Response('{}');
});
assert.equal(
  (
    await workspace.inject({
      url: '/api/erp/me/companies',
      headers: {
        host: hosts[0],
        'x-workspace-session': 'local-generation',
        cookie: '__Host-erp-workspace=test; CF_Authorization=private',
        'cf-access-jwt-assertion': await issue(AUD_MY),
      },
    })
  ).statusCode,
  200,
);
await workspace.close();
process.stdout.write('Private edge tests passed\n');

const directSettings = { ...env, COUNTRY_LOGIN: 'application' };
assert.throws(() => createGate({ ...directSettings, COUNTRY_LOGIN: 'public' }));
assert.throws(() => createGate({ ...directSettings, AUD_ADMIN: '' }));
const direct = createGate(directSettings, publicKey);
const postHeaders = (host) => ({
  host,
  origin: 'https://' + host,
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
});
for (const host of [hosts[2], 'unknown.seritrip.com', 'admin.seritrip.com.']) {
  for (const url of ['/', '/sign-in', '/workspace', '/_next/static/test.js']) {
    assert.equal((await direct.inject({ url, headers: { host } })).statusCode, 403);
  }
  for (const token of [
    undefined,
    await issue(AUD_MY),
    await issue(AUD_BD),
    await issue(AUD_ADMIN, 'other@example.invalid'),
    await issue(AUD_ADMIN, OWNER_EMAIL, -1),
  ]) {
    const headers = postHeaders(host);
    if (token) headers['cf-access-jwt-assertion'] = token;
    assert.equal(
      (await direct.inject({ url: '/api/control', method: 'POST', headers, payload: '{}' }))
        .statusCode,
      403,
    );
  }
}
for (const [idx, host] of hosts.slice(0, 2).entries()) {
  const headers = { host };
  for (const url of ['/', '/workspace', '/workspace/test/dashboard']) {
    const r = await direct.inject({ url, headers });
    assert.equal(r.statusCode, 307);
    assert.equal(r.headers.location.split('?')[0], '/sign-in');
    assert.match(r.headers['cache-control'], /no-store/);
  }
  for (const url of [
    '/auth/v1/token',
    '/api/v1/health/ready',
    '/api/control',
    '/_next/image',
    '/control',
    '/api/sabre/ens',
    '/api/other',
  ]) {
    assert.equal((await direct.inject({ url, headers })).statusCode, 403);
  }
  assert.equal(
    (await direct.inject({ url: '/api/erp/me/companies', headers })).statusCode,
    idx === 0 ? 401 : 403,
  );
  const url = idx === 0 ? '/api/session' : '/sign-in';
  const post = { ...postHeaders(host), 'next-action': 'test' };
  for (const invalid of [
    { origin: 'https://admin.seritrip.com' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    assert.equal(
      (
        await direct.inject({
          url,
          method: 'POST',
          headers: { ...post, ...invalid },
          payload: '{}',
        })
      ).statusCode,
      403,
    );
  }
  if (process.env.PRIVATE_INTEGRATION === '1') {
    const html = await direct.inject({ url: '/sign-in', headers });
    assert.equal(html.statusCode, 200);
    assert.match(html.body, /type="password"/i);
    assert.ok(
      html.body.includes('Private test · ' + (idx === 0 ? 'MY' : 'BD') + ' · Synthetic data only'),
    );
    const assets = new Set(
      [...html.body.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))"/g)].map(
        (m) => m[1],
      ),
    );
    assert.ok(assets.size > 1);
    for (const url of assets) assert.equal((await direct.inject({ headers, url })).statusCode, 200);
    if (idx === 0)
      assert.equal((await direct.inject({ headers, url: '/api/session' })).statusCode, 401);
    process.stdout.write(host + ' direct sign-in, assets and signed-out boundaries passed\n');
  }
}
await direct.close();
const isolate = createGate(directSettings, publicKey, async (url, options) => {
  if (url.port === '4868') {
    assert.equal(
      options.headers.get('cookie'),
      'erp-bd-ui-workspace=test; erp-bd-local-records=records',
    );
    assert.equal(options.headers.get('origin'), 'http://127.0.0.1:4868');
    const headers = new Headers();
    for (const key of [
      'erp-bd-ui-workspace',
      'erp-bd-local-records',
      '__Host-erp-workspace',
      'sm_platform_local',
    ])
      headers.append('set-cookie', key + '=test; Path=/; HttpOnly; SameSite=Strict');
    return new Response('{}', { headers });
  }
  if (url.port === '4867') {
    assert.equal(options.headers.get('cookie'), 'sm_platform_local=operator');
  } else {
    assert.equal(url.port, '54880');
    assert.equal(options.headers.get('cookie'), '__Host-erp-workspace=my');
    assert.equal(options.headers.get('cf-connecting-ip'), null);
  }
  return new Response('{}');
});
const mix =
  'erp-bd-local-records=records; sm_platform_local=operator; __Host-erp-workspace=my; erp-bd-ui-workspace=test';
const bdPost = { ...postHeaders(hosts[1]), 'next-action': 'test', cookie: mix };
const bdReply = await isolate.inject({
  url: '/sign-in',
  method: 'POST',
  headers: bdPost,
  payload: '{}',
});
assert.equal(bdReply.statusCode, 200);
assert.equal(bdReply.cookies.length, 2);
for (const cookie of bdReply.cookies) {
  assert.ok(['erp-bd-ui-workspace', 'erp-bd-local-records'].includes(cookie.name));
  assert.ok(cookie.secure && cookie.httpOnly);
}
assert.equal(
  (
    await isolate.inject({
      url: '/sign-in',
      headers: { host: hosts[1], cookie: mix + '; erp-bd-local-records=other' },
    })
  ).statusCode,
  403,
);
assert.equal(
  (
    await isolate.inject({
      url: '/',
      headers: { host: hosts[2], cookie: mix, 'cf-access-jwt-assertion': await issue(AUD_ADMIN) },
    })
  ).statusCode,
  200,
);
for (const host of hosts.slice(0, 2)) {
  const url = host === hosts[0] ? '/api/session' : '/sign-in';
  const send = (ip) =>
    isolate.inject({
      url,
      method: 'POST',
      headers: { ...postHeaders(host), 'next-action': 'test', cookie: mix, 'cf-connecting-ip': ip },
      payload: '{}',
    });
  for (let i = 0; i < 15; i++) assert.equal((await send('192.0.2.1')).statusCode, 200);
  assert.equal((await send('192.0.2.1')).statusCode, 429);
  assert.equal((await send('192.0.2.2')).statusCode, 200);
}
await isolate.close();
process.stdout.write('Direct login, operator isolation, cookie and rate limit checks passed\n');
