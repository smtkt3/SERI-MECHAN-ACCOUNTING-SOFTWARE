// Executed through stdin in the pinned subscriber build, sharing only the
// disposable PostgreSQL container's network. No installer configuration or live credentials.
const assert = require('node:assert/strict');
const { randomUUID: id, randomBytes } = require('node:crypto');
const apiRequire = require('node:module').createRequire('/app/api/dist/main.js');
const { generateKeyPair, exportJWK, SignJWT } = apiRequire('jose');
const [subject, owner, tenantId, companyId, other] = process.argv.slice(2);
const issuer = 'https://isolatedfixture.supabase.co/auth/v1';
const jwks = issuer + '/.well-known/jwks.json';
const demo = 'http://127.0.0.1:54877';
async function run() {
  if (
    !process.env.SERI_WORKSPACE_DISPOSABLE ||
    process.env.DATABASE_URL ||
    process.env.SUPABASE_SERVICE_ROLE_KEY
  )
    throw Error('Disposable image only');
  const key = await generateKeyPair('ES256');
  const pub = { ...(await exportJWK(key.publicKey)), kid: 'fixture', alg: 'ES256', use: 'sig' };
  const adapter = 'https://fixture.example.invalid/booking';
  globalThis.fetch = async (input) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target === jwks) return Response.json({ keys: [pub] });
    if (target === adapter + '?health=1') return Response.json({ ok: true });
    if (target === adapter + '?reference=DEMO-B01')
      return Response.json({ kind: 'booking', reference: 'DEMO-B01', status: 'confirmed' });
    throw Error('No external requests allowed');
  };
  // Bootstrap the desktop build with its installed profile identifier. The injected
  // test issuer, app secret and database are always disposable.
  Object.assign(process.env, {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    ERP_SUBSCRIBER_LOCAL_SUPABASE: '1',
    ERP_SUBSCRIPTIONS_HOSTED: '1',
    ERP_SUBSCRIBER_ORIGIN: demo,
    CORS_ALLOWED_ORIGINS: demo,
    SUPABASE_URL: 'https://puwoukgphqxbwalfsseq.supabase.co',
    ERP_CLIENT_CONNECTORS: JSON.stringify({
      [tenantId]: { booking: { endpoint: adapter, token: id() } },
    }),
  });
  apiRequire('reflect-metadata');
  const { createApiApplication } = apiRequire('./app.factory');
  const api = await createApiApplication({
    envOverrides: {
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      DATABASE_URL:
        'postgresql://erp_app_runtime:local_dev_runtime_only@127.0.0.1:5432/seri_subscriber_capacity',
      SUPABASE_URL: 'https://isolatedfixture.supabase.co',
      SUPABASE_AUTH_ISSUER: issuer,
      SUPABASE_AUTH_JWKS_URL: jwks,
      SUPABASE_SERVICE_ROLE_KEY: id(),
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + randomBytes(32).toString('hex'),
      MASTER_ENTRY_PROFILE_KEY: randomBytes(32).toString('hex'),
      MFA_ENFORCEMENT_MODE: 'enforced',
      CORS_ALLOWED_ORIGINS: demo,
      LOG_LEVEL: 'silent',
      LOG_PRETTY: 'false',
      SWAGGER_ENABLED: 'false',
      INVITATION_DELIVERY_MODE: 'supabase_admin',
    },
  });
  try {
    await api.init();
    await api.getHttpAdapter().getInstance().ready();
    let version = 16;
    async function call(client, change, expected = 200, level = 'aal2', target = tenantId) {
      const jwt = await new SignJWT({ aal: level, session_id: id() })
        .setProtectedHeader({ alg: 'ES256', kid: 'fixture', typ: 'JWT' })
        .setIssuer(issuer)
        .setAudience('authenticated')
        .setSubject(client ? owner : subject)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(key.privateKey);
      const res = await api.inject({
        method: 'POST',
        url: '/api/v1/subscriptions/' + (client ? 'client-portal' : 'client-control'),
        headers: {
          authorization: 'Bearer ' + jwt,
          ...(client ? { 'x-tenant-id': tenantId, 'x-company-id': companyId } : {}),
        },
        payload: { id: target, requestId: id(), version, change },
      });
      const out = res.json();
      assert.equal(
        res.statusCode,
        expected,
        [client ? 'owner' : 'admin', change.type, res.statusCode, out.code, out.detail]
          .join(' ')
          .slice(0, 360),
      );
      if (expected === 200) {
        if (change.type !== 'read') version++;
        assert.equal(out.version, version);
        assert.equal(out.id, tenantId);
      }
      return out;
    }
    for (const side of [false, true]) await call(side, { type: 'read' }, 403, 'aal1');
    await call(true, { type: 'read' }, 403, 'aal2', other);
    await call(false, { type: 'read' });
    const settings = {
      booking: true,
      payment: false,
      summary: true,
      csv: true,
      referenceLabel: 'Booking code',
    };
    await call(false, { type: 'save', settings });
    await call(false, { type: 'simulate', kind: 'booking' });
    await call(false, { type: 'test', kind: 'booking' });
    const pending = (await call(false, { type: 'submit' })).sandbox;
    const review = { type: 'review', id: pending.id, accept: true };
    await call(false, review, 403);
    await call(true, review);
    assert.equal((await call(false, { type: 'publish' })).live.csv, true);
    assert.equal(
      (await call(true, { type: 'lookup', kind: 'booking', reference: 'DEMO-B01' })).result.status,
      'confirmed',
    );
    await call(true, { type: 'export' });
    const grant = (
      await call(false, {
        type: 'request',
        scope: 'configuration',
        minutes: 15,
        reason: 'Check branch limits',
      })
    ).support;
    await call(true, { type: 'consent', id: grant.id, accept: true });
    assert.equal(
      (await call(false, { type: 'inspect', id: grant.id })).diagnostics.scope,
      'configuration',
    );
    assert.equal((await call(true, { type: 'revoke', id: grant.id })).support.status, 'revoked');
    assert.equal((await call(false, { type: 'suspend', feature: 'booking' })).live.booking, false);
    process.stdout.write(
      'Verified pinned subscriber API, signed owner and operator, release, simulated adapter, export, support and suspension.\n',
    );
  } finally {
    await api.close();
  }
}
run().catch((e) => {
  process.stderr.write(String(e.message).slice(0, 430) + '\n');
  process.exitCode = 1;
});
