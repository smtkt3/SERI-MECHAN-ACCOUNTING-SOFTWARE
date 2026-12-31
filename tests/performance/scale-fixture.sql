\set ON_ERROR_STOP on
SELECT current_setting('listen_addresses')='127.0.0.1' AND inet_server_addr() IS NULL
 AND current_database() IN ('erp_phase07_browser','seri_bd_development')
 AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sm_disposable_scale_marker')
 AND NOT EXISTS (SELECT FROM platform.users WHERE primary_email LIKE 'money-load-%@example.invalid') AS disposable \gset
\if :disposable
BEGIN;
SET LOCAL TIME ZONE :'zone';
CREATE TEMP TABLE firms AS
 SELECT i,accounting.journal_uuid_v7() t,accounting.journal_uuid_v7() c,
 accounting.journal_uuid_v7() r, accounting.journal_uuid_v7() profile,accounting.journal_uuid_v7() policy,
 accounting.journal_uuid_v7() fy
 FROM generate_series(0,249) i;
INSERT INTO platform.tenants(id,code,name,status,default_timezone,updated_at)
 SELECT t,'load-'||i,'Synthetic agency '||i,'active',:'zone',now() FROM firms;
INSERT INTO platform.companies(id,tenant_id,code,legal_name,base_currency,timezone,status,updated_at)
 SELECT c,t,'AG-'||i,'Load agency '||i||' (Synthetic)',base_currency,timezone,'active',now()
 FROM firms CROSS JOIN platform.companies WHERE id=:'company';
INSERT INTO platform.company_editions
 SELECT accounting.journal_uuid_v7(),t,c,edition,now() FROM firms CROSS JOIN platform.company_editions WHERE company_id=:'company';
INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
 SELECT r,t,code,name,scope_level,false,status,now() FROM firms CROSS JOIN platform.roles WHERE tenant_id=:'tenant' AND code=:'role';
INSERT INTO platform.role_permissions(role_id,permission_id)
 SELECT r,permission_id FROM firms CROSS JOIN platform.role_permissions WHERE role_id=(SELECT id FROM platform.roles WHERE tenant_id=:'tenant' AND code=:'role');
CREATE TEMP TABLE operators AS
 SELECT j,accounting.journal_uuid_v7() actor,accounting.journal_uuid_v7() membership,
 'money-load-'||j||'@example.invalid' email,
 ('019b4a00-1234-7000-a001-'||lpad(j::text,12,'0'))::uuid subject,t,c,r
 FROM generate_series(0,4999) j JOIN firms ON i=CASE WHEN j<12 THEN 0 ELSE j%250 END;
INSERT INTO platform.users(id,display_name,primary_email,status,locale,timezone,updated_at)
 SELECT actor,'Demo operator '||j,email,'active','en',:'zone',now() FROM operators;
INSERT INTO platform.external_identities(id,user_id,provider,subject,email_at_link,status,updated_at)
 SELECT accounting.journal_uuid_v7(),actor,'supabase',subject::text,email,'active',now() FROM operators;
INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at)
 SELECT membership,t,actor,'active',now() FROM operators;
INSERT INTO platform.company_memberships(id,tenant_id,company_id,tenant_membership_id,user_id,status,updated_at)
 SELECT accounting.journal_uuid_v7(),t,c,membership,actor,'active',now() FROM operators;
INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,status,assigned_by_user_id,updated_at)
 SELECT accounting.journal_uuid_v7(),t,actor,r,'tenant','active',actor,now() FROM operators WHERE j<500 OR j%250=0;

-- Copy only the effective synthetic configuration with fresh ownership keys.
INSERT INTO config.company_financial_profiles
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',profile,'tenant_id',t,'company_id',c,'first_posting_locked_at',null))).*
 FROM firms CROSS JOIN config.company_financial_profiles x WHERE x.company_id=:'company';
INSERT INTO config.accounting_policy_versions
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',policy,'tenant_id',t,'company_id',c,'profile_id',profile))).*
 FROM firms CROSS JOIN config.accounting_policy_versions x WHERE x.company_id=:'company'
 AND x.id=(SELECT policy_version_id FROM config.voucher_posting_rules WHERE company_id=:'company' AND effective_from<=current_date ORDER BY installed_at DESC,id DESC LIMIT 1);
INSERT INTO config.company_currencies
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',accounting.journal_uuid_v7(),'tenant_id',t,'company_id',c))).*
 FROM firms CROSS JOIN config.company_currencies x WHERE x.company_id=:'company' AND x.is_base_currency;
INSERT INTO config.document_numbering_policies
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',accounting.journal_uuid_v7(),'tenant_id',t,'company_id',c))).*
 FROM firms CROSS JOIN config.document_numbering_policies x WHERE x.company_id=:'company' AND branch_id IS NULL;
INSERT INTO accounting.financial_years
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',fy,'tenant_id',t,'company_id',c))).*
 FROM firms CROSS JOIN accounting.financial_years x WHERE x.company_id=:'company' AND current_date BETWEEN start_date AND end_date;
INSERT INTO accounting.accounting_periods
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',accounting.journal_uuid_v7(),'tenant_id',t,'company_id',c,'financial_year_id',fy))).*
 FROM firms CROSS JOIN accounting.accounting_periods x WHERE x.company_id=:'company' AND current_date BETWEEN start_date AND end_date AND status='open';
INSERT INTO accounting.accounts
 SELECT (jsonb_populate_record(x,jsonb_build_object('id',accounting.journal_uuid_v7(),'tenant_id',t,'company_id',c,'has_posted_activity',false))).*
 FROM firms CROSS JOIN accounting.accounts x WHERE x.company_id=:'company' AND code IN ('1011','1111','5111','4111');
INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref)
 SELECT accounting.journal_uuid_v7(),t,c,policy,current_date,ARRAY[:'role'],ARRAY['payment','receive'],'{}','Isolated scale fixture' FROM firms;
INSERT INTO config.split_receipt_companies(tenant_id,company_id,authority_ref) SELECT t,c,'Isolated scale fixture' FROM firms;
INSERT INTO config.split_payment_companies(tenant_id,company_id,authority_ref) SELECT t,c,'Isolated scale fixture' FROM firms;
COMMIT;
ANALYZE;
SELECT json_agg(row_to_json(a) order by a.i) FROM
 (SELECT i,t,c,timezone(:'zone',now())::date as day, (45.12+i)::numeric(20,4)::text as cash1, (295.12+i)::numeric(20,4)::text as cash2,
 ((CASE WHEN i%2=0 THEN 100.01 ELSE 110.01 END)+i)::numeric(20,4)::text as gross1,
 ((CASE WHEN i%2=0 THEN 350.01 ELSE 360.01 END)+i)::numeric(20,4)::text as gross2,json_object_agg(x.code,json_build_object('id',x.id,'classification',x.classification)) accounts
 FROM firms JOIN accounting.accounts x ON x.tenant_id=t AND x.company_id=c GROUP BY i,t,c) a;
\else
 \quit 1
\endif
