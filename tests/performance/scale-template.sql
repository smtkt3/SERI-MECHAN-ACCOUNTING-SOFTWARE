-- Bootstraps a fully synthetic template on the network-isolated, brand-new test cluster.
-- No installation dumps, staff secrets, account history, or externally issued identities.
\set ON_ERROR_STOP on
SELECT current_setting('listen_addresses')='127.0.0.1' AND inet_server_addr() IS NULL
 AND current_database() IN ('erp_phase07_browser','seri_bd_development')
 AND EXISTS(SELECT FROM pg_roles WHERE rolname='sm_disposable_scale_marker')
 AND NOT EXISTS(SELECT FROM platform.tenants)
 AND NOT EXISTS(SELECT FROM accounting.journal_entries) AS empty_template \gset
\if :empty_template
BEGIN;
SET LOCAL TIME ZONE :'zone';
SELECT accounting.journal_uuid_v7() AS maker, accounting.journal_uuid_v7() AS reviewer,
 accounting.journal_uuid_v7() AS role_id,accounting.journal_uuid_v7() AS profile_id,
 accounting.journal_uuid_v7() AS version_id,accounting.journal_uuid_v7() AS fy,
 date_trunc('year',current_date)::date AS first_day,(date_trunc('year',current_date)+interval '1 year - 1 day')::date AS last_day \gset
INSERT INTO platform.tenants(id,code,name,status,default_timezone,updated_at)
 VALUES(:'tenant','synthetic-template','Demo template','active',:'zone',now());
INSERT INTO platform.companies(id,tenant_id,code,legal_name,base_currency,timezone,status,updated_at)
 VALUES(:'company',:'tenant','TEMPLATE','Template (Synthetic)',:'currency',:'zone','active',now());
INSERT INTO platform.company_editions VALUES(accounting.journal_uuid_v7(),:'tenant',:'company',:'edition',now());
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
 VALUES(:'role_id',:'tenant',:'role','Demo voucher staff','tenant',false,'active',now());
INSERT INTO platform.role_permissions(role_id,permission_id)
 SELECT :'role_id',id FROM platform.permissions WHERE is_implemented AND code IN
 ('platform.company.read','accounting.journal.create','accounting.journal.post','accounting.ledger.read','accounting.journal.read');
INSERT INTO platform.users(id,display_name,primary_email,status,locale,timezone,updated_at) VALUES
 (:'maker','Synthetic configurator','config@example.invalid','active','en',:'zone',now()),
 (:'reviewer','Synthetic reviewer','review@example.invalid','active','en',:'zone',now());
INSERT INTO config.company_financial_profiles(id,tenant_id,company_id,accounting_framework,reporting_currency_code,financial_year_end_month,financial_year_end_day,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,configuration_status,professional_approval_status,professional_approval_ref,effective_from,approved_by_user_id,approved_at,updated_at)
 VALUES(:'profile_id',:'tenant',:'company',:'framework',:'currency',12,31,'half_even','spot_daily','hybrid_by_product_line','approved','approved','Synthetic test fixture',:'first_day',:'reviewer',now(),now());
INSERT INTO config.accounting_policy_versions(id,tenant_id,company_id,profile_id,policy_version,status,effective_from,accounting_framework,base_currency_code,reporting_currency_code,monetary_rounding_mode,fx_rate_policy,principal_vs_agent_policy,created_by_user_id,approved_by_user_id,approved_at,professional_approval_ref,updated_at)
 VALUES(:'version_id',:'tenant',:'company',:'profile_id',1,'approved',:'first_day',:'framework',:'currency',:'currency','half_even','spot_daily','hybrid_by_product_line',:'maker',:'reviewer',now(),'Synthetic test fixture',now());
INSERT INTO config.company_currencies(id,tenant_id,company_id,currency_code,is_base_currency,updated_at)
 VALUES(accounting.journal_uuid_v7(),:'tenant',:'company',:'currency',true,now());
INSERT INTO config.document_numbering_policies(id,tenant_id,company_id,document_type,prefix,effective_from,updated_at)
 VALUES(accounting.journal_uuid_v7(),:'tenant',:'company','journal_entry','LOAD-J',:'first_day',now());
INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at)
 VALUES(:'fy',:'tenant',:'company','TEST','Synthetic year',:'first_day',:'last_day','open',now());
INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at)
 VALUES(accounting.journal_uuid_v7(),:'tenant',:'company',:'fy',1,'P01','Test period',:'first_day',:'last_day','open',now());
INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,is_control_account,account_subtype,updated_at) VALUES
 (accounting.journal_uuid_v7(),:'tenant',:'company','1011','Test cash','asset','current_asset','debit',true,false,'cash_in_hand',now()),
 (accounting.journal_uuid_v7(),:'tenant',:'company','1111','Test bank','asset','current_asset','debit',true,false,'bank_account',now()),
 (accounting.journal_uuid_v7(),:'tenant',:'company','4111','Test receipts','income','operating_revenue','credit',true,false,NULL,now()),
 (accounting.journal_uuid_v7(),:'tenant',:'company','5111','Test payments','expense','operating_expense','debit',true,false,NULL,now());
INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref)
 VALUES(accounting.journal_uuid_v7(),:'tenant',:'company',:'version_id',:'first_day',ARRAY[:'role'],ARRAY['payment','receive'],'{}','Isolated scale template');
COMMIT;
\else
 \quit 1
\endif
