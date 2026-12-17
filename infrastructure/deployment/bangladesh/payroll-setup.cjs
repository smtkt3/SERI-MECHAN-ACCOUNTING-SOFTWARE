const assert = require('node:assert/strict');

// Only called inside the validated loopback installation transaction.
async function configurePayrollTestLedger(db, { tenant, company, uuid, preparer, reviewer }) {
  assert(preparer && reviewer && preparer !== reviewer);
  const scope = [tenant, company];
  await db.query(
    "SELECT set_config('app.current_scope_level','company',true), set_config('app.current_tenant_id',$1,true), set_config('app.current_company_id',$2,true), set_config('app.current_actor_id',$3,true)",
    [...scope, preparer],
  );
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('accounting_calendar:'||$1||':'||$2,0))",
    scope,
  );
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('accounting_coa:'||$1||':'||$2,0))",
    scope,
  );
  const {
    rows: [anchor],
  } = await db.query(
    `SELECT to_char(clock_timestamp() AT TIME ZONE c.timezone,'YYYY') AS year
     FROM platform.companies c JOIN platform.company_editions e
       ON (e.tenant_id,e.company_id)=(c.tenant_id,c.id)
     WHERE (c.tenant_id,c.id)=($1,$2) AND c.registration_number='DEV-BD-4868'
       AND c.status='active' AND e.edition='BD' AND c.base_currency='BDT' AND c.timezone='Asia/Dhaka'`,
    scope,
  );
  assert(anchor, 'Expected synthetic Dhaka company');
  const fixture = 'BD-LOCAL-PAYROLL-TEST';
  const current = await db.query(
    'SELECT professional_approval_ref FROM config.company_financial_profiles WHERE (tenant_id,company_id)=($1,$2)',
    scope,
  );
  if (current.rowCount) {
    assert.equal(current.rows[0].professional_approval_ref, fixture);
    return;
  }
  const exists = await db.query(
    `SELECT EXISTS(SELECT FROM accounting.journal_entries WHERE (tenant_id,company_id)=($1,$2))
         OR EXISTS(SELECT FROM accounting.financial_years WHERE (tenant_id,company_id)=($1,$2))
         OR EXISTS(SELECT FROM accounting.accounts WHERE (tenant_id,company_id)=($1,$2)) AS configured`,
    scope,
  );
  assert.equal(
    exists.rows[0].configured,
    false,
    'Existing books or configuration require manual review',
  );
  const start = anchor.year + '-01-01';
  const end = anchor.year + '-12-31';
  const profile = uuid();
  const year = uuid();
  // The shared engine currently requires a framework enum even for a fixture.
  // This technical test profile establishes no Bangladesh financial policy.
  await db.query(
    `INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,created_by_user_id,approved_by_user_id,approved_at,updated_at)
     VALUES($1,$2,$3,'mfrs','BDT',12,31,'half_even','spot_daily','hybrid_by_product_line','approved','approved',$4,$5,$6,$7,now(),now())`,
    [profile, ...scope, fixture, start, preparer, reviewer],
  );
  await db.query(
    `INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload)
     VALUES($1,$2,$3,$4,1,'approved',$5,'mfrs','BDT','BDT','half_even','spot_daily','hybrid_by_product_line',$6,$7,now(),$8,now(),'{}')`,
    [uuid(), ...scope, profile, start, preparer, reviewer, fixture],
  );
  await db.query(
    "INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES($1,$2,$3,'BDT',true,now()) ON CONFLICT DO NOTHING",
    [uuid(), ...scope],
  );
  await db.query(
    "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,'Local payroll test year',$5,$6,'open',now())",
    [year, ...scope, 'TEST-' + anchor.year, start, end],
  );
  for (let month = 1; month <= 12; month += 1) {
    const date = anchor.year + '-' + String(month).padStart(2, '0') + '-01';
    await db.query(
      `INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,'Local payroll test month',$7::date,($7::date+interval '1 month' - interval '1 day')::date,'open',now())`,
      [uuid(), ...scope, year, month, date.slice(0, 7), date],
    );
  }
  await db.query(
    "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES($1,$2,$3,'journal_entry','BD-TEST',$4,now())",
    [uuid(), ...scope, start],
  );
  for (const account of [
    ['1110', 'Test payroll bank', 'asset', 'current_asset', 'debit', 'bank_account'],
    ['1190', 'Test staff advances', 'asset', 'current_asset', 'debit', null],
    ['2198', 'Test salaries payable', 'liability', 'current_liability', 'credit', null],
    ['2199', 'Test statutory payable', 'liability', 'current_liability', 'credit', null],
    ['7101', 'Test salary expense', 'expense', 'operating_expense', 'debit', null],
    ['7102', 'Test commission expense', 'expense', 'operating_expense', 'debit', null],
    ['7103', 'Test employer contribution expense', 'expense', 'operating_expense', 'debit', null],
  ]) {
    await db.query(
      `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,account_subtype,is_posting_account,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,now())`,
      [uuid(), ...scope, ...account],
    );
  }
}

module.exports = { configurePayrollTestLedger };
