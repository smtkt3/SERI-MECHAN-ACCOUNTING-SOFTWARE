BEGIN;
SET LOCAL lock_timeout='6s';
SET LOCAL statement_timeout='90s';

-- Company-owned templates are independent of bills and never make calendar entries.
CREATE TABLE business.expense_presets(
 id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 rule jsonb NOT NULL, operation_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 archived_by uuid REFERENCES platform.users(id) ON DELETE RESTRICT, archived_at timestamptz, archive_operation uuid,
 UNIQUE(tenant_id,company_id,operation_id), UNIQUE(tenant_id,company_id,archive_operation),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX expense_preset_name ON business.expense_presets(tenant_id,company_id,lower(rule->>'name')) WHERE archived_at IS NULL;
CREATE TABLE business.expense_accruals(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, item_id uuid NOT NULL, workflow_id uuid PRIMARY KEY, account_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','posted','released','reversed')),
 FOREIGN KEY(tenant_id,company_id,item_id) REFERENCES business.expense_items(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,workflow_id) REFERENCES accounting.journal_workflows(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX one_expense_accrual ON business.expense_accruals(item_id) WHERE state IN ('pending','posted');
DO $guard$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['business.expense_presets','business.expense_accruals'] LOOP
 EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
 EXECUTE format('CREATE POLICY expenses_company ON %s TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))',rel);
 END LOOP;
END $guard$;

-- Protect incurred bills on edits, rescheduling and consolidation.
CREATE FUNCTION business.guard_incurred_expense() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS (SELECT FROM business.expense_accruals x WHERE x.item_id=OLD.id AND x.state IN ('pending','posted')) THEN
 RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_incurred_expense BEFORE UPDATE OF amount,state,due,rule,reference ON business.expense_items
FOR EACH ROW EXECUTE FUNCTION business.guard_incurred_expense();

-- A recognition journal and its subsequent payment are separate existing workflows.
CREATE FUNCTION business.track_expense_accrual() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE dr jsonb; cr jsonb; i business.expense_items; l business.expense_accruals; marker text;
BEGIN
 SELECT * INTO l FROM business.expense_accruals WHERE workflow_id=NEW.workflow_id;
 SELECT x INTO dr FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'description' LIKE 'ACCR/%' LIMIT 1;
 IF dr IS NULL AND l.workflow_id IS NULL THEN RETURN NEW; END IF;
 marker:=dr->>'description';
 IF dr IS NULL OR NEW.draft->>'voucherKind' IS NOT NULL OR jsonb_array_length(NEW.draft->'lines')<>2
 OR dr->>'direction' IS DISTINCT FROM 'debit' OR marker !~ '^ACCR/[a-f0-9-]{36}/[0-9]+$' THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 SELECT x INTO STRICT cr FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='credit';
 SELECT * INTO i FROM business.expense_items WHERE (tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,split_part(marker,'/',2)::uuid) FOR UPDATE;
 IF NOT FOUND OR i.state<>'open' OR NOT i.confirmed OR i.paid+i.reserved>0 OR i.amount IS DISTINCT FROM (dr->>'amount')::numeric
 OR i.amount IS DISTINCT FROM (cr->>'amount')::numeric OR i.rule->>'accountId' IS DISTINCT FROM dr->>'accountId'
 OR NOT EXISTS(SELECT FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(i.tenant_id,i.company_id,(cr->>'accountId')::uuid)
 AND a.classification='liability' AND NOT a.is_control_account AND a.is_posting_account AND a.status='active')
 OR NOT EXISTS(SELECT FROM accounting.accounts a WHERE a.id=(dr->>'accountId')::uuid AND a.classification='expense')
 OR (i.rule->>'evidence'='true' AND i.reference='' AND NOT EXISTS(SELECT FROM business.expense_files WHERE item_id=i.id))
 THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 IF l.workflow_id IS NULL THEN
 IF i.version<>split_part(marker,'/',3)::int THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 INSERT INTO business.expense_accruals VALUES(i.tenant_id,i.company_id,i.id,NEW.workflow_id,(cr->>'accountId')::uuid,'pending');
 ELSIF l.item_id<>i.id OR l.state NOT IN ('pending','released') THEN RAISE EXCEPTION 'EXPENSE_CHANGED';
 ELSE UPDATE business.expense_accruals SET state='pending',account_id=(cr->>'accountId')::uuid WHERE workflow_id=NEW.workflow_id;
 END IF;
 UPDATE business.expense_items SET version=version+1 WHERE id=i.id;
 RETURN NEW;
END $$;
CREATE TRIGGER expense_accrual_revision AFTER INSERT ON accounting.journal_workflow_revisions
FOR EACH ROW EXECUTE FUNCTION business.track_expense_accrual();

CREATE FUNCTION business.expense_accrual_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k uuid;
BEGIN
 IF NEW.kind='reverse' AND NEW.status='posted' THEN
 UPDATE business.expense_accruals a SET state='reversed' FROM accounting.journal_workflows w WHERE a.workflow_id=w.id AND w.posted_journal_id=NEW.original_journal_id AND a.state='posted' RETURNING a.item_id INTO k;
 IF k IS NOT NULL THEN
 PERFORM 1 FROM business.expense_items WHERE id=k AND paid+reserved=0 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 END IF;
 ELSIF NEW.status IN ('posted','cancelled','rejected') THEN
 UPDATE business.expense_accruals SET state=CASE WHEN NEW.status='posted' THEN 'posted' ELSE 'released' END WHERE workflow_id=NEW.id AND state='pending' RETURNING item_id INTO k;
 END IF;
 IF k IS NOT NULL THEN UPDATE business.expense_items SET version=version+1 WHERE id=k; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER expense_accrual_state AFTER UPDATE OF status ON accounting.journal_workflows
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION business.expense_accrual_state();
REVOKE ALL ON FUNCTION business.guard_incurred_expense(),business.track_expense_accrual(),business.expense_accrual_state() FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE FUNCTION business.expense_reserve() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE line jsonb; funding uuid; marker text; i business.expense_items; link business.expense_payments; v numeric; incurred business.expense_accruals;
BEGIN
 SELECT * INTO link FROM business.expense_payments WHERE workflow_id=NEW.workflow_id;
 SELECT x INTO line FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'description' LIKE 'EXP/%' LIMIT 1;
 IF line IS NULL AND link.workflow_id IS NULL THEN RETURN NEW; END IF;
 marker:=line->>'description';
 IF NEW.draft->>'voucherKind' IS DISTINCT FROM 'payment' OR jsonb_array_length(NEW.draft->'lines')<>2 OR
 line->>'direction' IS DISTINCT FROM 'debit' OR marker !~ '^EXP/[a-f0-9-]{36}/[0-9]+$' THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 SELECT * INTO i FROM business.expense_items WHERE (tenant_id,company_id,id)=(NEW.tenant_id,NEW.company_id,split_part(marker,'/',2)::uuid) FOR UPDATE;
 IF NOT FOUND OR i.state<>'open' OR NOT i.confirmed OR nullif(btrim(line->>'payee'),'') IS NULL
 OR (i.rule->>'vendor'<>'' AND i.rule->>'vendor' IS DISTINCT FROM line->>'payee')
 OR (i.rule->>'evidence'='true' AND i.reference='' AND NOT EXISTS(SELECT FROM business.expense_files WHERE item_id=i.id))
 THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
 SELECT * INTO incurred FROM business.expense_accruals WHERE item_id=i.id AND state IN ('posted','pending');
 IF incurred.state='pending' OR coalesce(incurred.account_id::text,i.rule->>'accountId') IS DISTINCT FROM line->>'accountId' THEN RAISE EXCEPTION 'INVALID_PAYMENT_VOUCHER'; END IF;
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
CREATE OR REPLACE FUNCTION business.expense_access(subject text,args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 act text:=args->>'action'; k uuid:=(args->>'id')::uuid; op uuid:=(args->>'operationId')::uuid;
 today date; cur text; r jsonb:=args->'rule'; p business.expense_plans; i business.expense_items;
 prior audit.expense_events; ans jsonb; cutoff date; v numeric; f uuid; notice uuid; saved business.expense_presets; part jsonb;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR a IS NULL OR platform.operating_branch() IS NOT NULL THEN RAISE EXCEPTION 'EXPENSE_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.ledger.read')
 OR NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.account.read')
 OR (act NOT IN ('list','download') AND NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.journal.create')) THEN RAISE EXCEPTION 'EXPENSE_DENIED'; END IF;
 SELECT (now() AT TIME ZONE timezone)::date,base_currency INTO STRICT today,cur FROM platform.companies WHERE tenant_id=t AND id=c AND status='active';
 IF act='list' THEN
 RETURN jsonb_build_object(
 'presets',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'rule',x.rule) ORDER BY x.rule->>'name') FROM business.expense_presets x WHERE x.tenant_id=t AND x.company_id=c AND x.archived_at IS NULL),'[]'),
 'plans',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'state',state,'rule',rule,'noticeId',notice_id) ORDER BY rule->>'name',id)
 FROM business.expense_plans WHERE tenant_id=t AND company_id=c),'[]'),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'planId',e.plan_id,'sequence',e.ordinal,'version',e.version,'due',e.due,'original',e.original,
 'status',e.state,'amount',e.amount::text,'confirmed',e.confirmed,'reference',e.reference,'rule',e.rule,'paid',e.paid::text,'reserved',e.reserved::text,
 'accrual',(SELECT jsonb_build_object('id',x.workflow_id,'accountId',x.account_id,'state',x.state,'number',j.journal_number)
 FROM business.expense_accruals x JOIN accounting.journal_workflows w ON w.id=x.workflow_id LEFT JOIN accounting.journal_entries j ON j.id=w.posted_journal_id
 WHERE x.item_id=e.id AND x.state IN ('pending','posted')),
 'payments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'status',CASE WHEN l.state='reversed' THEN l.state ELSE w.status END,
 'amount',l.amount::text,'number',j.journal_number,'date',rev.draft->>'accountingDate','fundingId',l.funding_id) ORDER BY w.id)
 FROM business.expense_payments l JOIN accounting.journal_workflows w ON w.id=l.workflow_id
 JOIN accounting.journal_workflow_revisions rev ON (rev.workflow_id,rev.revision)=(w.id,w.revision)
 LEFT JOIN accounting.journal_entries j ON j.id=w.posted_journal_id WHERE l.item_id=e.id),'[]')) ORDER BY e.due,e.id)
 FROM business.expense_items e WHERE e.tenant_id=t AND e.company_id=c AND (e.state<>'cancelled' OR EXISTS(SELECT FROM business.expense_payments l WHERE l.item_id=e.id))),'[]'),
 'staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'hasEmail',coalesce(s.email LIKE '%@%.%',false)) ORDER BY s.name)
 FROM business.calendar_staff(t,c,a) s),'[]'),
 'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'code',b.code,'name',b.name,'classification',b.classification,
 'subtype',b.account_subtype,'cash',coalesce(accounting.contra_account_eligible(b,cur),false)) ORDER BY b.code)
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
 IF act='batch' THEN
 IF jsonb_array_length(args->'rows') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 FOR part IN SELECT x FROM jsonb_array_elements(args->'rows') x ORDER BY x->>'id' LOOP
 PERFORM business.expense_access(subject,part||jsonb_build_object('action','bill'));
 END LOOP;
 RETURN jsonb_build_object('id',op);
 END IF;
 IF act='archive-preset' THEN
 UPDATE business.expense_presets SET archived_by=a,archive_operation=op,archived_at=clock_timestamp()
 WHERE tenant_id=t AND company_id=c AND id=k AND archived_at IS NULL;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM business.expense_presets WHERE tenant_id=t AND company_id=c AND id=k AND archived_by=a AND archive_operation=op)
 THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 RETURN jsonb_build_object('id',k);
 END IF;
 IF act='preset' THEN
 SELECT * INTO saved FROM business.expense_presets WHERE tenant_id=t AND company_id=c AND operation_id=op;
 IF FOUND THEN
 IF saved.rule<>r OR saved.actor_id<>a THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 RETURN jsonb_build_object('id',saved.id);
 END IF;
 END IF;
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
 IF act NOT IN ('create','preset') THEN
 SELECT * INTO p FROM business.expense_plans WHERE (tenant_id,company_id,id)=(t,c,k) FOR UPDATE;
 IF NOT FOUND OR (i.id IS NULL AND act<>'upload' AND p.version<>(args->>'version')::int) THEN RAISE EXCEPTION 'EXPENSE_CHANGED'; END IF;
 END IF;
 IF act IN ('create','replace','preset') THEN
 IF NOT EXISTS(SELECT FROM business.calendar_staff(t,c,a) s WHERE s.id=(r->>'assigneeId')::uuid AND (jsonb_array_length(r->'reminders')=0 OR s.email LIKE '%@%.%'))
 OR NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(r->>'accountId')::uuid)
 AND b.status='active' AND b.is_posting_account AND NOT b.is_control_account AND (b.currency_code IS NULL OR b.currency_code=cur)
 AND (b.classification='expense' OR (r->>'kind'='instalment' AND b.classification='liability')) AND NOT coalesce(b.account_subtype IN ('cash_in_hand','petty_cash','bank_account'),false))
 OR (r->>'fundingId' IS NOT NULL AND NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(r->>'fundingId')::uuid) AND accounting.contra_account_eligible(b,cur)
 AND (CASE WHEN r->>'method'='Cash' THEN b.account_subtype IN ('petty_cash','cash_in_hand') ELSE b.account_subtype='bank_account' END)))
 OR EXISTS(SELECT FROM jsonb_array_elements(r->'allocation') alloc WHERE NOT EXISTS(SELECT FROM platform.branches b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(alloc->>'branchId')::uuid) AND b.status='active'))
 OR coalesce((SELECT sum((alloc->>'percent')::numeric) FROM jsonb_array_elements(r->'allocation') alloc),100)<>100 THEN RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 IF nullif(trim(r->>'vendor'),'') IS NULL AND r->>'kind'<>'once' THEN RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 IF act='preset' THEN
 IF EXISTS(SELECT FROM business.expense_presets x WHERE x.tenant_id=t AND x.company_id=c AND x.archived_at IS NULL AND lower(x.rule->>'name')=lower(r->>'name')) THEN RAISE EXCEPTION 'EXPENSE_DUPLICATE'; END IF;
 INSERT INTO business.expense_presets(tenant_id,company_id,actor_id,rule,operation_id) VALUES(t,c,a,r,op) RETURNING id INTO k;
 RETURN jsonb_build_object('id',k);
 END IF;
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
 IF v>=100000000000000 THEN RAISE EXCEPTION 'EXPENSE_RANGE'; END IF;
 UPDATE business.expense_items SET amount=v,due=(args->>'due')::date,version=version+1 WHERE id=i.id;
 ELSIF act='upload' THEN
 INSERT INTO business.expense_files(tenant_id,company_id,plan_id,item_id,name) VALUES(t,c,k,(args->>'itemId')::uuid,args->>'name') RETURNING id INTO f;
 ELSE RAISE EXCEPTION 'EXPENSE_INVALID'; END IF;
 ans:=jsonb_build_object('id',coalesce(f,k));
 INSERT INTO audit.expense_events(tenant_id,company_id,plan_id,actor_id,operation_id,command,result) VALUES(t,c,k,a,op,args,ans);
 RETURN ans;
END $$;
COMMIT;
