import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose';

export const password = 'Local-accounting-demo-only!';
export const verificationCode = '417825';

export async function startAuthFixture(users) {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const key = { ...(await exportJWK(publicKey)), kid: 'local-workspace', alg: 'ES256', use: 'sig' };
  const refreshTokens = new Map();
  const challenges = new Map();
  let gate;
  async function pause(kind) {
    if (gate?.kind !== kind) return;
    gate.pending = true;
    await gate.promise;
  }
  const denied = (message = 'Invalid local credentials') => ({
    status: 401,
    value: { error_code: 'invalid_credentials', message },
  });
  async function response(session, aal, sessionId = randomUUID(), lifetime = 600) {
    const token = await new SignJWT({
      aal,
      amr: [aal === 'aal2' ? 'totp' : 'password'],
      email: session.email,
      session_id: sessionId,
    })
      .setProtectedHeader({ alg: 'ES256', kid: key.kid })
      .setIssuer(origin + '/auth/v1')
      .setSubject(session.id)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + lifetime)
      .sign(privateKey);
    const refresh = randomUUID();
    refreshTokens.set(refresh, { session, aal, sessionId });
    return {
      access_token: token,
      refresh_token: refresh,
      expires_in: lifetime,
      token_type: 'bearer',
      user: session,
    };
  }
  async function request(request) {
    const url = new URL(request.url, origin);
    const path = url.pathname;
    if (path === '/auth/v1/.well-known/jwks.json') return { status: 200, value: { keys: [key] } };
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 32000) return { status: 413, value: { message: 'Request too large' } };
    }
    const payload = body ? JSON.parse(body) : {};
    if (path === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        const user = users.find((value) => value.email === payload.email);
        if (!user || payload.password !== password) return denied();
        return {
          status: 200,
          value: await response(user, 'aal1', undefined, user.who === 'reader' ? 18 : 600),
        };
      }
      const previous = refreshTokens.get(payload.refresh_token);
      if (!previous) return denied();
      await pause('refresh');
      refreshTokens.delete(payload.refresh_token);
      return {
        status: 200,
        value: await response(previous.session, previous.aal, previous.sessionId),
      };
    }
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    if (!token) return denied();
    const claims = await jwtVerify(token, publicKey, {
      issuer: origin + '/auth/v1',
      audience: 'authenticated',
    }).catch(() => null);
    const user = users.find((value) => value.id === claims?.payload.sub);
    if (!user || !claims) return denied();
    if (path === '/auth/v1/user') return { status: 200, value: user };
    if (path === '/auth/v1/logout') {
      for (const [refresh, entry] of refreshTokens)
        if (entry.sessionId === claims.payload.session_id) refreshTokens.delete(refresh);
      return { status: 204 };
    }
    if (path === '/auth/v1/factors' && request.method === 'POST') {
      const id = randomUUID();
      user.factors.push({
        id,
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: 'Local authenticator',
      });
      return {
        status: 200,
        value: { id, type: 'totp', totp: { secret: 'LOCALDEMOFACTOR', uri: '', qr_code: '' } },
      };
    }
    const match = path.match(/^\/auth\/v1\/factors\/([0-9a-f-]+)\/(challenge|verify)$/);
    const factor = user.factors.find((entry) => entry.id === match?.[1]);
    if (!factor || !match) return { status: 404, value: { message: 'Local factor not found' } };
    if (match[2] === 'challenge') {
      const id = randomUUID();
      challenges.set(id, { user: user.id, factor: factor.id });
      return {
        status: 200,
        value: { id, type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 60 },
      };
    }
    const challenge = challenges.get(payload.challenge_id);
    challenges.delete(payload.challenge_id);
    if (
      !challenge ||
      challenge.user !== user.id ||
      challenge.factor !== factor.id ||
      payload.code !== verificationCode
    )
      return denied('Invalid local verification code');
    factor.status = 'verified';
    await pause('verify');
    return { status: 200, value: await response(user, 'aal2', claims.payload.session_id) };
  }
  const server = createServer((req, res) => {
    void request(req)
      .then(({ status, value }) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(value === undefined ? undefined : JSON.stringify(value));
      })
      .catch(() => {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end('{"message":"Invalid fixture request"}');
      });
  });
  await new Promise((done, reject) => server.listen(0, '127.0.0.1', done).on('error', reject));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    hold(kind) {
      if (gate) return false;
      let release;
      const promise = new Promise((resolve) => {
        release = resolve;
      });
      gate = { kind, pending: false, promise, release };
      return true;
    },
    pending: () => gate?.pending === true,
    release() {
      gate?.release();
      gate = undefined;
    },
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}
