import { randomUUID } from 'node:crypto';
import { configureTicketingFixture } from './ticketing-fixture.mjs';

export async function configureCapacityCompany(admin, tenant, company, year, preparer, checker) {
  const from = year + '-01-01',
    to = year + '-12-31',
    fy = randomUUID(),
    profile = randomUUID();
  const payload = await configureTicketingFixture(admin, tenant, company.id, from);
  const currency = company.baseCurrency;
  await admin.query(
    "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'CAPACITY','Second company specimen',$4,$5,'open',now())",
    [fy, tenant, company.id, from, to],
  );
  await admin.query(
    "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,1,'CAPACITY','Second company specimen',$5,$6,'open',now())",
    [randomUUID(), tenant, company.id, fy, from, to],
  );
  await admin.query(
    "INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at) VALUES ($1,$2,$3,'mpers',$4,12,31,'half_even','spot_daily','hybrid_by_product_line','approved','approved','DISPOSABLE-CAPACITY-FIXTURE',$5,$6,now(),now())",
    [profile, tenant, company.id, currency, from, checker.id],
  );
  await admin.query(
    "INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at,policy_payload) VALUES ($1,$2,$3,$4,1,'approved',$5,'mpers',$6,$6,'half_even','spot_daily','hybrid_by_product_line',$7,$8,now(),'DISPOSABLE-CAPACITY-FIXTURE',now(),$9)",
    [randomUUID(), tenant, company.id, profile, from, currency, preparer.id, checker.id, payload],
  );
  await admin.query(
    'INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at) VALUES ($1,$2,$3,$4,true,now())',
    [randomUUID(), tenant, company.id, currency],
  );
  await admin.query(
    "INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at) VALUES ($1,$2,$3,'journal_entry','SG-J',$4,now())",
    [randomUUID(), tenant, company.id, from],
  );
}
