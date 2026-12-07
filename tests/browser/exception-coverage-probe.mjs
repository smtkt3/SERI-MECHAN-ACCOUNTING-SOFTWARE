import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const rule = 'receipt-draft-stale';
const marker = '011e0000-0000-7000-8000-000000000001';
const routine = 'business.exception_candidates(text,text,text,text)';

async function scope(client, tenant, company, actor) {
  await client.query(
    "SELECT set_config('app.current_tenant_id',$1,true), set_config('app.current_company_id',$2,true), set_config('app.current_actor_id',$3,true), set_config('app.current_scope_level','company',true), set_config('app.exception_provider_scope','{}',true)",
    [tenant, company, actor],
  );
}

async function writeDraftEvidence(admin, tenant, company, actor, query, params) {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await scope(client, tenant, company, actor);
    await client.query("SELECT set_config('app.journal_gateway','on',true)");
    const result = await client.query(query, params);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seedDrafts(admin, tenant, company, actor, count, explicitId = null) {
  const {
    rows: [party],
  } = await admin.query(
    "SELECT id FROM travel.ticket_parties WHERE (tenant_id,company_id) = ($1,$2) AND kind IN ('agent','direct') ORDER BY id LIMIT 1",
    [tenant, company],
  );
  assert.ok(party, 'test fixture requires a ticket customer');
  const { rows } = await writeDraftEvidence(
    admin,
    tenant,
    company,
    actor,
    "WITH inserted AS (INSERT INTO travel.ticket_documents(id,tenant_id,company_id,kind,customer_id,accounting_date,currency,prepared_by,prepared_subject) SELECT coalesce($5::uuid,accounting.journal_uuid_v7()),$1::uuid,$2::uuid,'receipt',$4::uuid,current_date-10,'MYR',$3::uuid,$3::uuid::text FROM generate_series(1,$6::integer) RETURNING id) INSERT INTO travel.ticket_revisions(id,tenant_id,company_id,document_id,revision,draft,created_at) SELECT accounting.journal_uuid_v7(),$1,$2,id,1,'{}'::jsonb,now()-interval '10 days' FROM inserted RETURNING document_id AS id",
    [tenant, company, actor, party.id, explicitId, count],
  );
  return rows.map((row) => row.id).sort();
}

export async function verifyExceptionCoverage({ admin, tenant, company, actor }) {
  assert.ok([tenant, company, actor].every((id) => /^[a-f0-9-]{36}$/i.test(id)));
  async function asRuntime(sql, params = [actor]) {
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE erp_app_runtime');
      await scope(client, tenant, company, actor);
      const { rows } = await client.query(sql, params);
      await client.query('COMMIT');
      return rows[0].value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  const scan = () => asRuntime('SELECT business.exception_scan($1) AS value');
  const summary = () => asRuntime('SELECT business.exception_summary($1) AS value');
  const detector = async () => (await summary()).detectors.find((entry) => entry.key === rule);
  const tests = [];

  async function readMarker(client = admin) {
    const {
      rows: [row],
    } = await client.query(
      'SELECT coverage, coverage_scope, sweep_started_at, observed_at FROM business.exception_scans WHERE (tenant_id,company_id,actor_id)=($1,$2,$3)',
      [tenant, company, actor],
    );
    return row;
  }
  async function caseCount(ids, condition) {
    const {
      rows: [row],
    } = await admin.query(
      'SELECT count(*)::integer AS total FROM business.exception_cases WHERE (tenant_id,company_id,rule)=($1,$2,$3) AND source_id=ANY($4::text[]) AND ($5::text IS NULL OR source_condition=$5)',
      [tenant, company, rule, ids, condition],
    );
    return row.total;
  }
  async function sweep() {
    const pages = [];
    for (let index = 0; index < 32; index++) {
      const page = await scan();
      pages.push(page);
      assert.notEqual(page.state, 'busy', 'unexpected concurrent scan in fixture');
      if (!page.more) return pages;
    }
    throw new Error('fixture sweep did not exhaust candidate and exact pages');
  }

  const active = await detector();
  assert.ok(active, 'actor must have the source and Inbox grants');
  assert.equal(active.state, 'not_scanned', 'use a fixture that has not run the Inbox scanner');
  assert.equal(active.lastSuccessAt, null);
  const seeded = await seedDrafts(admin, tenant, company, actor, 105);

  const first = await scan();
  assert.equal(first.more, true);
  assert.ok(!['complete', 'busy', 'failed'].includes(first.state));
  const firstCoverage = await detector();
  assert.equal(firstCoverage.state, 'incomplete');
  assert.equal(firstCoverage.lastSuccessAt, null);
  const checkpoint = await readMarker();
  assert.ok(checkpoint.coverage[rule].candidateCursor, 'advance first candidate page');
  assert.ok(
    (await caseCount(seeded, 'active')) < seeded.length,
    'first page must leave undiscovered drafts',
  );

  const locker = await admin.connect();
  try {
    await locker.query('BEGIN');
    await locker.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('exception-scan:'||$1||':'||$2,0))",
      [tenant, company],
    );
    assert.deepEqual(await scan(), { processed: 0, state: 'busy', more: true, unavailable: false });
    assert.deepEqual(await readMarker(), checkpoint);
  } finally {
    await locker.query('ROLLBACK');
    locker.release();
  }
  tests.push('A competing runtime call reported busy and left the durable checkpoint unchanged');

  const [arrived] = await seedDrafts(admin, tenant, company, actor, 1, marker);
  assert.ok(checkpoint.coverage[rule].candidateCursor > rule + ':' + arrived);
  await sweep();
  const current = await detector();
  assert.equal(current.state, 'current');
  assert.ok(current.lastSuccessAt);
  assert.equal(await caseCount(seeded, 'active'), seeded.length);
  await sweep();
  assert.equal(
    await caseCount([arrived], 'active'),
    1,
    'a newly eligible draft behind the checkpoint is picked up on the next pass',
  );
  tests.push(
    'Committed candidate cursor resumed through new runtime transactions and the next sweep picked up a draft behind the cursor',
  );

  const previousSuccessAt = (await detector()).lastSuccessAt;
  const all = [...seeded, arrived];
  const financialBefore = (
    await admin.query(
      "SELECT jsonb_build_array((SELECT md5(coalesce(string_agg(j::text,'|' ORDER BY j.id),'')) FROM accounting.journal_entries j WHERE (j.tenant_id,j.company_id)=($1,$2)), (SELECT md5(coalesce(string_agg(j::text,'|' ORDER BY j.id),'')) FROM finance.ticket_open_items j WHERE (j.tenant_id,j.company_id)=($1,$2))) AS value",
      [tenant, company],
    )
  ).rows[0].value;
  await writeDraftEvidence(
    admin,
    tenant,
    company,
    actor,
    "WITH advanced AS (UPDATE travel.ticket_documents SET revision=2,version=2 WHERE id=ANY($1::uuid[]) RETURNING id,tenant_id,company_id) INSERT INTO travel.ticket_revisions(id,tenant_id,company_id,document_id,revision,draft) SELECT accounting.journal_uuid_v7(),tenant_id,company_id,id,2,'{}'::jsonb FROM advanced",
    [all],
  );
  const stock = (
    await admin.query('SELECT pg_get_functiondef($1::regprocedure) AS value', [routine])
  ).rows[0].value;
  const [unavailable, invalid, missing] = seeded;
  const failure = stock.replace(
    /\bBEGIN\b/,
    'BEGIN' +
      [
        "IF requested_rule='receipt-draft-stale' THEN",
        "  IF requested_source='" +
          unavailable +
          "' THEN RAISE EXCEPTION 'Synthetic exact-only scope failure' USING ERRCODE='58000';",
        "  ELSIF requested_source='" +
          invalid +
          "' THEN RAISE EXCEPTION 'Synthetic exact-only invalid evidence' USING ERRCODE='22000';",
        "  ELSIF requested_source='" + missing + "' THEN RETURN;",
        '  END IF;',
        'END IF;',
      ]
        .map((line) => '\n  ' + line)
        .join(''),
  );
  assert.notEqual(stock, failure);
  try {
    await admin.query(failure);
    const beginning = await scan();
    assert.equal(beginning.more, true);
    assert.equal((await detector()).state, 'incomplete');
    const pages = await sweep();
    assert.ok(pages.length > 1, 'existing-case population requires more than one remaining page');
    assert.equal(pages.at(-1).state, 'partial');
    const visible = await detector();
    assert.equal(visible.state, 'partial');
    assert.equal(visible.lastSuccessAt, previousSuccessAt);
    assert.ok(!Object.hasOwn(visible, 'diagnostics'), 'ordinary summary excludes diagnostics');
    const markerRow = await readMarker();
    for (const kind of ['source_unavailable', 'invalid_evidence', 'missing']) {
      assert.equal(markerRow.coverage[rule].diagnostics[kind], 1);
    }
    assert.equal(markerRow.coverage[rule].diagnostics.verified_cleared, all.length - 3);
    assert.equal(await caseCount([unavailable, invalid, missing], 'unavailable'), 3);
    assert.equal(await caseCount(all, 'cleared'), all.length - 3);
    tests.push(
      'Exact observations required multiple pages, preserved successful clearances and retained safe failure categories privately',
    );
  } finally {
    await admin.query(stock);
  }
  await sweep();
  assert.equal((await detector()).state, 'current');
  assert.equal(await caseCount(all, 'cleared'), all.length);
  const financialAfter = (
    await admin.query(
      "SELECT jsonb_build_array((SELECT md5(coalesce(string_agg(j::text,'|' ORDER BY j.id),'')) FROM accounting.journal_entries j WHERE (j.tenant_id,j.company_id)=($1,$2)), (SELECT md5(coalesce(string_agg(j::text,'|' ORDER BY j.id),'')) FROM finance.ticket_open_items j WHERE (j.tenant_id,j.company_id)=($1,$2))) AS value",
      [tenant, company],
    )
  ).rows[0].value;
  assert.deepEqual(financialAfter, financialBefore);
  tests.push('Restored probes recovered the same cases without journal or open-item changes');

  const isolated = await admin.connect();
  try {
    await isolated.query('BEGIN');
    await isolated.query(
      "UPDATE business.exception_scans SET coverage=jsonb_set(coverage,ARRAY[$4,'lastSuccessStartedAt'],to_jsonb(statement_timestamp()-interval '31 minutes')) WHERE (tenant_id,company_id,actor_id)=($1,$2,$3)",
      [tenant, company, actor, rule],
    );
    await scope(isolated, tenant, company, actor);
    await isolated.query('SET LOCAL ROLE erp_app_runtime');
    const expired = (
      await isolated.query('SELECT business.exception_summary($1) AS value', [actor])
    ).rows[0].value.detectors.find((entry) => entry.key === rule);
    assert.equal(expired.state, 'stale');
    await isolated.query('RESET ROLE');
    await isolated.query(
      "DELETE FROM platform.role_permissions rp USING platform.permissions p WHERE rp.permission_id=p.id AND p.code='travel.ticketing.read' AND rp.role_id IN (SELECT role_id FROM platform.role_assignments WHERE tenant_id=$1 AND user_id=$2 AND (scope_level='tenant' OR company_id=$3) AND status='active')",
      [tenant, actor, company],
    );
    await isolated.query('SET LOCAL ROLE erp_app_runtime');
    const narrowed = (
      await isolated.query('SELECT business.exception_summary($1) AS value', [actor])
    ).rows[0].value;
    assert.ok(!narrowed.detectors.some((entry) => entry.key === rule));
    assert.ok(
      narrowed.detectors.every((entry) => ['not_scanned', 'unavailable'].includes(entry.state)),
    );
    tests.push(
      'Freshness expires after 30 minutes and a narrower permission scope cannot reuse prior coverage',
    );
  } finally {
    await isolated.query('ROLLBACK');
    isolated.release();
  }

  return { result: 'passed', draftCount: all.length, tests, financialBefore, financialAfter };
}
