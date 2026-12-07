import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const registerBoundary = '20261203020000_daily_collections';
const visibilityBoundary = '20261203030000_operational_staff_handoff';
const forward = '20261205010000_receipt_register_visibility';

function definition(sql, header) {
  const start = sql.indexOf(header);
  assert.ok(start >= 0);
  const body = sql.indexOf(' AS $$', start);
  const end = sql.indexOf('$$;', body + 6);
  assert.ok(body > start && end > body);
  return sql.slice(start, end + 3);
}

// This acceptance test needs the existing synthetic local-workspace fixture. Test routines and
// grants live exclusively inside a transaction rolled back before the fixture is released.
export async function verifyPolicy(
  { pg, admin, connection, tenant, primary, profileDir },
  root,
  reviewed,
) {
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname) ||
    connection.pathname !== '/erp_phase07_browser'
  )
    throw Error('Expected disposable loopback fixture');
  const directory = 'packages/database/prisma/migrations';
  const manifest = async (base) => {
    const folder = join(base, directory);
    const names = (await readdir(folder, { withFileTypes: true }))
      .filter((f) => f.isDirectory())
      .map((f) => f.name)
      .sort();
    return Promise.all(
      names.map(async (name) => [
        name,
        createHash('sha256')
          .update(await readFile(join(folder, name, 'migration.sql')))
          .digest('hex'),
      ]),
    );
  };
  const old = await manifest(reviewed);
  const current = await manifest(root);
  assert.equal(old.length, 43);
  assert.equal(current.length, 50);
  assert.deepEqual(current.slice(0, 43), old);
  assert.equal(current[43][0], forward);
  assert.equal(current[44][0], '20261205020000_daily_ticket_issuance');
  assert.equal(current[45][0], '20261205030000_exception_management');
  assert.equal(current[46][0], '20261205040000_exception_detectors');
  assert.deepEqual(
    current.slice(47).map(([name]) => name),
    [
      '20261205050000_exception_coverage',
      '20261205060000_exception_disposition',
      '20261205070000_exception_bsp_parity',
    ],
  );
  const applied = await admin.query(
    'SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
  );
  assert.deepEqual(
    applied.rows.map((row) => [row.migration_name, row.checksum]),
    current,
  );
  const routine = 'travel.ticket_visible(travel.ticket_documents,text,boolean,boolean,boolean)';
  const privileges = (
    await admin.query(
      "SELECT pg_get_userbyid(proowner) AS owner,prosecdef AS definer,has_function_privilege('erp_app_runtime',oid,'EXECUTE') AS runtime,has_function_privilege('anon',oid,'EXECUTE') AS anon,has_function_privilege('authenticated',oid,'EXECUTE') AS authenticated FROM pg_proc WHERE oid=$1::regprocedure",
      [routine],
    )
  ).rows[0];
  assert.deepEqual(privileges, {
    owner: 'erp_migrator',
    definer: false,
    runtime: false,
    anon: false,
    authenticated: false,
  });
  const actors = (
    await admin.query(
      'SELECT id,display_name FROM platform.users WHERE display_name=ANY($1) ORDER BY display_name',
      [
        [
          'Demo developer',
          'Demo limited-reviewer',
          'Demo operator-a',
          'Demo outside',
          'Demo supervisor',
        ],
      ],
    )
  ).rows;
  assert.equal(actors.length, 5);
  const client = new pg.Client({ connectionString: connection.href });
  await client.connect();
  const outcomes = [];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query('SET LOCAL ROLE erp_migrator');
    const read = async (name) =>
      (await readFile(join(reviewed, directory, name, 'migration.sql'), 'utf8')).replace(
        /\r\n/g,
        '\n',
      );
    const previousVisibility = definition(
      await read(visibilityBoundary),
      'CREATE OR REPLACE FUNCTION travel.ticket_visible(',
    ).replace(
      'CREATE OR REPLACE FUNCTION travel.ticket_visible',
      'CREATE FUNCTION travel.freeze_reference_visibility',
    );
    const previousRegister = definition(
      await read(registerBoundary),
      'CREATE OR REPLACE FUNCTION travel.sale_receipt_register(',
    )
      .replace(
        'CREATE OR REPLACE FUNCTION travel.sale_receipt_register',
        'CREATE FUNCTION travel.freeze_reference_register',
      )
      .replaceAll('travel.ticket_visible(', 'travel.freeze_reference_visibility(');
    await client.query(previousVisibility);
    await client.query(previousRegister);
    await client.query(
      'REVOKE ALL ON FUNCTION travel.freeze_reference_visibility(travel.ticket_documents,text) FROM PUBLIC,erp_app_runtime',
    );
    await client.query(
      'REVOKE ALL ON FUNCTION travel.freeze_reference_register(text,jsonb) FROM PUBLIC',
    );
    await client.query(
      'GRANT EXECUTE ON FUNCTION travel.freeze_reference_register(text,jsonb) TO erp_app_runtime',
    );
    await client.query('SET LOCAL ROLE erp_app_runtime');
    const assertion = await client.query(
      'SELECT current_user AS role, rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user',
    );
    assert.deepEqual(assertion.rows[0], { role: 'erp_app_runtime', bypass: false });
    for (const actor of actors) {
      await client.query(
        "SELECT set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true),set_config('app.current_scope_level','company',true)",
        [tenant, primary.id, actor.id],
      );
      for (const filter of [
        { pnr: 'UXPROB', page: 1, pageSize: 50 },
        { pnr: 'UXHIST', status: 'posted', page: 1, pageSize: 25 },
        { pnr: 'UXPROB', preparer: 'me', page: 2, pageSize: 25 },
      ]) {
        const results = [];
        for (const routineName of [
          'travel.freeze_reference_register',
          'travel.sale_receipt_register',
        ]) {
          await client.query('SAVEPOINT variant');
          try {
            results.push(
              (
                await client.query('SELECT ' + routineName + '($1,$2::jsonb) AS report', [
                  actor.id,
                  JSON.stringify(filter),
                ])
              ).rows[0].report,
            );
          } catch (error) {
            await client.query('ROLLBACK TO SAVEPOINT variant');
            if (error.code !== '42501') throw error;
            results.push({ code: error.code, reason: error.message });
          }
          await client.query('RELEASE SAVEPOINT variant');
        }
        assert.deepEqual(results[0], results[1]);
        outcomes.push({
          actor: actor.display_name,
          filter,
          total: results[1].total,
          rows: results[1].items?.length,
          denial: results[1].code,
        });
      }
    }
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
  assert.equal(
    outcomes.find((v) => v.actor === 'Demo developer' && v.filter.pnr === 'UXPROB')?.total,
    53,
  );
  assert.ok(outcomes.some((v) => v.actor === 'Demo outside' && v.denial === '42501'));
  await writeFile(
    join(profileDir, 'applied-register-confirmation.json'),
    JSON.stringify(
      {
        unchangedPredecessors: 43,
        applied: current.length,
        newMigration: current[43],
        privileges,
        outcomes,
      },
      null,
      2,
    ) + '\n',
  );
}
