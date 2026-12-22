import { execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { Pool } from 'pg';
import type * as ConfigModule from '../../packages/config/src';
import type * as BspStorageModule from '../../apps/api/src/modules/integrations/infrastructure/bsp-storage';
import type * as ApiConfigModule from '../../apps/api/src/config/api-config.service';
import type * as ProfileModule from '../../apps/api/src/modules/ticketing/infrastructure/party-profile-cipher';
import { APPROVED_POSTGRES_SCHEMAS } from '@erp/database';
import { startDisposablePostgres } from './disposable-postgres';
import { expect } from 'vitest';
import {
  assertRestoredCatalog,
  catalogSql,
  checkComparatorControls,
  dataManifest,
} from './financial-backup-rehearsal';
import {
  checkObjectControls,
  checksum,
  privateRecoveryFiles,
  seal,
  unseal,
  verifyObjectSet,
  type EvidenceObject,
} from './private-recovery-archive';
import {
  privateBucket,
  rawMetadata,
  recoveryWitness,
  verifyRestoredScope,
} from './private-recovery-witness';

const schemas = [...APPROVED_POSTGRES_SCHEMAS];
const requiredTables = [
  'accounting.posting_authorizations',
  'accounting.journal_entries',
  'accounting.journal_lines',
  'audit.ticketing_events',
  'audit.financial_posting_events',
  'integration.outbox_events',
  'finance.ticket_receipt_allocations',
  'finance.ticket_supplier_allocations',
  'integration.bsp_feeds',
  'integration.bsp_attempts',
  'integration.bsp_raw_objects',
  'integration.bsp_revisions',
  'integration.bsp_decisions',
  'integration.bsp_receiver_states',
  'public._prisma_migrations',
];
interface Fixture {
  container: string;
  company: string;
  second: string;
  tenant: string;
}
interface RecoveryBundle {
  format: number;
  cutoff: { time: string; id: string };
  schemas: string[];
  privateBucket: string;
  profileKey: string;
  bootstrapDigest: string;
  sourceIdentity: Record<string, string>;
  sourceContainer: string;
  migrationFiles: { migration_name: string; checksum: string; applied: boolean }[];
  erp: string;
  migrations: string;
  catalog: Parameters<typeof assertRestoredCatalog>[1];
  data: Awaited<ReturnType<typeof dataManifest>>;
  raw: Awaited<ReturnType<typeof rawMetadata>>;
  objects: EvidenceObject[];
  finance: Awaited<ReturnType<typeof recoveryWitness>>;
  operation: string;
  document: string;
  fixture: Omit<Fixture, 'container'>;
}
type PrivateHandler = RequestListener & { freeze: () => EvidenceObject[]; thaw: () => void };
function runIdentity() {
  const names = [
    'tests/integration/private-backup-rehearsal.ts',
    'tests/integration/private-recovery-archive.ts',
    'tests/integration/private-recovery-witness.ts',
    'tests/integration/financial-backup-rehearsal.ts',
    'tests/integration/phase08-ticketing.integration.test.ts',
    'tests/browser/bsp-fixture.mjs',
    'tests/browser/local-workspace.mjs',
    'apps/api/dist/main.js',
    'apps/api/dist/modules/integrations/infrastructure/bsp-storage.js',
    'apps/api/dist/modules/ticketing/infrastructure/party-profile-cipher.js',
    'apps/worker/dist/bsp-worker.service.js',
    'packages/contracts/dist/index.js',
    'packages/database/dist/index.js',
    'pnpm-lock.yaml',
  ];
  return Object.fromEntries(names.map((name) => [name, checksum(readFileSync(resolve(name)))]));
}

export function postgresCommand(id: string, args: string[], input?: Buffer) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Expected owned Testcontainers ID');
  // Custom dumps travel on stdout/stdin; Docker never writes a plaintext archive to a volume.
  return execFileSync('docker', ['exec', '-i', id, ...args], {
    input,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60000,
    windowsHide: true,
  });
}

async function rebuildPrivateStore(
  objects: EvidenceObject[],
  metadata: Awaited<ReturnType<typeof rawMetadata>>,
) {
  const req = createRequire(resolve('package.json'));
  const { parseEnv } = req('./packages/config/dist/index.js') as typeof ConfigModule;
  const { ownedStorage } = req('./tests/browser/bsp-fixture.mjs') as {
    ownedStorage: (token: string) => PrivateHandler;
  };
  const token = randomBytes(32).toString('hex');
  const handler = ownedStorage(token);
  let offline = false;
  const server = createServer((request, response) => {
    if (offline) {
      response.writeHead(503).end();
      return;
    }
    handler(request, response);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing owned storage port');
    const origin = 'http://127.0.0.1:' + String(address.port);
    const headers = { authorization: 'Bearer ' + token };
    expect(handler.freeze()).toEqual([]);
    handler.thaw();
    const bucket = await fetch(origin + '/storage/v1/bucket/' + privateBucket, { headers });
    expect(await bucket.json()).toStrictEqual({ public: false });
    for (const object of objects) {
      // Verify source path against DB metadata before accepting a destination on this server.
      const response = await fetch(origin + object.path, {
        method: 'POST',
        headers,
        body: new Uint8Array(Buffer.from(object.base64, 'base64')),
        redirect: 'error',
      });
      expect(response.status).toBe(200);
    }
    const { BspStorage } = req(
      './apps/api/dist/modules/integrations/infrastructure/bsp-storage.js',
    ) as typeof BspStorageModule;
    const { ApiConfigService } = req(
      './apps/api/dist/config/api-config.service.js',
    ) as typeof ApiConfigModule;
    const storage = new BspStorage(
      new ApiConfigService(
        parseEnv({
          NODE_ENV: 'test',
          SUPABASE_URL: origin,
          SUPABASE_SERVICE_ROLE_KEY: token,
          SUPABASE_STORAGE_BUCKET: privateBucket,
        }),
      ),
    );
    const first = metadata[0];
    if (!first) throw Error('Expected private evidence for interruption test');
    const prefix = '/storage/v1/object/' + privateBucket + '/bsp/';
    expect(first.path.startsWith(prefix)).toBe(true);
    const key = first.path.slice(prefix.length);
    offline = true;
    await expect(storage.get(key, first.digest)).rejects.toMatchObject({ status: 503 });
    offline = false;
    expect(checksum(await storage.get(key, first.digest))).toBe(first.digest);
    const listed = handler.freeze();
    verifyObjectSet(metadata, listed);
    for (const row of metadata) {
      const response = await fetch(origin + row.path, { headers, redirect: 'error' });
      expect(response.status).toBe(200);
      expect(checksum(Buffer.from(await response.arrayBuffer()))).toBe(row.digest);
      expect((await fetch(origin + row.path)).status).toBe(403);
    }
  } finally {
    server.closeAllConnections();
    if (server.listening)
      await new Promise<void>((done) =>
        server.close(() => {
          done();
        }),
      );
  }
}

export async function rehearsePrivateRecovery(
  child: ChildProcess,
  fixture: Fixture,
  operation: string,
  document: string,
) {
  const files = privateRecoveryFiles();
  const identity = runIdentity();
  const started = Date.now();
  const sourceDb = 'erp_phase07_browser';
  const receive = once(child, 'message', { signal: AbortSignal.timeout(10000) });
  child.send('freeze-owned-evidence');
  const [response] = (await receive) as [
    { objects?: EvidenceObject[]; port?: number; profileKey: string },
  ];
  const objects = response.objects;
  const port = response.port;
  if (!Array.isArray(objects) || !Number.isInteger(port))
    throw Error('Could not freeze owned evidence writes');
  const source = new Pool({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'local_test_admin_only',
    database: sourceDb,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const capture = async () => {
    const db = await source.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {
        rows: [cutoff],
      } = await db.query<{ id: string; time: string }>(
        'SELECT pg_export_snapshot() AS id, to_char(clock_timestamp() AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS time',
      );
      if (!cutoff) throw Error('Unable to export recovery cutoff');
      const archive = (options: string[]) =>
        postgresCommand(fixture.container, [
          'pg_dump',
          '-U',
          'postgres',
          '-d',
          sourceDb,
          '--format=custom',
          '--strict-names',
          '--snapshot=' + cutoff.id,
          ...options,
        ]).toString('base64');
      const erp = archive(schemas.map((s) => '--schema=' + s));
      const migrations = archive(['--table=public._prisma_migrations']);
      const catalog = (await db.query(catalogSql, [schemas])).rows;
      const data = await dataManifest(db);
      const raw = await rawMetadata(db);
      const finance = await recoveryWitness(db, operation);
      verifyObjectSet(raw, objects);
      checkObjectControls(raw, objects);
      for (const table of requiredTables)
        expect((data[table] as { rows: number }).rows, table).toBeGreaterThan(0);
      expect(finance.balances.length).toBeGreaterThan(0);
      for (const row of finance.balances) expect(row.debit).toBe(row.credit);
      expect(finance.allocations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'receipt', amount: '50.0000' }),
          expect.objectContaining({ kind: 'supplier', amount: '60.0000', document_id: document }),
        ]),
      );
      expect(finance.committed).toHaveLength(1);
      expect(finance.committed[0]).toMatchObject({
        operation_id: operation,
        document_id: document,
        status: 'posted',
      });
      const bootstrap = readFileSync(
        resolve('infrastructure/docker/postgres/init-roles.sql'),
        'utf8',
      );
      const migrationsRoot = resolve('packages/database/prisma/migrations');
      const migrationFiles = readdirSync(migrationsRoot, { withFileTypes: true })
        .filter((f) => f.isDirectory())
        .map((f) => ({
          migration_name: f.name,
          checksum: checksum(readFileSync(join(migrationsRoot, f.name, 'migration.sql'))),
          applied: true,
        }))
        .sort((a, b) => a.migration_name.localeCompare(b.migration_name));
      const bundle: RecoveryBundle = {
        format: 1,
        sourceIdentity: identity,
        sourceContainer: fixture.container,
        cutoff,
        schemas,
        privateBucket,
        profileKey: response.profileKey,
        bootstrapDigest: checksum(bootstrap),
        migrationFiles,
        erp,
        migrations,
        catalog,
        data,
        raw,
        objects,
        finance,
        operation,
        document,
        fixture: { tenant: fixture.tenant, company: fixture.company, second: fixture.second },
      };
      const path = seal(files.output, files.key(), Buffer.from(JSON.stringify(bundle)));
      await db.query('COMMIT');
      return path;
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  };
  const archive = await capture().finally(async () => {
    child.send('thaw-owned-evidence');
    await source.end();
  });
  await restorePrivateArchive(basename(archive), Date.now() - started);
}

export async function restorePrivateArchive(name: string, captureMs?: number) {
  if (!/^private-recovery-[a-f0-9]{64}\.enc$/.test(name))
    throw Error('Expected a checksum-named local synthetic recovery archive');
  const files = privateRecoveryFiles(
    process.env.ERP_RECOVERY_REPLAY_ARCHIVE === name ? name : undefined,
  );
  const identity = runIdentity();
  const recoveryStarted = Date.now();
  const sealed = readFileSync(join(files.output, name));
  expect(name).toBe('private-recovery-' + checksum(sealed) + '.enc');
  const corrupt = Buffer.from(sealed);
  corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 1;
  expect(() => unseal(corrupt, files.key())).toThrow();
  expect(() => unseal(sealed, randomBytes(32))).toThrow();
  const bundle = JSON.parse(unseal(sealed, files.key()).toString('utf8')) as RecoveryBundle;
  expect(bundle.format).toBe(1);
  const destination = await startDisposablePostgres(
    'erp_private_recovered',
    randomBytes(32).toString('hex'),
  );
  const target = new Pool({
    connectionString: destination.getConnectionUri(),
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const url = new URL(destination.getConnectionUri());
  url.username = 'erp_app_runtime';
  url.password = 'local_dev_runtime_only';
  const runtime = new Pool({ connectionString: url.href, max: 1, connectionTimeoutMillis: 5000 });
  try {
    expect(destination.getId()).not.toBe(bundle.sourceContainer);
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(url.hostname);
    expect(bundle.schemas).toEqual(schemas);
    expect(bundle.privateBucket).toBe(privateBucket);
    const bootstrap = readFileSync(
      resolve('infrastructure/docker/postgres/init-roles.sql'),
      'utf8',
    );
    expect(checksum(bootstrap)).toBe(bundle.bootstrapDigest);
    expect(
      (
        await target.query('SELECT nspname FROM pg_namespace WHERE nspname=ANY($1::text[])', [
          schemas,
        ])
      ).rows,
    ).toHaveLength(0);
    await target.query(bootstrap);
    await target.query('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN');
    for (const part of [bundle.erp, bundle.migrations])
      postgresCommand(
        destination.getId(),
        [
          'pg_restore',
          '-U',
          'postgres',
          '-d',
          'erp_private_recovered',
          '--exit-on-error',
          '--single-transaction',
        ],
        Buffer.from(part, 'base64'),
      );
    const db = await target.connect();
    try {
      expect(await dataManifest(db)).toEqual(bundle.data);
      const expected =
        process.env.ERP_RECOVERY_EXPECTED_CURRENCY ?? process.env.ERP_TEST_CURRENCY_REHEARSAL;
      const company = await db.query<{ currency: string; zone: string }>(
        'SELECT base_currency AS currency, timezone AS zone FROM platform.companies WHERE tenant_id=$1 AND id=$2',
        [bundle.fixture.tenant, bundle.fixture.company],
      );
      if (expected) {
        expect(['BDT', 'MYR']).toContain(expected);
        expect(company.rows).toEqual([
          { currency: expected, zone: expected === 'BDT' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur' },
        ]);
      }
      await assertRestoredCatalog(db, bundle.catalog, (await db.query(catalogSql, [schemas])).rows);
      await checkComparatorControls(db);
      const history = (
        await db.query(
          'SELECT migration_name,checksum,finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied FROM public._prisma_migrations ORDER BY migration_name',
        )
      ).rows;
      expect(history).toEqual(bundle.migrationFiles);
      const financial = await recoveryWitness(db, bundle.operation);
      expect(financial).toEqual(bundle.finance);
      const metadata = await rawMetadata(db);
      expect(metadata).toEqual(bundle.raw);
      verifyObjectSet(metadata, bundle.objects);
      await rebuildPrivateStore(bundle.objects, metadata);
      const { PartyProfileCipher } = createRequire(resolve('package.json'))(
        './apps/api/dist/modules/ticketing/infrastructure/party-profile-cipher.js',
      ) as typeof ProfileModule;
      const profiles = (
        await db.query<{ tenant_id: string; company_id: string; party_id: string; sealed: string }>(
          "SELECT p.tenant_id,p.company_id,p.party_id,p.sealed FROM travel.party_profiles p JOIN travel.ticket_parties t ON t.id=p.party_id WHERE t.code='RECOVERY-PROFILE'",
        )
      ).rows;
      const profile = profiles[0];
      if (!profile || profiles.length !== 1) throw Error('Missing recovered customer profile');
      const binding = JSON.stringify([
        'party-profile',
        profile.tenant_id,
        profile.company_id,
        profile.party_id,
      ]);
      expect(new PartyProfileCipher(bundle.profileKey).open(profile.sealed, binding)).toEqual({
        note: 'Synthetic recovery verification',
      });
      const scoped = await runtime.connect();
      try {
        await verifyRestoredScope(
          scoped,
          bundle.fixture.tenant,
          bundle.fixture.company,
          bundle.fixture.second,
          financial.committed[0] as Parameters<typeof verifyRestoredScope>[4],
        );
      } finally {
        scoped.release();
      }
      // Exercise the financial comparator against actual removed links on the disposable destination.
      await db.query('BEGIN');
      try {
        await db.query('ALTER TABLE finance.ticket_supplier_allocations DISABLE TRIGGER USER');
        expect(
          (
            await db.query('DELETE FROM finance.ticket_supplier_allocations WHERE document_id=$1', [
              bundle.document,
            ])
          ).rowCount,
        ).toBeGreaterThan(0);
        const damaged = await recoveryWitness(db, bundle.operation);
        expect(() => {
          expect(damaged).toEqual(bundle.finance);
        }).toThrow();
      } finally {
        await db.query('ROLLBACK');
      }
      expect(await recoveryWitness(db, bundle.operation)).toEqual(bundle.finance);
      expect(runIdentity()).toEqual(identity);
      const result = {
        cutoff: bundle.cutoff.time,
        pgSnapshot: bundle.cutoff.id,
        countryProfile: company.rows[0],
        captureMs: captureMs ?? null,
        restoreAndVerifyMs: Date.now() - recoveryStarted,
        archive: name,
        encryptedArchiveSha256: checksum(sealed),
        archiveBytes: sealed.length,
        sourceAndArtifactSha256: bundle.sourceIdentity,
        restoreSourceAndArtifactSha256: identity,
        schemas: bundle.schemas,
        tableCount: Object.keys(bundle.data).length,
        catalogEntries: bundle.catalog.length,
        migrations: history.length,
        tableDigests: bundle.data,
        profile: {
          bucket: bundle.privateBucket,
          bootstrapSha256: bundle.bootstrapDigest,
          privateProfileDecrypted: true,
        },
        objects: metadata,
        operation: bundle.operation,
        financial,
        controls: [
          'modified ciphertext',
          'unrelated encryption key',
          'recovered protected customer profile',
          'missing private bytes',
          'orphan private bytes',
          'changed private bytes',
          'changed or missing CHECK',
          'unexpected runtime grant',
          'removed FORCE RLS',
          'missing supplier allocation',
          'private object unauthenticated GET',
          'private store interruption 503 and authenticated ERP adapter read after restoration',
          'RLS scope including context cleanup',
          'runtime denied migration history',
        ],
      };
      const report = join(
        files.output,
        'restore-verification-' + checksum(sealed) + '-' + String(recoveryStarted) + '.json',
      );
      writeFileSync(report, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      process.stdout.write(
        'PRIVATE_RECOVERY ' +
          JSON.stringify({
            report: basename(report),
            countryProfile: company.rows[0],
            cutoff: result.cutoff,
            archiveSha256: result.encryptedArchiveSha256,
            durationMs: result.restoreAndVerifyMs,
            objects: metadata.length,
            migrations: history.length,
          }) +
          '\n',
      );
    } finally {
      db.release();
    }
  } finally {
    await Promise.all([runtime.end(), target.end()]);
    await destination.stop();
  }
}
