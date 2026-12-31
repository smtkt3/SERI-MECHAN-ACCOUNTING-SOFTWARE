import { readdirSync } from 'node:fs';
import { join } from 'node:path';
// Only the caller's new network-disabled tmpfs container. Never inspect or
// restore workspaces when bootstrapping a portable rehearsal.
export async function configureFresh(c, psql, read, log) {
  const root = 'packages/database/prisma/migrations';
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  if (dirs.some((name) => !/^\d{14}_[\w-]+$/.test(name))) throw Error('Unexpected migration name');
  await psql(c, read('../../infrastructure/docker/postgres/init-roles.sql'));
  // A new connection cannot share transaction state with setup. End the stream
  // on the first error and never apply migrations in a running API.
  const script = dirs
    .map(
      (name) => '\n-- ' + name + '\n' + read('../../' + join(root, name, 'migration.sql')) + '\n',
    )
    .join('\n');
  await psql(c, 'SET ROLE erp_migrator;\n' + script);
  await psql(c, 'ALTER ROLE erp_migrator NOLOGIN;CREATE ROLE sm_disposable_scale_marker NOLOGIN;');
  await psql(c, read('scale-template.sql'), {
    currency: c.currency,
    edition: c.ed,
    framework: c.ed === 'MY' ? 'mpers' : 'mfrs',
  });
  c.firms = JSON.parse(await psql(c, read('scale-fixture.sql')));
  if (c.firms.length !== 250) throw Error('Wrong agency count');
  if (process.argv.includes('--tuned') || process.argv.includes('--desktop'))
    await psql(c, 'VACUUM (ANALYZE);');
  const baseline = await psql(
    c,
    `SELECT current_database(),
    (SELECT count(*) FROM platform.tenants WHERE code LIKE 'load-%'),
    (SELECT count(*) FROM platform.users WHERE primary_email LIKE 'money-load-%@example.invalid'),
    (SELECT count(*) FROM config.split_payment_companies),
    (SELECT count(*) FROM config.split_receipt_companies),
    (SELECT count(*) FROM accounting.journal_entries),
    (SELECT count(*) FROM accounting.journal_lines),
    (SELECT count(*) FROM accounting.posting_authorizations),
    (SELECT count(*) FROM travel.ticket_documents)`,
  );
  if (baseline !== [c.db, 250, 5000, 250, 250, 0, 0, 0, 0].join('|'))
    throw Error('Unexpected synthetic baseline');
  c.before = baseline;

  log(c.ed, { fresh: true, migrations: dirs.length, agencies: 250, profiles: 5000 });
}
