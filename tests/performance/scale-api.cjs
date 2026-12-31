// Inside a network-isolated test namespace. No host ports, data volumes or outside Auth.
const { createApiApplication } = require('./dist/app.factory.js');
const { DatabaseLifecycleService } = require('./dist/core/database/database-lifecycle.service.js');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { SignJWT, exportJWK } = require('jose');
const fastify = require('fastify');
async function start() {
  const input = [];
  for await (const chunk of process.stdin) input.push(chunk);
  const { firms, currency, secret, port, poolSize, profile } = JSON.parse(
    Buffer.concat(input).toString(),
  );
  const addr = 'http://127.0.0.1:3120';
  if (port === 3100) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const key = { ...(await exportJWK(publicKey)), kid: 'demo', alg: 'ES256', use: 'sig' };
    const app = fastify();
    app.get('/auth/v1/.well-known/jwks.json', async () => ({ keys: [key] }));
    const profiles = await Promise.all(
      Array.from({ length: 500 }, async (_, j) => {
        const company = firms[j < 12 ? 0 : j % 250];
        const pricing = firms[j % 250];
        const sub = '019b4a00-1234-7000-a001-' + String(j).padStart(12, '0');
        const token = await new SignJWT({
          aal: 'aal2',
          role: 'authenticated',
          email_verified: true,
          session_id: randomUUID(),
          amr: [
            { method: 'password', timestamp: Math.floor(Date.now() / 1000) },
            { method: 'totp', timestamp: Math.floor(Date.now() / 1000) },
          ],
        })
          .setProtectedHeader({ alg: 'ES256', kid: 'demo' })
          .setIssuedAt()
          .setSubject(sub)
          .setAudience('authenticated')
          .setIssuer(addr + '/auth/v1')
          .setExpirationTime('30m')
          .sign(privateKey);
        return {
          ...company,
          cash: j < 250 ? pricing.cash1 : pricing.cash2,
          gross: j < 250 ? pricing.gross1 : pricing.gross2,
          currency,
          token,
          other: firms[(j + 1) % 250].t,
          otherCompany: firms[(j + 1) % 250].c,
        };
      }),
    );
    // Set up credentials before the timed wave, only over container loopback.
    app.get('/profiles/:ids', async (req, reply) => {
      const ids = req.params.ids.split(',');
      if (ids.length > 20 || ids.some((id) => !/^\d{1,3}$/.test(id) || !profiles[id]))
        return reply.code(400).send();
      return ids.map((id) => profiles[id]);
    });
    // A fresh desktop run may spend longer launching Docker than the old
    // fixed lead time. Hold only the load generators, never an ERP request.
    for (const stage of [5, 7]) {
      const workers = new Set();
      const ready = Promise.withResolvers(),
        start = Promise.withResolvers();
      const bounded = async (promise, ms) => {
        let timer;
        try {
          return await Promise.race([
            promise,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('Rehearsal launch expired')), ms);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      app.get('/wait/' + stage + '/:worker', async (req, reply) => {
        const worker = Number(req.params.worker);
        if (!Number.isInteger(worker) || worker < 1 || worker > 25 || workers.has(worker))
          return reply.code(400).send();
        workers.add(worker);
        if (workers.size === 25) ready.resolve('ready');
        return bounded(start.promise, 100000);
      });
      app.get('/ready/' + stage, () => bounded(ready.promise, 80000));
      app.post('/launch/' + stage, async (req, reply) => {
        const at = Number(req.body);
        if (
          workers.size !== 25 ||
          !Number.isSafeInteger(at) ||
          at <= Date.now() ||
          at > Date.now() + 20000
        )
          return reply.code(400).send();
        start.resolve(String(at));
        return 'scheduled';
      });
    }
    await app.listen({ host: '127.0.0.1', port: 3120 });
  }
  const api = await createApiApplication({
    envOverrides: {
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: port,
      DATABASE_URL:
        'postgresql://erp_app_runtime:' +
        secret +
        '@127.0.0.1:5432/' +
        (currency === 'MYR' ? 'erp_phase07_browser' : 'seri_bd_development'),
      SUPABASE_URL: addr,
      SUPABASE_AUTH_ISSUER: addr + '/auth/v1',
      SUPABASE_AUTH_JWKS_URL: addr + '/auth/v1/.well-known/jwks.json',
      LOG_LEVEL: 'error',
      DATABASE_POOL_MAX: poolSize,
      RATE_LIMIT_MAX: 10000,
    },
  });
  // Record only per-wave timings from this ephemeral API. A second
  // permission lookup and the separate denial probe are not peak traffic.
  const intervals = [];
  const server = api.getHttpAdapter().getInstance();
  server.server.prependListener('request', (request, response) => {
    const id = request.headers['x-demo-wave'];
    if ((id !== '5' && id !== '7') || intervals.length >= 1000) return;
    const interval = [id, Date.now(), null];
    intervals.push(interval);
    const finish = () => {
      interval[2] ??= Date.now();
    };
    response.once('finish', finish);
    response.once('close', finish);
  });
  await api.listen(port, '127.0.0.1');
  const db = api.get(DatabaseLifecycleService);
  const pool = db.requirePool();
  let opened = pool.totalCount;
  pool.on('connect', () => {
    opened += 1;
  });
  // Aggregate service time separately from queue delay. No identities, input
  // values or operation keys are retained, and the job runs exactly once.
  const timings = {};
  if (profile) {
    for (const key of ['lookups', 'vouchers']) {
      const lane = db[key],
        run = lane.run.bind(lane);
      const total = { started: 0, waitMs: 0, serviceMs: 0 };
      timings[key] = total;
      lane.run = (scope, job) => {
        const arrived = performance.now();
        return run(scope, async () => {
          const start = performance.now();
          total.started++;
          total.waitMs += Math.round(start - arrived);
          try {
            return await job();
          } finally {
            total.serviceMs += Math.round(performance.now() - start);
          }
        });
      };
    }
  }
  const telemetry = fastify();
  telemetry.get('/sample', async () => ({
    intervals,
    opened,
    timings,
    lookups: db.lookups.snapshot(),
    vouchers: db.vouchers.snapshot(),
  }));
  await telemetry.listen({ host: '127.0.0.1', port: port + 10 });
}
start().catch((err) => {
  process.stderr.write(
    'SCALE_FAILED ' +
      String(err.name) +
      ' ' +
      String(err.message)
        .replace(/postgresql:\/\/\S+/g, '[db]')
        .slice(0, 220),
  );
  process.exitCode = 1;
  process.exit(1);
});
