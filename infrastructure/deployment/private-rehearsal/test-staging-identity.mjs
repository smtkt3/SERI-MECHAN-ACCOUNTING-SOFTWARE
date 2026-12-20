import { createMail } from './staging-mail.mjs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const email = 'super-admin@platform.serimechan.localhost';
const key = process.env.HOOK;
if (!key || process.env.DISPOSABLE_IDENTITY !== 'yes')
  throw Error('Only run against a new disposable Supabase Auth container.');
const sink = 'owner@example.invalid';
const messages = [];
const relay = createMail(
  { inbox: sink, provider: 'dry', keys: { MY: key, BD: 'different', ADMIN: 'other' } },
  async (url, body) => {
    messages.push(JSON.parse(body.body));
    return Response.json({ id: randomUUID() });
  },
);
const api = relay.api;
api.addHook('onResponse', async (req, res) => {
  process.stdout.write('Internal hook ' + res.statusCode + '\n');
});
await api.listen({ host: '127.0.0.1', port: 8108 });
const service = process.env.HQ_SERVICE_KEY,
  anon = process.env.HQ_PUBLISHABLE;
async function call(path, body, token = anon, method = 'POST') {
  const res = await fetch('http://127.0.0.1:9999/' + path, {
    method,
    headers: { 'content-type': 'application/json', apikey: anon, authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  process.stdout.write(path + ' ' + res.status + ' ' + (data?.error_code ?? '') + '\n');
  return { stat: res.status, data };
}
try {
  const password = randomUUID(),
    newPassword = randomUUID();
  const created = await call('admin/users', { email, password, email_confirm: true }, service);
  assert.ok(created.data.id);
  const r = await call('recover', { email });
  assert.equal(r.stat, 200);
  assert.equal(messages.length, 1);
  const ticket = /token_hash=([A-Za-z0-9_-]+)/.exec(messages[0].text)?.[1];
  assert.ok(ticket);
  assert.equal(messages[0].to[0], sink);
  const redeem = (site) =>
    api.inject({
      method: 'POST',
      url: '/' + site + '/redeem',
      headers: { authorization: 'Bearer ' + (site === 'ADMIN' ? 'other' : 'different') },
      payload: { token: ticket },
    });
  assert.equal((await redeem('BD')).statusCode, 403);
  const result = await redeem('ADMIN');
  assert.equal(result.statusCode, 200);
  assert.equal((await redeem('ADMIN')).statusCode, 403);
  const proof = result.json().proof;
  const otp = await call('verify', { type: 'recovery', token_hash: proof });
  assert.equal(otp.stat, 200);
  assert.equal(
    (await call('user', { password: newPassword }, otp.data.access_token, 'PUT')).stat,
    200,
  );
  assert.ok((await call('verify', { type: 'recovery', token_hash: proof })).stat >= 400);
  assert.equal(
    (await call('token?grant_type=password', { email, password: newPassword })).stat,
    200,
  );
  assert.ok((await call('token?grant_type=password', { email, password })).stat >= 400);
  const login = 'dummy-check-admin',
    alias = login + '@subscriber.serimechan.localhost';
  const gen = await call('admin/generate_link', { type: 'invite', email: alias }, service);
  assert.ok(gen.data.hashed_token && gen.data.id);
  const post = (action, payload) =>
    api.inject({
      method: 'POST',
      url: '/MY/' + action,
      headers: { authorization: 'Bearer ' + key },
      payload,
    });
  assert.equal(
    (
      await post('invite', {
        recipient: sink,
        login,
        token: gen.data.hashed_token,
        requestId: randomUUID(),
      })
    ).json().accepted,
    true,
  );
  const last = () => /token_hash=([A-Za-z0-9_-]+)/.exec(messages.at(-1).text)[1];
  const open = await post('redeem', { token: last() });
  const accepted = await call('verify', { type: 'invite', token_hash: open.json().proof });
  assert.equal(accepted.data.user.id, gen.data.id);
  const temp = randomUUID();
  assert.equal(
    (await call('user', { password: temp }, accepted.data.access_token, 'PUT')).stat,
    200,
  );
  assert.equal(
    (await post('complete', { subject: gen.data.id, email: alias, id: open.json().id })).statusCode,
    200,
  );
  assert.equal(
    (await call('token?grant_type=password', { email: alias, password: temp })).stat,
    200,
  );
  assert.equal((await call('recover', { email: alias })).stat, 200);
  const reset = await post('redeem', { token: last() });
  assert.equal(reset.json().kind, 'recovery');
  assert.equal(
    (await call('verify', { type: 'recovery', token_hash: reset.json().proof })).data.user.id,
    gen.data.id,
  );
  process.stdout.write(
    'Passed subscriber invitation, activation, sign-in and verified alias recovery.\n',
  );
  process.stdout.write(
    'Passed isolated password recovery, one-time use, cross-site denial and password replacement',
  );
} finally {
  await api.close();
}
