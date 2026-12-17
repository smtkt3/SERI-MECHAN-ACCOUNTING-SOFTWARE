const assert = require('node:assert/strict');

// Only reference accounts. Template selection and tax treatment remain explicit decisions.
async function configureVoucherAccounts(db, { tenant, company, uuid, preparer }) {
  const scope = [tenant, company];
  await db.query(
    "SELECT set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true)",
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
  const fixture = await db.query(
    `SELECT 1 FROM platform.companies c JOIN platform.company_editions e
       ON (e.tenant_id,e.company_id)=(c.tenant_id,c.id)
     JOIN config.company_financial_profiles p ON (p.tenant_id,p.company_id)=(c.tenant_id,c.id)
     WHERE (c.tenant_id,c.id)=($1,$2) AND c.registration_number='DEV-BD-4868'
       AND c.status='active' AND e.edition='BD' AND c.base_currency='BDT' AND c.timezone='Asia/Dhaka'
       AND p.professional_approval_ref='BD-LOCAL-PAYROLL-TEST'`,
    scope,
  );
  assert.equal(fixture.rowCount, 1);
  for (const account of [
    ['1121', 'Test service cash', 'asset', 'current_asset', 'debit', 'cash_in_hand'],
    ['1122', 'Test service bank', 'asset', 'current_asset', 'debit', 'bank_account'],
    ['1261', 'Test service receivables', 'asset', 'current_asset', 'debit', null],
    ['2261', 'Test service supplier payable', 'liability', 'current_liability', 'credit', null],
    ['2262', 'Test service tax payable', 'liability', 'current_liability', 'credit', null],
    ['4261', 'Test service income', 'income', 'operating_revenue', 'credit', null],
    ['5261', 'Test service cost', 'expense', 'direct_cost', 'debit', null],
  ]) {
    const existing = await db.query(
      `SELECT code,name,classification,reporting_subcategory,normal_balance,account_subtype,
              is_posting_account AND NOT is_control_account AND NOT is_contra AND status='active'
              AND (currency_code IS NULL OR currency_code='BDT') AS eligible
       FROM accounting.accounts WHERE (tenant_id,company_id,code)=($1,$2,$3)`,
      [...scope, account[0]],
    );
    if (existing.rowCount) {
      assert.deepEqual(Object.values(existing.rows[0]), [...account, true]);
      continue;
    }
    await db.query(
      `INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,account_subtype,is_posting_account,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,now())`,
      [uuid(), ...scope, ...account],
    );
  }
}
module.exports = { configureVoucherAccounts };
