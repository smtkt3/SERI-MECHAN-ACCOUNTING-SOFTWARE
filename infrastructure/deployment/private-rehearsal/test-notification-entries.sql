DO $grant$
DECLARE m record; r uuid;
BEGIN
 IF current_database()<>'mail_qa' THEN RAISE EXCEPTION 'Disposable fixture only'; END IF;
 FOR m IN SELECT * FROM platform.company_memberships LOOP
  r:=gen_random_uuid();
  INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,status,updated_at)
  VALUES(r,m.tenant_id,'subscriber_operations','Fixture operations','company',false,'active',now());
  INSERT INTO platform.role_permissions(role_id,permission_id)
    SELECT r,id FROM platform.permissions WHERE code IN ('travel.ticketing.draft','travel.ticketing.cost','accounting.ledger.read');
  INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
   VALUES(gen_random_uuid(),m.tenant_id,m.user_id,r,'company',m.company_id,'active',now());
 END LOOP;
END $grant$;
DO $examples$
DECLARE m record; a uuid; day date; kind text; result jsonb;
BEGIN
 IF current_database()<>'mail_qa' THEN RAISE EXCEPTION 'Wrong fixture'; END IF;
 FOR m IN SELECT cm.*,x.subject,c.timezone FROM platform.company_memberships cm
  JOIN platform.external_identities x ON x.user_id=cm.user_id JOIN platform.companies c ON c.id=cm.company_id LOOP
   day:=(now() AT TIME ZONE m.timezone)::date;
   PERFORM set_config('app.current_tenant_id',m.tenant_id::text,true),set_config('app.current_company_id',m.company_id::text,true),
     set_config('app.current_actor_id',m.user_id::text,true),set_config('app.current_scope_level','company',true);
   SELECT id INTO a FROM accounting.accounts WHERE company_id=m.company_id AND code='MAIL-CHECK';
   IF a IS NULL THEN
    a:=gen_random_uuid();
    INSERT INTO accounting.accounts(id,tenant_id,company_id,code,name,classification,reporting_subcategory,normal_balance,is_posting_account,updated_at)
     VALUES(a,m.tenant_id,m.company_id,'MAIL-CHECK','Test account','liability','current_liability','credit',true,now());
   END IF;
   FOREACH kind IN ARRAY ARRAY['task','payable'] LOOP
    result:=business.calendar_access(m.subject,'save',jsonb_build_object('kind',kind,'title','Not for external delivery','notes','fixture',
     'operationId',gen_random_uuid(),'dueDate',day+1,'assigneeId',m.user_id,'state','open','remind',true,'reminderDays',jsonb_build_array(1),
     'accountId',CASE WHEN kind='payable' THEN a END));
    IF NOT result?'id' THEN RAISE EXCEPTION 'Calendar setup failed %',result; END IF;
   END LOOP;
 END LOOP;
END $examples$;
