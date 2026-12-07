import { ownedSftp } from './bsp-fixture.mjs';
import { password } from './auth-fixture.mjs';
import { BspWorkerService } from '../../apps/worker/dist/bsp-worker.service.js';

export async function populateCapacityBsp(fixture, admin, maker, document, ticket, from, to) {
  if (![fixture.api, fixture.auth].every((origin) => /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)))
    throw Error('Expected loopback endpoints');
  const server = await ownedSftp();
  const feed = server.feed;
  const worker = new BspWorkerService({ WORKER_MODE: 'active', NODE_ENV: 'test' });
  const bindings = {
    BSP_RELAY: JSON.stringify({
      apiOrigin: fixture.api,
      authOrigin: fixture.auth,
      publishableKey: 'fixture-local-publishable',
      email: 'bsp-receiver@workspace.example.invalid',
      password,
      tenantId: fixture.tenant,
      companyId: fixture.company,
    }),
    BSP_DESTINATION: JSON.stringify({
      ...feed,
      tenantId: fixture.tenant,
      companyId: fixture.company,
    }),
    BSP_SYNTHETIC_COMPANY: fixture.company,
    [feed.secretRef]: JSON.stringify(server.credentials),
  };
  const prior = Object.fromEntries(Object.keys(bindings).map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, bindings);
    const settings = await admin('integrations/bsp/settings', 'PATCH', {
      version: 0,
      config: feed,
    });
    if (settings.status !== 200) throw Error('BSP setup returned ' + settings.status);
    worker.onModuleInit();
    for (const [revision, amount] of [
      [1, '90.0000'],
      [2, '91.0000'],
    ]) {
      const row = {
        event: 'CAPACITY-001',
        ticket,
        issuer: '001',
        kind: 'sale',
        coupon: 'ALL',
        document,
        date: to,
        currency: 'MYR',
        amount,
      };
      const source = {
        format: 'synthetic-v1',
        publisher: feed.publisher,
        feed: feed.feed,
        agency: feed.agency,
        cycle: 'JAN',
        document: 'CAPACITY',
        periodFrom: from,
        periodTo: to,
        revision,
        count: 1,
        rows: [row],
        totals: { MYR: amount },
      };
      const started = performance.now();
      const upload = await maker('integrations/bsp/manual', 'POST', {
        version: 1,
        name: 'capacity-' + revision + '.bsp',
        bytes: Buffer.from(JSON.stringify(source)).toString('base64'),
      });
      if (upload.status !== 201) throw Error('BSP upload returned ' + upload.status);
      let done = false;
      for (let i = 0; i < 55; i++) {
        const overview = await maker('integrations/bsp');
        done =
          overview.status === 200 &&
          overview.data.revisions.some((r) => r.document === 'CAPACITY' && r.number === revision);
        if (done) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!done) throw Error('Expected BSP evidence revision ' + revision);
      process.stdout.write(
        'DEBUG09_WORKER ' +
          JSON.stringify({
            revision,
            uploadToObservedRevisionMs: Math.round(performance.now() - started),
            pollMs: 250,
          }) +
          '\n',
      );
    }
  } finally {
    worker.onModuleDestroy();
    await server.close();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
