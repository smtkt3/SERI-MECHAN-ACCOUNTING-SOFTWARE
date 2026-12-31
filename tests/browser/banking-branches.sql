-- Run in banking-overview.mjs's rollback. Use active fixture branches only.
RESET ROLE;
SELECT set_config('qa.branch_a',min(id::text),true) AS unused,
       set_config('qa.branch_b',max(id::text),true) AS unused2
FROM platform.branches WHERE (tenant_id,company_id)=(:'t',:'c') AND status='active' \gset
SET LOCAL ROLE erp_app_runtime;
DO $test$
DECLARE
  t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id(); account uuid; original uuid; ccy text;
  branch_a text:=current_setting('qa.branch_a'); branch_b text:=current_setting('qa.branch_b');
BEGIN
  PERFORM pg_temp.must(platform.operating_branch() IS NULL AND length(branch_a)>0,'fixture branch selection');
  SELECT id INTO STRICT account FROM accounting.accounts WHERE (tenant_id,company_id,code)=(t,c,'1111');
  SELECT base_currency INTO STRICT ccy FROM platform.companies WHERE (tenant_id,id)=(t,c);
  PERFORM set_config('app.operating_branch',branch_a,true);
  INSERT INTO finance.bank_review_revisions
    (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
  VALUES (gen_random_uuid(),t,c,account,repeat('7',64),current_date,current_date,ccy,0,1,'[]',actor)
  RETURNING id INTO original;
  INSERT INTO finance.bank_review_controls VALUES(t,c,original,jsonb_build_object(
    'opening','0','closing','1','note','', 'rows',jsonb_build_array(jsonb_build_object(
      'rowHash',repeat('8',64),'date',current_date,'amount','1'))));
  PERFORM pg_temp.must(finance.bank_review_in_view(original),'origin branch');
  IF branch_a<>branch_b THEN
    PERFORM set_config('app.operating_branch',branch_b,true);
    PERFORM pg_temp.must(NOT finance.bank_review_in_view(original)
      AND NOT EXISTS (SELECT FROM finance.bank_review_revisions WHERE id=original)
      AND NOT EXISTS (SELECT FROM finance.bank_review_controls WHERE review_id=original),'other branch hidden');
  END IF;
  PERFORM set_config('app.operating_branch','',true);
  PERFORM pg_temp.must(NOT finance.bank_review_in_view(original)
    AND EXISTS (SELECT FROM finance.bank_review_controls WHERE review_id=original),'consolidated read only');
  BEGIN
    INSERT INTO finance.bank_review_revisions
      (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
    VALUES (gen_random_uuid(),t,c,account,repeat('7',64),current_date,current_date,ccy,0,2,'[]',actor);
    RAISE EXCEPTION 'branch changed on revision';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'BANK_REVIEW_BRANCH_MISMATCH' THEN RAISE; END IF;
  END;
  PERFORM set_config('app.operating_branch',branch_a,true);
  INSERT INTO finance.bank_review_revisions
    (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
  VALUES (gen_random_uuid(),t,c,account,repeat('7',64),current_date,current_date,ccy,0,2,'[]',actor);
  PERFORM set_config('app.operating_branch','',true);
END $test$;
