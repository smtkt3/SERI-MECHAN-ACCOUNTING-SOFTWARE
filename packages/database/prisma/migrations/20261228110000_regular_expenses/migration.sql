BEGIN;
SET LOCAL lock_timeout='6s';
SET LOCAL statement_timeout='90s';

CREATE TABLE business.expense_plans(
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 tenant_id uuid NOT NULL, company_id uuid NOT NULL,
 creator_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 rule jsonb NOT NULL, version int NOT NULL DEFAULT 1,
 state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','cancelled')),
 next_index int NOT NULL DEFAULT 0, notice_id uuid,
 UNIQUE(tenant_id,company_id,id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,notice_id) REFERENCES business.calendar_entries(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE TABLE business.expense_items(
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, plan_id uuid NOT NULL,
 ordinal int NOT NULL, original date NOT NULL, due date NOT NULL,
 rule jsonb NOT NULL, amount numeric(20,4) NOT NULL CHECK(amount>0),
 confirmed boolean NOT NULL, reference text NOT NULL DEFAULT '',
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','skipped','paused','cancelled','settled')),
 version int NOT NULL DEFAULT 1, paid numeric(20,4) NOT NULL DEFAULT 0 CHECK(paid BETWEEN 0 AND amount),
 reserved numeric(20,4) NOT NULL DEFAULT 0 CHECK(reserved BETWEEN 0 AND amount-paid),
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,plan_id,id),
 FOREIGN KEY(tenant_id,company_id,plan_id) REFERENCES business.expense_plans(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,id) REFERENCES business.calendar_entries(tenant_id,company_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX expense_cycle ON business.expense_items(tenant_id,company_id,plan_id,original) WHERE state<>'cancelled';
CREATE INDEX expense_dates ON business.expense_items(tenant_id,company_id,due);
CREATE TABLE business.expense_payments(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,item_id uuid NOT NULL,workflow_id uuid PRIMARY KEY,
 amount numeric(20,4) NOT NULL CHECK(amount>0),funding_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('reserved','paid','released','reversed')),
 FOREIGN KEY(tenant_id,company_id,workflow_id) REFERENCES accounting.journal_workflows(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,item_id) REFERENCES business.expense_items(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,funding_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE INDEX expense_payment_item ON business.expense_payments(tenant_id,company_id,item_id);
CREATE TABLE business.expense_files(
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(), tenant_id uuid NOT NULL,company_id uuid NOT NULL,
 plan_id uuid NOT NULL,item_id uuid,name text NOT NULL,
 FOREIGN KEY(tenant_id,company_id,plan_id) REFERENCES business.expense_plans(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,plan_id,item_id) REFERENCES business.expense_items(tenant_id,company_id,plan_id,id) ON DELETE RESTRICT
);
CREATE TABLE audit.expense_events(
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(), tenant_id uuid NOT NULL,company_id uuid NOT NULL,
 plan_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, command jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 result jsonb NOT NULL, UNIQUE(tenant_id,company_id,operation_id),
 FOREIGN KEY(tenant_id,company_id,plan_id) REFERENCES business.expense_plans(tenant_id,company_id,id) ON DELETE RESTRICT
);
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['business.expense_plans','business.expense_items','business.expense_payments','business.expense_files','audit.expense_events'] LOOP
 EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
 EXECUTE format('CREATE POLICY expenses_company ON %s TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))',rel);
 END LOOP;
END $$;

-- Calendar rows carry only a generic label. Names and amounts come through the
-- authorised expense read, never the general staff calendar feed.
CREATE FUNCTION business.expense_calendar(t uuid,c uuid,k uuid,actor uuid,r jsonb,d date,s text,label text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE offsets jsonb; stamp timestamptz:=clock_timestamp();
BEGIN
 IF s='open' THEN
 SELECT jsonb_object_agg(day,stamp) INTO offsets FROM jsonb_array_elements_text(r->'reminders') day;
 END IF;
 INSERT INTO business.calendar_entries AS e(id,tenant_id,company_id,kind,title,due_date,assignee_id,creator_id,
 state,remind,last_operation_id,last_fingerprint,reminder_enabled_at,reminder_offsets)
 VALUES(k,t,c,'task',label,d,(r->>'assigneeId')::uuid,actor,s,offsets IS NOT NULL,
 accounting.journal_uuid_v7(),repeat('0',64),CASE WHEN offsets IS NOT NULL THEN stamp END,offsets)
 ON CONFLICT(id) DO UPDATE SET due_date=d,assignee_id=excluded.assignee_id,state=s,remind=excluded.remind,
 version=e.version+1,updated_at=stamp,reminder_enabled_at=excluded.reminder_enabled_at,reminder_offsets=offsets
 WHERE (e.tenant_id,e.company_id)=(t,c) AND
 (e.due_date,e.assignee_id,e.state,e.remind) IS DISTINCT FROM (d,excluded.assignee_id,s,excluded.remind);
END $$;
CREATE FUNCTION business.expense_sync() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM business.expense_calendar(NEW.tenant_id,NEW.company_id,NEW.id,platform.current_actor_id(),NEW.rule,NEW.due,
 CASE WHEN NEW.state<>'open' THEN 'cancelled' WHEN NEW.paid=NEW.amount THEN 'done' ELSE 'open' END,'Regular expense');
 RETURN NEW;
END $$;
CREATE TRIGGER sync_expense AFTER INSERT OR UPDATE ON business.expense_items FOR EACH ROW EXECUTE FUNCTION business.expense_sync();

-- Always calculate from the anchor, so 31 January -> 28 February -> 31 March.
CREATE FUNCTION business.expand_expense(k uuid,today date) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE p business.expense_plans; r jsonb; n int; anchor date; d date; step interval; last_index int;
BEGIN
 SELECT * INTO STRICT p FROM business.expense_plans WHERE id=k FOR UPDATE;
 IF p.state<>'active' OR p.next_index<0 THEN RETURN; END IF;
 r:=p.rule; anchor:=(r->>'start')::date; n:=p.next_index;
 last_index:=CASE WHEN r->>'kind'='once' THEN 1 ELSE (r->>'count')::int END;
 step:=make_interval(days=>CASE r->>'frequency' WHEN 'day' THEN 1 WHEN 'week' THEN 7 ELSE 0 END,
 months=>CASE r->>'frequency' WHEN 'month' THEN 1 WHEN 'year' THEN 12 ELSE 0 END)*(r->>'interval')::int;
 IF step<=interval '0' OR anchor<today-3660 AND n=0 THEN RAISE EXCEPTION 'EXPENSE_RANGE'; END IF;
 LOOP
 IF n>=last_index THEN n:=-1; EXIT; END IF;
 d:=(anchor+n*step)::date;
 IF d>(r->>'end')::date OR d>='9800-01-01' THEN n:=-1; EXIT; END IF;
 EXIT WHEN d>today+400 AND n>0 AND r->>'kind'<>'instalment';
 INSERT INTO business.expense_items(tenant_id,company_id,plan_id,ordinal,original,due,rule,amount,confirmed)
 VALUES(p.tenant_id,p.company_id,k,n+1,d,d,r,(r->>'amount')::numeric,r->>'kind'<>'variable');
 n:=n+1;
 END LOOP;
 UPDATE business.expense_plans SET next_index=n WHERE id=k AND next_index<>n;
END $$;

-- Keep existing Calendar behaviour and worker leases. Roll the schedule forward
-- before reminder collection, even if no staff member has opened the register.
ALTER FUNCTION business.calendar_access(text,text,jsonb) RENAME TO calendar_before_expenses;
REVOKE ALL ON FUNCTION business.calendar_before_expenses(text,text,jsonb) FROM PUBLIC,erp_app_runtime;
CREATE FUNCTION business.calendar_access(subject text,action text,args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); k uuid; today date;
BEGIN
 IF accounting.journal_company_scope(t,c) AND platform.current_actor_id() IS NOT NULL THEN
 PERFORM set_config('app.journal_gateway','on',true);
 IF action='save' AND (EXISTS(SELECT FROM business.expense_items WHERE id=(args->>'id')::uuid)
 OR EXISTS(SELECT FROM business.expense_plans WHERE notice_id=(args->>'id')::uuid)) THEN
 RETURN jsonb_build_object('error','CALENDAR_CHANGED');
 END IF;
 IF action='claim' AND accounting.workflow_actor_has(t,c,platform.current_actor_id(),subject,'platform.company.read') THEN
 SELECT (now() AT TIME ZONE timezone)::date INTO STRICT today FROM platform.companies WHERE tenant_id=t AND id=c;
 FOR k IN SELECT id FROM business.expense_plans p WHERE tenant_id=t AND company_id=c AND state='active' AND next_index>=0
 AND NOT EXISTS(SELECT FROM business.expense_items i WHERE i.plan_id=p.id AND i.state<>'cancelled' AND i.original>=today+365)
 ORDER BY id FOR UPDATE SKIP LOCKED LOOP
 PERFORM business.expand_expense(k,today);
 END LOOP;
 END IF;
 END IF;
 RETURN business.calendar_before_expenses(subject,action,args);
END $$;
REVOKE ALL ON FUNCTION business.calendar_access(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.calendar_access(text,text,jsonb) TO erp_app_runtime;

-- The existing cash voucher contract accepts line descriptions. Reserve the
-- tagged debit when its immutable revision is inserted in the same transaction.
CREATE FUNCTION business.expense_reserve() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE line jsonb; funding uuid; marker text; i business.expense_items; link business.expense_payments; v numeric;
BEGIN
 SELECT * INTO link FROM business.expense_payments WHERE workflow_id=NEW.workflow_id;
 SELECT x INTO line FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'description' LIKE 'EXP/%' LIMIT 1;
 IF line IS NULL AND link.workflow_id IS NULL THEN RETURN NEW; END IF;
 marker:=line->>'description';
 IF NEW.draft->>'voucherKind' IS DISTINCT FROM 'payment' OR jsonb_array_length(NEW.draft->'lines')<>2 OR
 line->>'direction' IS DISTINCT FROM 'debit' OR marker !~ '^EXP/[a-f0-9-]{36}/[0-9]+$' THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 SELECT * INTO i FROM business.expense_items WHERE (tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,split_part(marker,'/',2)::uuid) FOR UPDATE;
 IF NOT FOUND OR i.state<>'open' OR NOT i.confirmed OR i.rule->>'accountId' IS DISTINCT FROM line->>'accountId'
 OR i.rule->>'vendor' IS DISTINCT FROM line->>'payee' THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 SELECT (x->>'accountId')::uuid INTO STRICT funding FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='credit';
 v:=(line->>'amount')::numeric;
 IF link.workflow_id IS NOT NULL THEN
 IF link.state='released' AND link.item_id=i.id AND link.amount=v AND v<=i.amount-i.paid-i.reserved THEN
 UPDATE business.expense_items SET reserved=reserved+v,version=version+1 WHERE id=i.id;
 UPDATE business.expense_payments SET state='reserved' WHERE workflow_id=NEW.workflow_id;
 ELSIF link.item_id<>i.id OR link.amount<>v OR link.state<>'reserved' THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 UPDATE business.expense_payments SET funding_id=funding WHERE workflow_id=NEW.workflow_id;
 ELSE
 IF i.version<>split_part(marker,'/',3)::int OR v<=0 OR v>i.amount-i.paid-i.reserved THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 INSERT INTO business.expense_payments VALUES(i.tenant_id,i.company_id,i.id,NEW.workflow_id,v,funding,'reserved');
 UPDATE business.expense_items SET reserved=reserved+v,version=version+1 WHERE id=i.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_expense AFTER INSERT ON accounting.journal_workflow_revisions FOR EACH ROW EXECUTE FUNCTION business.expense_reserve();

CREATE FUNCTION business.expense_payment_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE l business.expense_payments;
BEGIN
 IF NEW.kind='reverse' AND NEW.status='posted' THEN
 UPDATE business.expense_payments p SET state='reversed' FROM accounting.journal_workflows w
 WHERE p.workflow_id=w.id AND w.posted_journal_id=NEW.original_journal_id AND p.state='paid' RETURNING p.* INTO l;
 IF FOUND THEN UPDATE business.expense_items SET paid=paid-l.amount,version=version+1 WHERE id=l.item_id; END IF;
 ELSIF NEW.status IN ('posted','cancelled','rejected') THEN
 UPDATE business.expense_payments SET state=CASE WHEN NEW.status='posted' THEN 'paid' ELSE 'released' END
 WHERE workflow_id=NEW.id AND state='reserved' RETURNING * INTO l;
 IF FOUND THEN UPDATE business.expense_items SET reserved=reserved-l.amount,
 paid=paid+CASE WHEN NEW.status='posted' THEN l.amount ELSE 0 END,version=version+1 WHERE id=l.item_id; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER expense_payment_state AFTER UPDATE OF status ON accounting.journal_workflows
FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION business.expense_payment_state();

CREATE FUNCTION business.expense_access(subject text,args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 act text:=args->>'action'; k uuid:=(args->>'id')::uuid; op uuid:=(args->>'operationId')::uuid;
 today date; cur text; r jsonb:=args->'rule'; p business.expense_plans; i business.expense_items;
 prior audit.expense_events; ans jsonb; cutoff date; v numeric; f uuid; notice uuid;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR a IS NULL OR platform.operating_branch() IS NOT NULL THEN RAISE EXCEPTION 'EXPENSE_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.ledger.read')
 OR NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.account.read')
 OR (act NOT IN ('list','download') AND NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.journal.create')) THEN RAISE EXCEPTION 'EXPENSE_DENIED'; END IF;
 SELECT (now() AT TIME ZONE timezone)::date,base_currency INTO STRICT today,cur FROM platform.companies WHERE tenant_id=t AND id=c AND status='active';
 IF act='list' THEN
 RETURN jsonb_build_object(
 'plans',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'state',state,'rule',rule,'noticeId',notice_id) ORDER BY rule->>'name',id)
 FROM business.expense_plans WHERE tenant_id=t AND company_id=c),'[]'),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'planId',e.plan_id,'sequence',e.ordinal,'version',e.version,'due',e.due,'original',e.original,
 'status',e.state,'amount',e.amount::text,'confirmed',e.confirmed,'reference',e.reference,'rule',e.rule,'paid',e.paid::text,'reserved',e.reserved::text,
 'payments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'status',CASE WHEN l.state='reversed' THEN l.state ELSE w.status END,
 'amount',l.amount::text,'number',j.journal_number,'date',rev.draft->>'accountingDate','fundingId',l.funding_id) ORDER BY w.id)
 FROM business.expense_payments l JOIN accounting.journal_workflows w ON w.id=l.workflow_id
 JOIN accounting.journal_workflow_revisions rev ON (rev.workflow_id,rev.revision)=(w.id,w.revision)
 LEFT JOIN accounting.journal_entries j ON j.id=w.posted_journal_id WHERE l.item_id=e.id),'[]')) ORDER BY e.due,e.id)
 FROM business.expense_items e WHERE e.tenant_id=t AND e.company_id=c AND (e.state<>'cancelled' OR EXISTS(SELECT FROM business.expense_payments l WHERE l.item_id=e.id))),'[]'),
 'staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'hasEmail',coalesce(s.email LIKE '%@%.%',false)) ORDER BY s.name)
 FROM business.calendar_staff(t,c,a) s),'[]'),
 'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'code',b.code,'name',b.name,'classification',b.classification,
 'cash',coalesce(accounting.contra_account_eligible(b,cur),false)) ORDER BY b.code)
 FROM accounting.accounts b WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active' AND b.is_posting_account AND NOT b.is_control_account
 AND b.classification IN ('expense','liability','asset') AND (b.currency_code IS NULL OR b.currency_code=cur)),'[]'),
 'branches',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name) FROM platform.branches b WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active'),'[]'),
 'files',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'planId',plan_id,'itemId',item_id,'name',name)) FROM business.expense_files WHERE tenant_id=t AND company_id=c),'[]'),
 'history',coalesce((SELECT jsonb_agg(jsonb_build_object('at',h.recorded_at,'planId',h.plan_id,'action',h.command->>'action','actor',u.display_name) ORDER BY h.recorded_at DESC)
 FROM (SELECT * FROM audit.expense_events WHERE tenant_id=t AND company_id=c ORDER BY recorded_at DESC LIMIT 200) h JOIN platform.users u ON u.id=h.actor_id),'[]'));
 END IF;
 IF act='download' THEN
 IF NOT EXISTS(SELECT FROM business.expense_files WHERE (tenant_id,company_id,id)=(t,c,k)) THEN RAISE EXCEPTION 'EXPENSE_DENIED'; END IF;
 RETURN (SELECT jsonb_build_object('key',operation_id::text||'-'||(command->>'digest')) FROM audit.expense_events
 WHERE tenant_id=t AND company_id=c AND result->>'id'=k::text AND command->>'action'='upload');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('expense/'||t||'/'||c,0));
 SELECT * INTO prior FROM audit.expense_events WHERE (tenant_id,company_id,operation_id)=(t,c,op);
 IF FOUND THEN
 IF prior.command<>args OR prior.actor_id<>a THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 RETURN prior.result;
 END IF;
 IF act IN ('bill','skip','restore','settle') THEN
 SELECT * INTO i FROM business.expense_items WHERE (tenant_id,company_id,id)=(t,c,k) FOR UPDATE;
 IF NOT FOUND OR i.version<>(args->>'version')::int OR i.paid+i.reserved>0 OR i.state<>(CASE WHEN act='restore' THEN 'skipped' ELSE 'open' END) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 k:=i.plan_id;
 END IF;
 IF act='upload' THEN k:=(args->>'planId')::uuid; END IF;
 IF act<>'create' THEN
 SELECT * INTO p FROM business.expense_plans WHERE (tenant_id,company_id,id)=(t,c,k) FOR UPDATE;
 IF NOT FOUND OR (i.id IS NULL AND act<>'upload' AND p.version<>(args->>'version')::int) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 END IF;
 IF act IN ('create','replace') THEN
 IF NOT EXISTS(SELECT FROM business.calendar_staff(t,c,a) s WHERE s.id=(r->>'assigneeId')::uuid AND (jsonb_array_length(r->'reminders')=0 OR s.email LIKE '%@%.%'))
 OR NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(r->>'accountId')::uuid)
 AND b.status='active' AND b.is_posting_account AND NOT b.is_control_account AND (b.currency_code IS NULL OR b.currency_code=cur)
 AND b.classification IN ('expense','asset','liability') AND NOT coalesce(b.account_subtype IN ('cash_in_hand','petty_cash','bank_account'),false))
 OR (r->>'fundingId' IS NOT NULL AND NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(r->>'fundingId')::uuid) AND accounting.contra_account_eligible(b,cur)))
 OR EXISTS(SELECT FROM jsonb_array_elements(r->'allocation') alloc WHERE NOT EXISTS(SELECT FROM platform.branches b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(alloc->>'branchId')::uuid) AND b.status='active'))
 OR coalesce((SELECT sum((alloc->>'percent')::numeric) FROM jsonb_array_elements(r->'allocation') alloc),100)<>100 THEN RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 IF act='create' THEN
 IF EXISTS(SELECT FROM business.expense_plans x WHERE x.tenant_id=t AND x.company_id=c AND x.state<>'cancelled' AND lower(x.rule->>'name')=lower(r->>'name')
 AND lower(x.rule->>'vendor')=lower(r->>'vendor') AND x.rule->>'start'=r->>'start' AND x.rule->'allocation'=r->'allocation') THEN RAISE EXCEPTION 'EXPENSE_DUPLICATE'; END IF;
 INSERT INTO business.expense_plans(tenant_id,company_id,rule,creator_id,next_index) VALUES(t,c,r,a,(r->>'paidBefore')::int) RETURNING id INTO k;
 ELSE
 cutoff:=(args->>'effective')::date;
 IF cutoff<today OR (r->>'start')::date<cutoff OR p.state<>'active' OR EXISTS(SELECT FROM business.expense_items e WHERE e.plan_id=k AND e.original>=cutoff AND (e.paid+e.reserved>0 OR e.reference<>'' OR e.confirmed AND e.rule->>'kind'='variable')) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 UPDATE business.expense_items SET state='cancelled',version=version+1 WHERE plan_id=k AND original>=cutoff AND state<>'cancelled';
 UPDATE business.expense_plans SET version=version+1,rule=r,next_index=(r->>'paidBefore')::int WHERE id=k;
 END IF;
 PERFORM business.expand_expense(k,today);
 IF p.notice_id IS NOT NULL THEN UPDATE business.calendar_entries SET state='cancelled',remind=false,reminder_offsets=NULL,reminder_enabled_at=NULL WHERE id=p.notice_id; END IF;
 IF r->>'expiry' IS NOT NULL THEN
 notice:=accounting.journal_uuid_v7();
 PERFORM business.expense_calendar(t,c,notice,a,r,(r->>'expiry')::date-(r->>'noticeDays')::int,'open','Expense contract review');
 END IF;
 UPDATE business.expense_plans SET notice_id=notice WHERE id=k;

 ELSIF act IN ('pause','cancel','resume') THEN
 IF p.state='cancelled' OR (act='resume')<>(p.state='paused') AND act<>'cancel' THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 UPDATE business.expense_plans SET state=CASE act WHEN 'pause' THEN 'paused' WHEN 'cancel' THEN 'cancelled' ELSE 'active' END,version=version+1 WHERE id=k;
 UPDATE business.expense_items SET state=CASE WHEN act='pause' THEN 'paused' WHEN act='cancel' THEN 'cancelled'
 WHEN due<today THEN 'skipped' ELSE 'open' END,version=version+1
 WHERE plan_id=k AND paid+reserved=0 AND ((act<>'resume' AND state='open' AND due>=today AND reference='' AND NOT(confirmed AND rule->>'kind'='variable')) OR (state='paused' AND act<>'pause'));
 IF act='resume' THEN PERFORM business.expand_expense(k,today); END IF;
 IF p.notice_id IS NOT NULL THEN PERFORM business.expense_calendar(t,c,p.notice_id,a,p.rule,(p.rule->>'expiry')::date-(p.rule->>'noticeDays')::int,
 CASE WHEN act='resume' THEN 'open' ELSE 'cancelled' END,'Expense contract review'); END IF;
 ELSIF act='bill' THEN
 IF nullif(args->>'reference','') IS NOT NULL AND EXISTS(SELECT FROM business.expense_items x WHERE x.tenant_id=t AND x.company_id=c AND x.id<>i.id
 AND lower(x.rule->>'vendor')=lower(i.rule->>'vendor') AND lower(x.reference)=lower(args->>'reference') AND x.state<>'cancelled') THEN RAISE EXCEPTION 'EXPENSE_DUPLICATE'; END IF;
 UPDATE business.expense_items SET amount=coalesce((args->>'amount')::numeric,amount),confirmed=confirmed OR args->>'amount' IS NOT NULL,
 due=(args->>'due')::date,reference=args->>'reference',version=version+1 WHERE id=i.id;
 ELSIF act IN ('skip','restore') THEN
 IF p.state<>'active' THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 UPDATE business.expense_items SET state=CASE WHEN act='skip' THEN 'skipped' ELSE 'open' END,version=version+1 WHERE id=i.id;
 ELSIF act='settle' THEN
 IF p.state<>'active' OR i.rule->>'kind'<>'instalment' THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 PERFORM 1 FROM business.expense_items WHERE plan_id=k AND original>=i.original ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT FROM business.expense_items WHERE plan_id=k AND state='open' AND original>=i.original AND reserved>0) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 SELECT sum(amount-paid) INTO v FROM business.expense_items WHERE plan_id=k AND original>=i.original AND state='open';
 UPDATE business.expense_items SET state='settled',version=version+1 WHERE plan_id=k AND original>i.original AND state='open' AND paid=0;
 IF EXISTS(SELECT FROM business.expense_items WHERE plan_id=k AND original>i.original AND state='open' AND paid<amount) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 UPDATE business.expense_items SET amount=v,due=(args->>'due')::date,version=version+1 WHERE id=i.id;
 ELSIF act='upload' THEN
 INSERT INTO business.expense_files(tenant_id,company_id,plan_id,item_id,name) VALUES(t,c,k,(args->>'itemId')::uuid,args->>'name') RETURNING id INTO f;
 ELSE RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 ans:=jsonb_build_object('id',coalesce(f,k));
 INSERT INTO audit.expense_events(tenant_id,company_id,plan_id,actor_id,operation_id,command,result) VALUES(t,c,k,a,op,args,ans);
 RETURN ans;
END $$;
REVOKE ALL ON FUNCTION business.expense_calendar(uuid,uuid,uuid,uuid,jsonb,date,text,text),business.expense_sync(),
 business.expand_expense(uuid,date),business.expense_reserve(),business.expense_payment_state(),business.expense_access(text,jsonb) FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION business.expense_access(text,jsonb) TO erp_app_runtime;
COMMIT;
