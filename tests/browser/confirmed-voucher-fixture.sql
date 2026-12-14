-- Deliberately separate from migrations. Only for the owned synthetic local installation.
DO $fixture$
DECLARE
  c uuid:='01937000-0000-7000-8001-000000000001';
  t uuid; version_row config.accounting_policy_versions%ROWTYPE;
  mapping jsonb:='{}'; item record; aid uuid;
BEGIN
  IF current_database()<>'erp_phase07_browser' OR NOT EXISTS(
    SELECT 1 FROM platform.companies WHERE id=c AND code='ALPHA-MY-HQ' AND legal_name LIKE '%(Synthetic)'
  ) THEN RAISE EXCEPTION 'Expected the synthetic Alpha fixture'; END IF;
  SELECT tenant_id INTO STRICT t FROM platform.companies WHERE id=c;
  PERFORM set_config('app.current_tenant_id',t::text,true);
  PERFORM set_config('app.current_company_id',c::text,true);
  PERFORM set_config('app.current_scope_level','company',true);
  PERFORM set_config('app.journal_gateway','on',true);
  PERFORM accounting.lock_journal_company(t,c,true);
  SELECT * INTO STRICT version_row FROM config.accounting_policy_versions
    WHERE (tenant_id,company_id)=(t,c) AND status='approved' AND approved_by_user_id<>created_by_user_id
      AND effective_from<=(now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
      AND coalesce(effective_to,'infinity'::date)>=(now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  IF EXISTS (SELECT 1 FROM config.voucher_posting_rules WHERE (tenant_id,company_id)=(t,c)) THEN
    RAISE EXCEPTION 'A voucher policy already exists. Refusing to overwrite it.';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('hotelReceivable','1261','Hotel invoices receivable','asset','current_asset','debit'),
    ('hotelIncome','4261','Hotel sales','income','operating_revenue','credit'),
    ('hotelCost','5261','Hotel booking cost','expense','direct_cost','debit'),
    ('hotelPayable','2261','Hotel invoices payable','liability','current_liability','credit'),
    ('incentiveReceivable','1262','Incentive invoices receivable','asset','current_asset','debit'),
    ('incentiveIncome','4262','Incentive income','income','operating_revenue','credit'),
    ('incentiveTax','2262','Incentive invoice tax payable','liability','current_liability','credit')
  ) mappings(role_key,account_code,label,class,category,side) LOOP
    aid:=accounting.journal_uuid_v7();
    INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
      VALUES(aid,t,c,item.account_code,item.label,item.class::accounting.account_classification,
        item.category::accounting.account_reporting_subcategory,item.side::accounting.normal_balance_direction,true,now());
    mapping:=mapping||jsonb_build_object(item.role_key,aid);
  END LOOP;
  INSERT INTO config.voucher_posting_rules(id,tenant_id,company_id,policy_version_id,effective_from,roles,kinds,accounts,authority_ref)
    VALUES(accounting.journal_uuid_v7(),t,c,version_row.id,version_row.effective_from,
      ARRAY['senior_accountant','workspace_demo_administrator'],
      ARRAY['contra','payment','receive','journal','hotel','incentive'],mapping,'ADR-035 local synthetic fixture');
END $fixture$;
