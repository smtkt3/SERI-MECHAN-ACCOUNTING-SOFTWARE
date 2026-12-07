import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

function cmd(program, args, options = {}) {
  const r = spawnSync(program, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8000000,
    ...options,
  });
  if (r.status !== 0)
    throw Error(
      program +
        ' failed (exit ' +
        r.status +
        '); ' +
        String(r.stderr)
          .slice(-600)
          .replace(/postgres(?:ql)?:\/\/\S+/gi, '[database]'),
    );
  return r.stdout.trim();
}
const docker = (args, options) => cmd('docker', args, options);
const packed = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const secret = () => randomBytes(24).toString('hex');
async function until(fn, label) {
  let failure;
  for (let i = 0; i < 60; i++) {
    try {
      return await fn();
    } catch (e) {
      failure = e;
      await delay(500);
    }
  }
  throw Error('Timed out at ' + label + ': ' + String(failure));
}
export async function verifyRuntimeImages({ root, temp, tags, labels, migration, hash }) {
  const network = 'erp-d09-' + randomUUID().slice(0, 12);
  const names = {},
    results = {};
  const ownership = 'org.serimechan.erp.fixture=' + network;
  const bind = (file, target) => [
    '--mount',
    'type=bind,source=' + resolve(temp, file) + ',target=' + target + ',readonly',
  ];
  const start = (s, img, args = [], env = {}, command = []) => {
    const name = network + '-' + s;
    docker(
      [
        'run',
        '--detach',
        '--name',
        name,
        '--label',
        ownership,
        '--network',
        network,
        ...Object.keys(env).flatMap((key) => ['--env', key]),
        ...args,
        img,
        ...command,
      ],
      { env: { ...process.env, ...env } },
    );
    names[s] = name;
    return name;
  };
  const port = (k, p) =>
    docker(['port', names[k], String(p) + '/tcp']).match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  const base = {};
  const verify = async (s, path) => {
    const r = await fetch(base[s] + path, { signal: AbortSignal.timeout(4000) });
    assert.equal(r.status, 200);
    return r;
  };
  const labelKey = 'org.serimechan.erp.fixture';
  // Fail if an unrelated container occupies a name. Clean up only this random, labelled fixture.
  docker(['network', 'create', '--label', ownership, network]);
  try {
    for (const [s, tag] of Object.entries(tags)) {
      const [im] = JSON.parse(docker(['image', 'inspect', tag]));
      for (const [k, v] of Object.entries(labels)) assert.equal(im.Config.Labels[k], v);
      assert.equal(im.Os, 'linux');
      assert.ok(im.Config.User && !['root', '0'].includes(im.Config.User));
      const imageEnv = (im.Config.Env ?? []).map((x) => x.split('=')[0]);
      for (const k of imageEnv)
        assert.doesNotMatch(
          k,
          /(?:PASSWORD|SECRET|BEARER|DATABASE_URL|SERVICE_ROLE|BSP_RELAY|ERP_BROWSER_CONTROL_KEY)/,
        );
      const check = `const fs=require('node:fs'),p=require('node:path'),h=require('node:crypto');
      const entry=process.argv[1];const testDeps=['vitest','testcontainers','@playwright/test','eslint','tsx','typescript'];
      for(const dep of testDeps){let seen=false;try{require.resolve(dep,{paths:[p.dirname(p.resolve(entry))]});seen=true}catch{}if(seen)throw Error('Development dependency '+dep)}
      const leaks=[];const seen=new Set();function scan(dir){const rp=fs.realpathSync(dir);if(seen.has(rp))return;seen.add(rp);for(const e of fs.readdirSync(dir,{withFileTypes:true})){
        const f=p.join(dir,e.name);if(e.name==='node_modules'||e.name==='generated'||e.name==='prisma')continue;
        if(e.isDirectory())scan(f);else if(/^(?:auth-fixture\\.mjs|local-workspace\\.mjs|bsp-fixture\\.mjs|\\.env(?:\\.local)?|.+\\.(?:pem|key))$/.test(e.name))leaks.push(f);
        else if(/\\.[cm]?js$/.test(e.name)&&/Local-accounting-demo-only!|ERP_BROWSER_CONTROL_KEY|fixture_fail_after_engine/.test(fs.readFileSync(f,'utf8')))leaks.push(f);
      }}scan('/app'); for(const n of ['database','contracts','config','accounting-engine','financial-math','permissions']){try{scan(p.dirname(require.resolve('@erp/'+n)))}catch(err){if(err.code!=='MODULE_NOT_FOUND')throw err}}
      if(leaks.length)throw Error('Unexpected fixture marker: '+leaks.join(','));
      const sha=b=>h.createHash('sha256').update(b).digest('hex');
      const r={uid:process.getuid(),entrySha256:sha(fs.readFileSync(entry)),node:process.version,devPackagesResolved:0,fixtureMarkers:0};
      if(process.argv[2]==='api') r.receiverModuleSha256=sha(fs.readFileSync('dist/modules/integrations/infrastructure/bsp-receiver.js'));
      if(process.argv[2]==='worker'){r.receiverModuleSha256=sha(fs.readFileSync('dist/bsp-worker.service.js'));r.runtimeModuleSha256=sha(fs.readFileSync('dist/worker-runtime.service.js'));}
      if(process.argv[2]==='web') r.buildIdSha256=sha(fs.readFileSync('apps/web/.next/BUILD_ID'));
      if(entry==='dist/main.js'&&process.argv[2]==='api'){const d=p.resolve(p.dirname(require.resolve('@erp/database')),'../prisma/migrations');r.migrations=fs.readdirSync(d,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>[x.name,sha(fs.readFileSync(p.join(d,x.name,'migration.sql')))]).sort((a,b)=>a[0].localeCompare(b[0]));}
      console.log(JSON.stringify(r));`;
      const entry = s === 'web' ? 'apps/web/server.js' : 'dist/main.js';
      const proof = JSON.parse(
        docker([
          'run',
          '--rm',
          '--network',
          'none',
          '--entrypoint',
          'node',
          tag,
          '-e',
          check,
          entry,
          s,
        ]),
      );
      assert.ok(proof.uid > 0);
      if (s === 'api')
        assert.deepEqual(
          proof.migrations,
          migration.map((row) => [row.file.split('/').at(-2), row.sha256]),
        );
      results[s] = {
        imageId: im.Id,
        architecture: im.Architecture,
        configuredUser: im.Config.User,
        ...proof,
      };
    }
    const adminPass = secret(),
      migratorPass = secret(),
      runtimePass = secret();
    start('pg', 'postgres:17.12-alpine', ['--network-alias', 'postgres', '-p', '127.0.0.1::5432'], {
      POSTGRES_PASSWORD: adminPass,
      POSTGRES_DB: 'erp_release_smoke',
    });
    start('redis', 'redis:7-alpine', ['--network-alias', 'redis']);
    const pgPort = port('pg', 5432);
    assert.ok(pgPort);
    await until(
      () =>
        docker([
          'exec',
          names.pg,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'postgres',
          '-d',
          'erp_release_smoke',
        ]),
      'PostgreSQL startup',
    );
    const roles = readFileSync(
      resolve(root, 'infrastructure/docker/postgres/init-roles.sql'),
      'utf8',
    )
      .replaceAll('local_dev_migrator_only', migratorPass)
      .replaceAll('local_dev_runtime_only', runtimePass);
    docker(
      [
        'exec',
        '-i',
        names.pg,
        'psql',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        'erp_release_smoke',
      ],
      { input: roles + '\nCREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;' },
    );
    const migratorUrl =
      'postgresql://erp_migrator:' + migratorPass + '@127.0.0.1:' + pgPort + '/erp_release_smoke';
    const db = resolve(root, 'packages/database'),
      req = createRequire(resolve(root, 'package.json'));
    cmd(
      process.execPath,
      [
        resolve(db, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        'prisma.config.ts',
      ],
      { cwd: db, env: { ...process.env, DIRECT_DATABASE_URL: migratorUrl } },
    );
    const seed = req(resolve(db, 'dist/index.js'));
    await seed.seedDevelopmentDatabase(migratorUrl, 'test');
    await seed.bootstrapDevelopmentIam(migratorUrl, 'test');
    const company = seed.SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN;
    const accountId = randomUUID();
    docker(
      [
        'exec',
        '-i',
        names.pg,
        'psql',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        'erp_release_smoke',
      ],
      {
        input:
          "INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at) VALUES ('" +
          accountId +
          "','" +
          company.tenantId +
          "','" +
          company.companyId +
          "','1190','Owned release cash','asset','current_asset','debit',true,now());",
      },
    );
    const openssl =
      process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
        ? 'C:/Program Files/Git/usr/bin/openssl.exe'
        : 'openssl';
    cmd(
      openssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-subj',
        '/CN=owned-auth',
        '-addext',
        'subjectAltName=DNS:owned-auth',
        '-days',
        '1',
        '-keyout',
        resolve(temp, 'tls.key'),
        '-out',
        resolve(temp, 'tls.pem'),
      ],
      { env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } },
    );
    chmodSync(resolve(temp, 'tls.key'), 0o644);
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }),
      kid = randomUUID();
    writeFileSync(
      resolve(temp, 'jwks.json'),
      JSON.stringify({
        keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig', kid }],
      }),
    );
    const sidecar = `const f=require('node:fs');require('node:https').createServer({cert:f.readFileSync('/tls.pem'),key:f.readFileSync('/tls.key')},(q,r)=>{if(q.url!='/auth/v1/.well-known/jwks.json')return r.writeHead(404).end();r.setHeader('content-type','application/json');r.end(f.readFileSync('/jwks.json'))}).listen(8443,'0.0.0.0');`;
    start(
      'jwks',
      tags.api,
      [
        '--network-alias',
        'owned-auth',
        '--entrypoint',
        'node',
        ...bind('tls.key', '/tls.key'),
        ...bind('tls.pem', '/tls.pem'),
        ...bind('jwks.json', '/jwks.json'),
      ],
      {},
      ['-e', sidecar],
    );
    const auth = 'https://owned-auth:8443',
      issuer = auth + '/auth/v1';
    const shared = {
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgresql://erp_app_runtime:' + runtimePass + '@postgres:5432/erp_release_smoke',
      REDIS_URL: 'redis://redis:6379',
      MFA_ENFORCEMENT_MODE: 'enforced',
      SUPABASE_URL: auth,
      SUPABASE_AUTH_ISSUER: issuer,
      SUPABASE_AUTH_JWKS_URL: issuer + '/.well-known/jwks.json',
      NODE_EXTRA_CA_CERTS: '/tls.pem',
      LOG_LEVEL: 'info',
    };
    const negative = spawnSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'none',
        ...Object.keys(shared).flatMap((k) => ['--env', k]),
        tags.api,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, ...shared, MFA_ENFORCEMENT_MODE: 'advisory' },
        timeout: 20000,
        windowsHide: true,
      },
    );
    assert.notEqual(negative.status, 0);
    assert.match(negative.stdout + negative.stderr, /MFA_ENFORCEMENT_MODE/);
    results.api.productionAdvisoryRejected = true;
    start('api', tags.api, ['-p', '127.0.0.1::3001', ...bind('tls.pem', '/tls.pem')], shared);
    start('worker', tags.worker, ['-p', '127.0.0.1::3002', ...bind('tls.pem', '/tls.pem')], {
      ...shared,
      WORKER_MODE: 'active',
    });
    start('web', tags.web, ['-p', '127.0.0.1::3000'], {
      ERP_WEB_ORIGIN: 'https://owned-web.invalid',
      ERP_WEB_AUTH_ORIGIN: auth,
      ERP_WEB_API_ORIGIN: 'https://owned-api.invalid',
      ERP_WEB_AUTH_PUBLISHABLE_KEY: 'sb_publishable_' + secret(),
    });
    function discoverPorts() {
      for (const [s, p] of Object.entries({ api: 3001, worker: 3002, web: 3000 })) {
        const published = port(s, p);
        assert.ok(published, s + ' loopback port is missing');
        base[s] = 'http://127.0.0.1:' + published;
      }
    }
    discoverPorts();
    const identity = seed.SYNTHETIC_DEV_USERS.ALPHA_MY_COMPANY_ADMIN;
    const now = Math.trunc(Date.now() / 1000),
      payload = {
        sub: identity.subject,
        iss: issuer,
        aud: 'authenticated',
        iat: now,
        exp: now + 600,
        aal: 'aal2',
        email: identity.email,
      };
    const signed = packed({ alg: 'ES256', typ: 'JWT', kid }) + '.' + packed(payload);
    const token =
      signed +
      '.' +
      sign('sha256', Buffer.from(signed), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString(
        'base64url',
      );
    async function health() {
      const ready = await (
        await until(() => verify('api', '/api/v1/health/ready'), 'API ready')
      ).json();
      assert.equal(ready.status, 'ready');
      assert.equal(ready.checks.database.status, 'up');
      const w = await (await until(() => verify('worker', '/health/ready'), 'worker ready')).json();
      assert.equal(w.ready, true);
      assert.equal(w.redisVerified, true);
      assert.equal(w.mode, 'active');
      const html = await (await until(() => verify('web', '/sign-in'), 'web sign-in')).text();
      assert.match(html, /sign in/i);
      const path = base.api + '/api/v1/me/companies';
      assert.equal((await fetch(path)).status, 401);
      const business = await fetch(path, {
        headers: {
          authorization: 'Bearer ' + token,
          'x-tenant-id': identity.tenantId,
          'x-company-id': identity.companyId,
        },
      });
      assert.equal(business.status, 200);
      const body = await business.json();
      assert.ok(
        body.items.some((c) => c.id === identity.companyId || c.companyId === identity.companyId),
      );
      assert.ok(body.items.every((c) => (c.id ?? c.companyId) === identity.companyId));
      const financial = await fetch(base.api + '/api/v1/accounting/accounts/tree', {
        headers: {
          authorization: 'Bearer ' + token,
          'x-tenant-id': identity.tenantId,
          'x-company-id': identity.companyId,
        },
      });
      assert.equal(financial.status, 200);
      const accounts = await financial.json();
      assert.ok(accounts.items.some((a) => a.id === accountId));
      const other = seed.SYNTHETIC_DEV_TENANTS.ALPHA.companies[1].id;
      const outside = await fetch(base.api + '/api/v1/accounting/accounts/tree', {
        headers: {
          authorization: 'Bearer ' + token,
          'x-tenant-id': identity.tenantId,
          'x-company-id': other,
        },
      });
      assert.equal(outside.status, 403);
      return {
        chartRead: 200,
        otherCompany: 403,
        postgres: ready.checks.database.status,
        redis: ready.checks.redis.status,
        workerRedis: w.redisVerified,
        webSignIn: 200,
        anonymousBusiness: 401,
        scopedCompanies: body.items.length,
      };
    }
    const initial = await health();
    docker(['pause', names.redis]);
    try {
      assert.equal((await verify('worker', '/health/live')).status, 200);
      const unavailable = await until(async () => {
        const response = await fetch(base.worker + '/health/ready', {
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, 503);
        const details = await response.json();
        assert.equal(details.ready, false);
        assert.equal(details.redisVerified, false);
        return response.status;
      }, 'worker detects paused Redis');
      results.worker.redisPaused = { live: 200, ready: unavailable };
    } finally {
      docker(['unpause', names.redis]);
    }
    await until(() => verify('worker', '/health/ready'), 'worker recovers Redis');
    results.worker.redisRecovered = 200;

    for (const s of ['web', 'worker', 'api']) {
      const at = Date.now();
      docker(['stop', '--time', '15', names[s]]);
      const state = JSON.parse(docker(['inspect', '--format', '{{json .State}}', names[s]]));
      assert.ok([0, 143].includes(state.ExitCode));
      assert.equal(state.OOMKilled, false);
      const raw = spawnSync('docker', ['logs', names[s]], { encoding: 'utf8', windowsHide: true });
      const text = raw.stdout + raw.stderr;
      if (s === 'api') assert.match(text, /PostgreSQL runtime pool closed cleanly/);
      if (s === 'worker') assert.match(text, /Worker shut down cleanly/);
      results[s].sigterm = { exitCode: state.ExitCode, ms: Date.now() - at, oom: state.OOMKilled };
    }
    for (const s of ['api', 'worker', 'web']) docker(['start', names[s]]);
    // Docker may assign a different ephemeral host port when restarting the same container.
    discoverPorts();
    const restarted = await health();
    assert.deepEqual(restarted, initial);
    return { ...results, initial, restarted };
  } catch (error) {
    const incident = [];
    for (const key of ['api', 'worker', 'web', 'jwks']) {
      if (!names[key]) continue;
      const raw = spawnSync('docker', ['logs', '--tail', '320', names[key]], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const lines = (raw.stdout + raw.stderr)
        .split(/\r?\n/)
        .filter((x) =>
          /Fatal|Error:|started|Invalid environment|ENOENT|MODULE_NOT_FOUND|EACCES|ENOTFOUND|startup error|Error \[/.test(
            x,
          ),
        );
      const safe = lines
        .map((l) =>
          l
            .replace(/(?:postgres(?:ql)?|redis):\/\/[^\s"]+/gi, '[dependency]')
            .replace(/[A-Fa-f0-9]{45,}/g, '[redacted]'),
        )
        .slice(0, 4);
      incident.push({
        service: key,
        state: docker(['inspect', '--format', '{{.State.Status}} {{.State.ExitCode}}', names[key]]),
        lines: safe,
      });
    }
    process.stderr.write('Owned image diagnostics ' + JSON.stringify(incident) + '\n');
    throw error;
  } finally {
    for (const id of Object.values(names).reverse()) {
      const label = docker([
        'inspect',
        '--format',
        '{{index .Config.Labels "' + labelKey + '"}}',
        id,
      ]);
      if (label === network) docker(['rm', '-f', '-v', id]);
    }
    if (
      docker([
        'network',
        'inspect',
        '--format',
        '{{index .Labels "' + labelKey + '"}}',
        network,
      ]) === network
    )
      docker(['network', 'rm', network]);
  }
}
