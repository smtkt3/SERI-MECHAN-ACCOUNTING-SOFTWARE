const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { validateAdmin, role } = require('./administrator.cjs');

// ADR-032/034/035 synthetic fixtures. These are not statutory or professional decisions.
// The existing service, payroll, and treasury accounts keep their independent mappings.
const accounts = [
  ['cash', '1011', 'Ticket cash desk', 'asset', 'current_asset', 'debit', 'cash_in_hand'],
  ['bank', '1111', 'Ticket settlement bank', 'asset', 'current_asset', 'debit', 'bank_account'],
  ['agent', '1211', 'B2B agent control', 'asset', 'current_asset', 'debit'],
  ['direct', '1212', 'Direct customer control', 'asset', 'current_asset', 'debit'],
  ['payable', '2111', 'Ticket supplier control', 'liability', 'current_liability', 'credit'],
  ['revenue', '4111', 'Ticket selling income', 'income', 'operating_revenue', 'credit'],
  ['cost', '5111', 'Ticket supplier cost', 'expense', 'operating_expense', 'debit'],
  ['hotelReceivable', '1271', 'Hotel invoices receivable', 'asset', 'current_asset', 'debit'],
  ['hotelIncome', '4271', 'Hotel sales', 'income', 'operating_revenue', 'credit'],
  ['hotelCost', '5271', 'Hotel booking cost', 'expense', 'direct_cost', 'debit'],
  ['hotelPayable', '2271', 'Hotel invoices payable', 'liability', 'current_liability', 'credit'],
  [
    'incentiveReceivable',
    '1272',
    'Incentive invoices receivable',
    'asset',
    'current_asset',
    'debit',
  ],
  ['incentiveIncome', '4272', 'Incentive income', 'income', 'operating_revenue', 'credit'],
  [
    'incentiveTax',
    '2272',
    'Incentive invoice tax payable',
    'liability',
    'current_liability',
    'credit',
  ],
];
const purposes = {
  agent: 'b2b_agent_receivables',
  direct: 'trade_receivables',
  payable: 'trade_payables',
};
const kinds = ['contra', 'payment', 'receive', 'journal', 'hotel', 'incentive'];
const marker = 'BD-4868-SYNTHETIC-POSTING';
const sourceCode = 'BD-TEST-SOURCE';

async function scope(db, t, c, actor) {
  await db.query("SET LOCAL lock_timeout='5s'");
  await db.query(
    "SELECT set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true)",
    [t, c, actor],
  );
  for (const name of ['accounting_calendar', 'accounting_coa']) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1||':'||$2||':'||$3,0))", [
      name,
      t,
      c,
    ]);
  }
}
async function checkEmpty(db) {
  const result = await db.query(`SELECT NOT EXISTS(SELECT FROM accounting.journal_entries)
   AND NOT EXISTS(SELECT FROM travel.ticket_documents) AS empty`);
  assert.equal(
    result.rows[0].empty,
    true,
    'Posting setup is for the empty BD development installation only',
  );
}

async function prepare(rt, { tenant: t, company: c, branch, uuid, secondSource }, actor, original) {
  const pair = [t, c];
  await scope(rt, t, c, actor);
  const anchor = await rt.query(
    `SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date::text AS day
 FROM platform.companies co JOIN platform.branches b ON (b.tenant_id,b.company_id)=(co.tenant_id,co.id)
 JOIN platform.company_editions e ON (e.tenant_id,e.company_id)=(co.tenant_id,co.id)
 WHERE (co.tenant_id,co.id,b.id)=($1,$2,$3) AND co.status='active' AND b.status='active'
 AND co.registration_number='DEV-BD-4868' AND co.code='BD-DAC' AND co.base_currency='BDT'
 AND co.timezone='Asia/Dhaka' AND e.edition='BD' FOR SHARE OF co`,
    [t, c, branch],
  );
  assert.equal(anchor.rowCount, 1);
  const { day } = anchor.rows[0];
  const profile = await rt.query(
    `SELECT id,current_policy_version AS version,policy_payload AS payload
 FROM config.company_financial_profiles WHERE (tenant_id,company_id)=($1,$2)
 AND first_posting_locked_at IS NULL AND professional_approval_ref='BD-LOCAL-PAYROLL-TEST'
 AND created_by_user_id=$3 AND configuration_status='approved' AND approved_by_user_id<>$3
 AND reporting_currency_code='BDT' FOR UPDATE`,
    [t, c, actor],
  );
  assert.equal(profile.rowCount, 1);
  const p = profile.rows[0];
  const versions = await rt.query(
    `SELECT id,policy_version,policy_payload,effective_from::text AS start,professional_approval_ref AS ref
 FROM config.accounting_policy_versions WHERE (tenant_id,company_id)=($1,$2)
 AND profile_id=$3 AND status<>'superseded' AND approved_by_user_id<>created_by_user_id
 AND status='approved' AND effective_from <= $4::date AND effective_to IS NULL
 AND base_currency_code='BDT' FOR UPDATE`,
    [t, c, p.id, day],
  );
  assert.equal(versions.rowCount, 1);
  const policy = versions.rows[0];
  assert.equal(p.version, policy.policy_version);
  assert.deepEqual(p.payload, policy.policy_payload);
  const existing = policy.ref === marker;
  assert(existing ? [2, 3].includes(p.version) : p.version === 1);
  assert.equal(
    (
      await rt.query(
        'SELECT id FROM config.accounting_policy_versions WHERE (tenant_id,company_id)=($1,$2)',
        pair,
      )
    ).rowCount,
    p.version,
  );
  const a = {};
  if (existing) {
    const matches = await rt.query(
      `SELECT id,code,name FROM accounting.accounts WHERE (tenant_id,company_id)=($1,$2) AND code=ANY($3::text[]) AND status='active' AND is_posting_account`,
      [t, c, accounts.map((x) => x[1])],
    );
    for (const [key, code, name] of accounts) {
      const row = matches.rows.find((x) => x.code === code);
      assert(row && row.name === 'Test · ' + name);
      a[key] = row.id;
    }
    const sources = Object.entries(p.payload.ticketDirectSaleV1.sources);
    assert.equal(sources.length, p.version - 1);
    const first = original?.id ?? sources[0][0];
    const linked = p.payload.ticketDirectSaleV1.sources[first];
    assert(linked && linked.reference === 'confirmed_ticket_digest_v1');
    if (original) assert.equal(linked.supplierId, original.supplier);
    const prepared = {
      id: policy.id,
      day: policy.start,
      source: first,
      supplier: linked.supplierId,
      a,
    };
    if (p.version === 3) {
      const [source, link] = sources.find(([key]) => key !== first);
      assert(
        link.reference === 'confirmed_ticket_digest_v1' && link.supplierId !== linked.supplierId,
      );
      return { ...prepared, extra: { source, supplier: link.supplierId } };
    }
    if (!secondSource) return prepared;
    assert(original && original.policy === policy.id && !original.second);
    const source = uuid(),
      supplier = uuid(),
      id = uuid();
    const payload = structuredClone(p.payload);
    payload.ticketDirectSaleV1.sources[source] = {
      supplierId: supplier,
      reference: 'confirmed_ticket_digest_v1',
    };
    await publishPolicy(rt, {
      t,
      c,
      actor,
      day,
      id,
      policy,
      p,
      payload,
      a,
      source,
      supplier,
      uuid,
    });
    return { ...prepared, id, day, extra: { source, supplier } };
  }
  assert.equal(policy.ref, 'BD-LOCAL-PAYROLL-TEST');
  assert.deepEqual(p.payload, {});
  assert(policy.start < day);
  const source = uuid(),
    supplier = uuid(),
    id = uuid();
  for (const [key, code, name, classification, group, balance, subtype] of accounts) {
    a[key] = uuid();
    await rt.query(
      `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,account_subtype,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,now())`,
      [
        a[key],
        t,
        c,
        code,
        'Test · ' + name,
        classification,
        group,
        balance,
        Object.hasOwn(purposes, key),
        subtype ?? null,
      ],
    );
  }
  for (const [key, purpose] of Object.entries(purposes)) {
    await rt.query(
      'INSERT INTO accounting.control_account_mappings(id,tenant_id,company_id,purpose,account_id,updated_at) VALUES($1,$2,$3,$4,$5,now())',
      [uuid(), t, c, purpose, a[key]],
    );
  }
  const payload = {
    ticketingV1: {
      recognition: 'principal_gross',
      taxTreatment: 'supplier_document_inclusive',
      revenueAccountId: a.revenue,
      costAccountId: a.cost,
    },
    ticketDirectSaleV1: {
      enabled: true,
      postCollection: true,
      branchIds: [branch],
      roleCodes: [role],
      sources: { [source]: { supplierId: supplier, reference: 'confirmed_ticket_digest_v1' } },
    },
  };
  // Preserve the prior fixture, close its date range and version the synthetic
  // settings. Both test identities are inherited from the installed fixture.
  await publishPolicy(rt, { t, c, actor, day, id, policy, p, payload, a, source, supplier, uuid });
  return { id, day, source, supplier, a };
}

async function publishPolicy(
  rt,
  { t, c, actor, day, id, policy, p, payload, a, source, supplier, uuid },
) {
  assert(policy.start < day);
  assert.equal(
    (
      await rt.query(
        "UPDATE config.accounting_policy_versions SET status='superseded',effective_to=$2::date-1,updated_at=now() WHERE id=$1 AND status='approved'",
        [policy.id, day],
      )
    ).rowCount,
    1,
  );
  await rt.query(
    `INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload)
 SELECT $1,tenant_id,company_id,profile_id,policy_version+1,'approved',$2,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,now(),$3,now(),$4
 FROM config.accounting_policy_versions WHERE id=$5 AND status='superseded'`,
    [id, day, marker, payload, policy.id],
  );
  await rt.query(
    'UPDATE config.company_financial_profiles SET policy_payload=$2,current_policy_version=$3,version=version+1,updated_at=now() WHERE id=$1',
    [p.id, payload, p.version + 1],
  );
  await rt.query(
    `INSERT INTO audit.financial_configuration_events(id,tenant_id,company_id,actor_user_id,actor_subject,entity_type,entity_id,action,policy_version,new_values,reason,correlation_id)
 VALUES($1,$2,$3,$4,'local:bd-fixture-installer','test_policy',$5,'demo.posting_configuration.prepared',$8,$6,'Owner requested local ticket supplier configuration. Synthetic fixture only. No professional sign-off or live approval.',$7)`,
    [uuid(), t, c, actor, id, { marker, source, supplier, accounts: a }, uuid(), p.version + 1],
  );
}

// Use separate role-specific transactions. The runtime can prepare only the
// chart and financial configuration. No source or rule can be used until the
// second transaction publishes all mappings. A rerun resumes by marker and IDs.
async function installPosting(db, rt, opts) {
  const { tenant: t, company: c, subject, uuid } = opts;
  assert.equal(c, '019b4a00-0faa-7000-8001-000000004868');
  assert.equal(t, '019b4a00-0faa-7000-8000-000000004868');
  assert.equal(db.host, '127.0.0.1');
  assert.equal(rt.host, db.host);
  assert.equal(rt.database, 'seri_bd_development');
  assert.equal(rt.user, 'erp_app_runtime');
  assert.equal(rt.port, 54886);
  assert.equal(db.port, 54886);
  const resolve = async () =>
    (await db.query("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [subject]))
      .rows[0].auth;
  const identity = await resolve();
  validateAdmin(identity, t, c, true);
  const actor = identity.user.id;
  try {
    await db.query('BEGIN');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0))", [
      c,
    ]);
    await db.query(
      "SELECT set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true),set_config('app.journal_gateway','on',true)",
      [t, c, actor],
    );
    await checkEmpty(db);
    const prior = await db.query(
      'SELECT * FROM config.voucher_posting_rules WHERE (tenant_id,company_id)=($1,$2) ORDER BY installed_at DESC,id DESC',
      [t, c],
    );
    let original;
    if (opts.secondSource) assert(prior.rowCount);
    if (prior.rowCount) {
      assert(prior.rowCount <= 2);
      const found = await db.query(
        `SELECT s.id,p.id AS supplier,
        EXISTS(SELECT FROM travel.ticket_parties WHERE code='BD-TEST-SUPPLIER-2') OR
        EXISTS(SELECT FROM travel.ticket_master_entries WHERE kind='source' AND code='BD-TEST-SOURCE-2') AS second
        FROM travel.ticket_master_entries s JOIN travel.ticket_parties p USING(tenant_id,company_id)
        WHERE s.tenant_id=$1 AND s.company_id=$2 AND s.kind='source' AND s.active AND s.code='BD-TEST-SOURCE'
          AND p.kind='supplier' AND p.active AND p.code='BD-TEST-SUPPLIER'`,
        [t, c],
      );
      assert.equal(found.rowCount, 1);
      original = { ...found.rows[0], policy: prior.rows[0].policy_version_id };
      assert.equal(prior.rows[0].authority_ref, 'owner-managed-v1:' + actor);
      assert.deepEqual(prior.rows[0].roles, [role]);
      assert.deepEqual(prior.rows[0].kinds, kinds);
    } else {
      for (const query of [
        'SELECT id FROM travel.ticket_parties',
        'SELECT id FROM travel.ticket_master_entries',
        'SELECT id FROM config.ticketing_cash_accounts',
      ]) {
        assert.equal(
          (await db.query(query)).rowCount,
          0,
          'Existing source or party setup requires review',
        );
      }
    }
    await rt.query('BEGIN');
    const { id, day, source, supplier, a, extra } = await prepare(rt, opts, actor, original);
    await rt.query('COMMIT');
    await scope(db, t, c, actor);
    await checkEmpty(db);
    validateAdmin(await resolve(), t, c, true);
    const mapped = Object.fromEntries(
      Object.entries(a).filter(([key]) => /^(hotel|incentive)/.test(key)),
    );
    const extend = extra && prior.rows[0]?.policy_version_id !== id;
    if (extend) {
      assert.equal(prior.rowCount, 1);
      assert.deepEqual(prior.rows[0].accounts, mapped);
      assert(!original.second);
      await db.query(
        "INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days) VALUES($1,$2,$3,'supplier','BD-TEST-SUPPLIER-2','Test · Dhaka ticket supplier 2',0)",
        [extra.supplier, t, c],
      );
      await db.query(
        `INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,created_by,correlation,operation_id,fingerprint,details)
          VALUES($1,$2,$3,'source','BD-TEST-SOURCE-2','Test · Dhaka ticket source 2',$4,$5,$6,$7,$8)`,
        [
          extra.source,
          t,
          c,
          actor,
          marker,
          uuid(),
          createHash('sha256')
            .update(JSON.stringify([marker, extra.source, extra.supplier]))
            .digest('hex'),
          { supplierId: extra.supplier },
        ],
      );
    }
    if (extra) {
      const checked = await db.query(
        `SELECT s.id FROM travel.ticket_master_entries s JOIN travel.ticket_parties p USING(tenant_id,company_id)
       WHERE s.tenant_id=$1 AND s.company_id=$2 AND s.kind='source' AND s.id=$3 AND s.active AND s.code='BD-TEST-SOURCE-2'
       AND s.details->>'supplierId'=p.id::text AND p.kind='supplier' AND p.id=$4 AND p.active AND p.code='BD-TEST-SUPPLIER-2'`,
        [t, c, extra.source, extra.supplier],
      );
      assert.equal(checked.rowCount, 1);
    }
    if (!prior.rowCount) {
      await db.query(
        "INSERT INTO travel.ticket_parties(id,tenant_id,company_id,kind,code,name,terms_days) VALUES($1,$2,$3,'supplier','BD-TEST-SUPPLIER','Test · Dhaka ticket supplier',0)",
        [supplier, t, c],
      );
      await db.query(
        `INSERT INTO travel.ticket_master_entries(id,tenant_id,company_id,kind,code,name,created_by,correlation,operation_id,fingerprint)
       VALUES($1,$2,$3,'source',$4,'Test · Dhaka ticket source',$5,$6,$7,$8)`,
        [
          source,
          t,
          c,
          sourceCode,
          actor,
          marker,
          uuid(),
          createHash('sha256')
            .update(JSON.stringify([marker, source, supplier]))
            .digest('hex'),
        ],
      );
      for (const method of ['cash', 'bank']) {
        await db.query(
          'INSERT INTO config.ticketing_cash_accounts(id,tenant_id,company_id,account_id,method,effective_from) VALUES($1,$2,$3,$4,$5,$6)',
          [uuid(), t, c, a[method], method, day],
        );
      }
    }
    if (!prior.rowCount || extend) {
      // Only the named local actor may initiate standalone customer receipts
      // and supplier payments. This is not the unreviewed HQ owner-policy mode.
      await db.query(
        `INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [uuid(), t, c, id, day, [role], kinds, mapped, 'owner-managed-v1:' + actor],
      );
      await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [t]);
      await db.query(
        `INSERT INTO audit.security_events(id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
       VALUES($1,$2,$3,'database:'||session_user,'test_policy',$4,'demo.posting_configuration.installed','success',$5,$6)`,
        [uuid(), t, c, id, uuid(), { marker, role, kinds, actor, extra }],
      );
      await db.query("SELECT set_config('app.internal_privileged_tenant_id','',true)");
    } else {
      assert.equal(prior.rows[0].policy_version_id, id);
      assert.deepEqual(prior.rows[0].accounts, mapped);
    }
    assert.equal(
      (
        await db.query(
          "SELECT id FROM travel.ticket_master_entries WHERE id=$1 AND kind='source' AND code=$2 AND active",
          [source, sourceCode],
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await db.query(
          "SELECT id FROM travel.ticket_parties WHERE id=$1 AND kind='supplier' AND code='BD-TEST-SUPPLIER' AND active",
          [supplier],
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await db.query(
          "SELECT id FROM config.ticketing_cash_accounts WHERE (method='cash' AND account_id=$1) OR (method='bank' AND account_id=$2)",
          [a.cash, a.bank],
        )
      ).rowCount,
      2,
    );
    const direct = (
      await db.query('SELECT accounting.direct_voucher_options($1) AS options', [subject])
    ).rows[0].options;
    assert.deepEqual(direct.accounts, mapped);
    assert.deepEqual(
      [...new Set([...direct.kinds, ...(direct.approvalKinds ?? [])])].sort(),
      [...kinds, 'receipt', 'supplier_payment'].sort(),
    );
    await checkEmpty(db);
    await db.query('COMMIT');
    process.stdout.write(
      'BD synthetic setup ' +
        (extend ? 'installed second source' : prior.rowCount ? 'verified unchanged' : 'installed') +
        '. Approved test scope and all eight voucher choices verified. No documents posted.\n',
    );
  } catch (error) {
    await rt.query('ROLLBACK');
    await db.query('ROLLBACK');
    throw error;
  }
}
module.exports = { installPosting };
