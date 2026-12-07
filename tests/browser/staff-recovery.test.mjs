import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { password, startAuthFixture } from './auth-fixture.mjs';

test('a staff recovery link belongs to one mailbox and changes only that account', async () => {
  const portal = 'http://127.0.0.1:4866';
  const mailbox = new Map();
  const people = ['staff-a', 'staff-b'].map((who) => ({
    who,
    email: who + '@workspace.example.invalid',
    id: randomUUID(),
    factors: [],
  }));
  const provider = await startAuthFixture(people, undefined, {
    origin: portal,
    async deliver(email, link) {
      mailbox.set(email, link);
    },
  });
  const call = async (path, body, opts = {}) =>
    fetch(provider.origin + '/auth/v1/' + path, {
      method: opts.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        ...(opts.token && { authorization: 'Bearer ' + opts.token }),
      },
      body: JSON.stringify(body),
    });
  const signIn = (email, value) => call('token?grant_type=password', { email, password: value });
  try {
    const [a, b] = people;
    const response = await call(
      'recover?redirect_to=' + encodeURIComponent(portal + '/reset-password'),
      { email: a.email },
    );
    assert.equal(response.status, 200);
    assert.equal(mailbox.size, 1);
    const proof = new URLSearchParams(new URL(mailbox.get(a.email)).hash.slice(1)).get(
      'token_hash',
    );
    const verify = () => call('verify', { type: 'recovery', token_hash: proof });
    const verified = await verify();
    assert.equal(verified.status, 200);
    const { access_token } = await verified.json();
    assert.equal((await verify()).status, 401);
    const next = randomUUID() + 'Aa9!';
    assert.equal(
      (await call('user', { password: next }, { method: 'PUT', token: access_token })).status,
      200,
    );
    assert.equal((await signIn(a.email, password)).status, 401);
    assert.equal((await signIn(a.email, next)).status, 200);
    assert.equal((await signIn(b.email, password)).status, 200);
    assert.equal((await signIn(b.email, next)).status, 401);
  } finally {
    await provider.close();
  }
});
