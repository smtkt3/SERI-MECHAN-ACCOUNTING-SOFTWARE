import assert from 'node:assert/strict';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { createMail, openProfile, validSignature } from './staging-mail.mjs';
const wrap = randomBytes(32);
const nonce = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', wrap, nonce);
const payload = Buffer.concat([cipher.update('{"provider":"fixture"}'), cipher.final()]);
const sealed = Buffer.concat([nonce, cipher.getAuthTag(), payload]);
assert.deepEqual(openProfile(sealed, wrap.toString('base64')), { provider: 'fixture' });
assert.throws(() => openProfile(sealed, randomBytes(32).toString('base64')));
assert.throws(() => openProfile(Buffer.alloc(0), wrap.toString('base64')));
const inbox = 'allowed@example.invalid';
const secret = () => 'v1,whsec_' + randomBytes(32).toString('base64');
const keys = { MY: secret(), BD: secret(), ADMIN: secret() };
const webhook = secret(),
  mail = [];
const { api, processEvent } = createMail(
  { inbox, keys, webhook, provider: 'test' },
  async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, [inbox]);
    mail.push(body);
    return Response.json({ id: 'id' + mail.length });
  },
);
const sign = (payload, key) => {
  const id = randomBytes(12).toString('hex'),
    ts = Math.floor(Date.now() / 1000).toString();
  return {
    'webhook-id': id,
    'webhook-timestamp': ts,
    'webhook-signature':
      'v1,' +
      createHmac('sha256', Buffer.from(key.slice(9), 'base64'))
        .update(id + '.' + ts + '.' + payload)
        .digest('base64'),
  };
};
const post = (site, action, payload = {}, headers = { authorization: 'Bearer ' + keys[site] }) =>
  api.inject({
    method: 'POST',
    url: '/' + site + '/' + action,
    headers: { ...headers, 'content-type': 'application/json' },
    payload,
  });
const hook = async (site, email) => {
  const raw = JSON.stringify({
    user: { id: email, email, email_confirmed_at: new Date().toISOString() },
    email_data: { email_action_type: 'recovery', token_hash: randomBytes(32).toString('hex') },
  });
  const headers = sign(raw, keys[site]);
  assert(!validSignature(headers, raw, keys[site], Date.now() + 310000));
  assert.equal((await post(site, 'hook', raw + ' ', headers)).statusCode, 403);
  return (await post(site, 'hook', raw, headers)).statusCode;
};
try {
  assert.equal(await hook('BD', 'bd-payroll-reviewer@bd.serimechan.localhost'), 403);
  assert.equal(await hook('MY', 'other@example.invalid'), 403);
  assert.equal(await hook('MY', 'super-admin@platform.serimechan.localhost'), 200);
  assert.equal(await hook('BD', 'bd-admin@bd.serimechan.localhost'), 200);
  assert.match(mail[0].text, /admin\.seritrip\.com\/#type=recovery/);
  assert.match(mail[1].text, /bd-staging\.seritrip\.com\/reset-password#type=security/);
  const key = (m) => /token_hash=([\w-]+)/.exec(m.text)[1];
  const token = key(mail[0]);
  assert.equal((await post('MY', 'redeem', { token })).statusCode, 403);
  assert.equal((await post('ADMIN', 'redeem', { token })).statusCode, 200);
  assert.equal((await post('ADMIN', 'redeem', { token })).statusCode, 403);
  const invite = {
    recipient: inbox,
    login: 'staging-check-admin',
    requestId: 'sample',
    token: randomBytes(32).toString('hex'),
  };
  assert.equal(
    (await post('MY', 'invite', { ...invite, recipient: 'unapproved@example.invalid' })).statusCode,
    403,
  );
  assert.equal((await post('MY', 'invite', invite)).json().accepted, true);
  assert(!mail[2].text.includes(invite.token));
  assert.equal((await post('MY', 'status')).statusCode, 403);
  const event = JSON.stringify({
    type: 'email.delivered',
    data: { email_id: 'id3' },
    created_at: new Date().toISOString(),
  });
  assert(!processEvent(sign(event, keys.BD), event));
  assert(processEvent(sign(event, webhook), event));
  const status = (await post('ADMIN', 'status')).json();
  assert(!JSON.stringify(status).includes(token));
  assert.equal(status.events[0].state, 'Delivered');
  assert.equal((await post('ADMIN', 'revoke', { id: status.events[0].id })).json().ok, true);
  assert.equal((await post('MY', 'redeem', { token: key(mail[2]) })).statusCode, 403);
  process.stdout.write(
    'Passed restricted recipients, signatures, expiry, portal separation, invitations, delivery events and revocation.\n',
  );
} finally {
  await api.close();
}
