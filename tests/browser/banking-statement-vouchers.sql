-- Run only from the guarded banking-overview.mjs --vouchers transaction.
RESET ROLE;
SELECT ext.subject AS demo_subject FROM platform.external_identities ext
 WHERE ext.user_id=:'actor' AND ext.status='active' LIMIT 1 \gset
SELECT set_config('qa.test_subject',:'demo_subject',true) AS unused \gset
SELECT set_config('TimeZone',CASE WHEN current_database()='seri_bd_development' THEN 'Asia/Dhaka' ELSE 'Asia/Kuala_Lumpur' END,true) AS unused \gset
SET LOCAL ROLE erp_app_runtime;
DO $test$
DECLARE
  t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id(); subject text:=current_setting('qa.test_subject');
  bank uuid; income uuid; expense uuid; ccy text; v bigint; review uuid;
  fee boolean; signed text; k text; cmd jsonb; result jsonb; replay jsonb; token text;
  journal uuid; wrong jsonb; description text;
  branch_a text:=nullif(current_setting('qa.branch_a',true),'');
BEGIN
  SELECT id INTO STRICT bank FROM accounting.accounts WHERE (tenant_id,company_id,code)=(t,c,'1111');
  SELECT id INTO STRICT income FROM accounting.accounts WHERE (tenant_id,company_id,code)=(t,c,'4111');
  SELECT id INTO STRICT expense FROM accounting.accounts WHERE (tenant_id,company_id,code)=(t,c,'5111');
  SELECT base_currency INTO STRICT ccy FROM platform.companies WHERE (tenant_id,id)=(t,c);
  FOREACH fee IN ARRAY ARRAY[true,false] LOOP
    IF fee AND branch_a IS NOT NULL THEN PERFORM set_config('app.operating_branch',branch_a,true); END IF;
    k:=repeat(CASE WHEN fee THEN 'd' ELSE 'e' END,64);
    signed:=CASE WHEN fee THEN '-3.5000' ELSE '3.5000' END;
    token:='[BANK:'||bank||':'||k||']';
    description:=CASE WHEN fee THEN 'Expense · Bank charge · ' ELSE 'Other income · Bank interest · ' END||token;
    SELECT version INTO STRICT v FROM accounting.company_ledger_versions WHERE (tenant_id,company_id)=(t,c);
    INSERT INTO finance.bank_review_revisions
      (id,tenant_id,company_id,account_id,statement_hash,start_date,end_date,currency,ledger_version,revision,matches,prepared_by)
    VALUES (gen_random_uuid(),t,c,bank,k,current_date,current_date,ccy,v,1,'[]',actor)
    RETURNING id INTO review;
    INSERT INTO finance.bank_review_controls VALUES (t,c,review,jsonb_build_object(
      'opening','0','closing',signed,'note','',
      'rows',jsonb_build_array(jsonb_build_object('rowHash',k,'date',current_date,'amount',signed))));
    cmd:=jsonb_build_object('operationId',gen_random_uuid(),'draft',jsonb_build_object(
      'accountingDate',current_date,'businessDate',current_date,'description',description,
      'voucherKind',CASE WHEN fee THEN 'payment' ELSE 'receive' END,
      'lines',jsonb_build_array(
        jsonb_build_object('accountId',bank,'currency',ccy,'classification','asset','amount','3.5000',
          'direction',CASE WHEN fee THEN 'credit' ELSE 'debit' END),
        jsonb_build_object('accountId',CASE WHEN fee THEN expense ELSE income END,'currency',ccy,
          'classification',CASE WHEN fee THEN 'expense' ELSE 'income' END,'amount','3.5000',
          'direction',CASE WHEN fee THEN 'debit' ELSE 'credit' END,
          CASE WHEN fee THEN 'payee' ELSE 'payer' END,'Demo bank'))));
    IF branch_a IS NOT NULL THEN
      PERFORM set_config('app.operating_branch',CASE WHEN fee THEN '' ELSE branch_a END,true);
      BEGIN
        PERFORM accounting.submit_confirmed_voucher(subject,'aal2','bank-branch',cmd);
        RAISE EXCEPTION 'cross-scope voucher accepted';
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM<>'BANK_VOUCHER_ROW_UNAVAILABLE' THEN RAISE; END IF;
      END;
      PERFORM set_config('app.operating_branch',CASE WHEN fee THEN branch_a ELSE '' END,true);
    END IF;
    FOREACH wrong IN ARRAY ARRAY[
      jsonb_set(jsonb_set(cmd,'{draft,lines,0,amount}','"4.0000"'),'{draft,lines,1,amount}','"4.0000"'),
      jsonb_set(cmd,'{draft,description}',to_jsonb(replace(description,k,repeat('f',64))))
    ] LOOP
      BEGIN
        PERFORM accounting.submit_confirmed_voucher(subject,'aal2','bank-invalid',wrong);
        RAISE EXCEPTION 'Changed statement voucher accepted';
      EXCEPTION WHEN check_violation THEN
        IF SQLERRM NOT IN ('BANK_VOUCHER_ROW_UNAVAILABLE','BANK_VOUCHER_DETAILS_MISMATCH') THEN RAISE; END IF;
      END;
    END LOOP;
    result:=accounting.submit_confirmed_voucher(subject,'aal2','bank-direct',cmd)->'result';
    replay:=accounting.submit_confirmed_voucher(subject,'aal2','bank-replay',cmd)->'result';
    journal:=(result->>'journalId')::uuid;
    PERFORM pg_temp.must(result=replay AND journal IS NOT NULL,'idempotent direct voucher');
    PERFORM pg_temp.must((SELECT count(*)=2 AND sum(base_debit)=3.5 AND sum(base_credit)=3.5
      AND sum(base_debit-base_credit) FILTER (WHERE account_id=bank)=signed::numeric
      FROM accounting.journal_lines WHERE (tenant_id,company_id,journal_id)=(t,c,journal)), 'balanced statement voucher');
    BEGIN
      PERFORM accounting.submit_confirmed_voucher(subject,'aal2','bank-duplicate',
        jsonb_set(cmd,'{operationId}',to_jsonb(gen_random_uuid())));
      RAISE EXCEPTION 'Duplicate statement voucher accepted';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'BANK_VOUCHER_ALREADY_POSTED' THEN RAISE; END IF;
    END;
    PERFORM set_config('app.operating_branch','',true);
  END LOOP;
END $test$;
