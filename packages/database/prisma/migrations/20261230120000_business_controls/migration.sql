-- Daily cash, collections, fixed assets and receipt margin evidence. No ledger writes.
CREATE TABLE audit.control_events(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, id uuid PRIMARY KEY DEFAULT accounting.journal_uuid_v7(),
 area text NOT NULL CHECK(area IN ('daily-cash','collections','fixed-assets','profit-leakage')),
 source uuid NOT NULL, key_day date NOT NULL, version int NOT NULL CHECK(version>0),
 actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT, op uuid NOT NULL,
 command jsonb NOT NULL, snapshot jsonb NOT NULL, task uuid, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,company_id,area,source,key_day,version), UNIQUE(tenant_id,company_id,actor,op)
);
CREATE INDEX control_history ON audit.control_events(tenant_id,company_id,area,recorded_at DESC);
CREATE INDEX control_calendar ON audit.control_events(task) WHERE task IS NOT NULL;
CREATE TABLE assets.register_journals(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,asset_id uuid NOT NULL,workflow_id uuid PRIMARY KEY,
 kind text NOT NULL CHECK(kind IN ('purchase','depreciate','dispose')),day date NOT NULL,
 amount numeric(20,4) NOT NULL CHECK(amount>0),reserve_id uuid,
 state text NOT NULL CHECK(state IN ('pending','posted','released','reversed')),
 FOREIGN KEY(tenant_id,company_id,workflow_id) REFERENCES accounting.journal_workflows(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,reserve_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX active_asset_event ON assets.register_journals(tenant_id,company_id,asset_id,kind,
 (CASE WHEN kind='depreciate' THEN date_trunc('month',day::timestamp) END)) NULLS NOT DISTINCT WHERE state IN ('pending','posted');
CREATE TABLE finance.receipt_margin_links(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,sale uuid NOT NULL,event uuid PRIMARY KEY REFERENCES audit.control_events(id) ON DELETE RESTRICT,
 line_id uuid NOT NULL REFERENCES accounting.journal_lines(id) ON DELETE RESTRICT,removed uuid REFERENCES audit.control_events(id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX one_margin_link ON finance.receipt_margin_links(line_id) WHERE removed IS NULL;
DO $guard$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['audit.control_events','assets.register_journals','finance.receipt_margin_links'] LOOP
 EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
 EXECUTE format('CREATE POLICY control_company ON %s TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id)) WITH CHECK (accounting.journal_company_scope(tenant_id,company_id))',rel);
 END LOOP;
END $guard$;

CREATE FUNCTION business.cash_position(t uuid,c uuid,k uuid,d date)
RETURNS TABLE(opening numeric,received numeric,paid numeric,expected numeric,stamp text)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(sum(l.base_debit-l.base_credit) FILTER(WHERE j.accounting_date<d),0),
 coalesce(sum(l.base_debit) FILTER(WHERE j.accounting_date=d),0),coalesce(sum(l.base_credit) FILTER(WHERE j.accounting_date=d),0),
 coalesce(sum(l.base_debit-l.base_credit),0),md5(concat(count(*),'/',sum(l.base_debit),'/',sum(l.base_credit),'/',max(j.posted_at)))
 FROM accounting.journal_lines l JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,l.journal_id)
 WHERE (l.tenant_id,l.company_id,l.account_id)=(t,c,k) AND j.accounting_date<=d;
$$;

CREATE FUNCTION business.control_receivables(t uuid,c uuid,subject text,d date)
RETURNS TABLE(id uuid,document uuid,party uuid,reference text,name text,due date,balance numeric,credit numeric,exposure numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT b.id,b.document_id,b.party_id,x.document_number::text,p.name::text,coalesce(b.due_date,b.accounting_date),b.remaining,p.credit_limit,sum(b.remaining) OVER(PARTITION BY b.party_id)
 FROM travel.ticket_open_balances(t,c,d) b JOIN travel.ticket_documents x ON (x.tenant_id,x.company_id,x.id)=(t,c,b.document_id)
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,b.party_id)
 WHERE b.kind='receivable' AND b.remaining>0 AND x.status='posted' AND travel.ticket_visible(x,subject);
$$;

-- A workflow reserves an asset movement. Only a posted workflow affects carrying value.
CREATE FUNCTION assets.reserve_register_journal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=NEW.tenant_id; c uuid:=NEW.company_id; ref text; k uuid; op text; asset assets.asset_register_revisions;
 prior assets.register_journals; d date; used numeric; last_day date; reserve uuid; v numeric; dr jsonb; cr jsonb; ln jsonb; proceeds numeric; difference numeric;
BEGIN
 SELECT * INTO prior FROM assets.register_journals WHERE workflow_id=NEW.workflow_id;
 SELECT x->>'description' INTO ref FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'description' LIKE 'FA/%' LIMIT 1;
 IF ref IS NULL AND prior.workflow_id IS NULL THEN RETURN NEW; END IF;
 IF ref IS NULL OR ref !~ '^FA/[a-f0-9-]{36}/[0-9]+/(purchase|depreciate|dispose)$' OR NEW.draft->>'voucherKind' IS NOT NULL
 OR (SELECT count(*) FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'description' LIKE 'FA/%')<>1 THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 k:=split_part(ref,'/',2)::uuid; op:=split_part(ref,'/',4); d:=(NEW.draft->>'accountingDate')::date;
 PERFORM pg_advisory_xact_lock(hashtextextended(k::text,91));
 SELECT * INTO asset FROM assets.asset_register_revisions WHERE (tenant_id,company_id,asset_id)=(t,c,k) ORDER BY version DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR asset.version<>split_part(ref,'/',3)::int OR asset.status<>'draft' OR d<asset.purchase_date OR platform.operating_branch() IS NOT NULL
 OR EXISTS(SELECT FROM assets.register_journals j WHERE (j.tenant_id,j.company_id,j.asset_id)=(t,c,k) AND j.workflow_id<>NEW.workflow_id
 AND (j.state='pending' OR (j.state='posted' AND (j.kind='dispose' OR op='purchase'))))
 OR (prior.workflow_id IS NOT NULL AND (prior.asset_id<>k OR prior.kind<>op OR prior.state NOT IN ('pending','released'))) THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 SELECT coalesce(sum(amount) FILTER(WHERE kind='depreciate'),0),max(day),max(reserve_id::text)::uuid INTO used,last_day,reserve
 FROM assets.register_journals WHERE (tenant_id,company_id,asset_id)=(t,c,k) AND state='posted';
 IF op<>'purchase' AND (last_day IS NULL OR last_day>d) THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 FOR ln IN SELECT * FROM jsonb_array_elements(NEW.draft->'lines') LOOP
 IF ln->>'currency' IS DISTINCT FROM asset.currency OR (ln->>'amount')::numeric<=0 OR ln->>'description' LIKE 'ACCR/%' THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF ln->>'direction'='debit' AND ln->>'accountId' IS DISTINCT FROM reserve::text THEN dr:=ln; END IF;
 IF ln->>'direction'='credit' THEN cr:=ln; END IF;
 END LOOP;
 v:=(cr->>'amount')::numeric;
 IF op='purchase' THEN
 IF jsonb_array_length(NEW.draft->'lines')<>2 OR v IS DISTINCT FROM asset.cost OR dr->>'accountId' IS DISTINCT FROM asset.debit_account_id::text
 OR dr->>'classification' IS DISTINCT FROM 'asset' OR cr->>'accountId' IS DISTINCT FROM asset.credit_account_id::text THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 ELSIF op='depreciate' THEN
 IF jsonb_array_length(NEW.draft->'lines')<>2 OR dr->>'classification' IS DISTINCT FROM 'expense' OR cr->>'classification' IS DISTINCT FROM 'asset'
 OR (reserve IS NOT NULL AND reserve::text<>cr->>'accountId') OR v>asset.cost-used OR v<=0
 OR NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,(cr->>'accountId')::uuid)
 AND b.id<>asset.debit_account_id AND b.account_subtype IS NULL AND b.classification='asset') THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 reserve:=(cr->>'accountId')::uuid;
 ELSE
 -- Separate proceeds, accumulated depreciation and the realized gain or loss.
 SELECT (x->>'amount')::numeric INTO v FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='credit' AND x->>'accountId'=asset.debit_account_id::text;
 IF v IS DISTINCT FROM asset.cost OR (used>0 AND NOT EXISTS(SELECT FROM jsonb_array_elements(NEW.draft->'lines') x WHERE x->>'direction'='debit' AND x->>'accountId'=reserve::text AND (x->>'amount')::numeric=used)) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 SELECT coalesce(sum((x->>'amount')::numeric),0) INTO proceeds FROM jsonb_array_elements(NEW.draft->'lines') x
 JOIN accounting.accounts b ON (b.tenant_id,b.company_id,b.id)=(t,c,(x->>'accountId')::uuid)
 WHERE x->>'direction'='debit' AND b.id<>asset.debit_account_id AND accounting.contra_account_eligible(b,asset.currency);
 difference:=asset.cost-used-proceeds;
 IF jsonb_array_length(NEW.draft->'lines')<>1+(used>0)::int+(proceeds>0)::int+(difference<>0)::int
 OR (difference<>0 AND NOT EXISTS(SELECT FROM jsonb_array_elements(NEW.draft->'lines') x
 WHERE x->>'classification'=CASE WHEN difference>0 THEN 'expense' ELSE 'income' END AND x->>'direction'=CASE WHEN difference>0 THEN 'debit' ELSE 'credit' END AND (x->>'amount')::numeric=abs(difference)))
 THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 END IF;
 INSERT INTO assets.register_journals VALUES(t,c,k,NEW.workflow_id,op,d,v,reserve,'pending')
 ON CONFLICT(workflow_id) DO UPDATE SET day=d,amount=v,reserve_id=reserve,state='pending';
 RETURN NEW;
END $$;
CREATE TRIGGER asset_workflow_revision AFTER INSERT ON accounting.journal_workflow_revisions FOR EACH ROW EXECUTE FUNCTION assets.reserve_register_journal();

CREATE FUNCTION assets.register_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE m assets.register_journals; task_id uuid;
BEGIN
 IF NEW.status NOT IN ('cancelled','rejected','posted') THEN RETURN NEW; END IF;
 IF NEW.kind='reverse' AND NEW.status='posted' THEN
 SELECT r.* INTO m FROM assets.register_journals r JOIN accounting.journal_workflows w ON w.id=r.workflow_id WHERE w.posted_journal_id=NEW.original_journal_id AND r.state='posted' FOR UPDATE OF r;
 IF NOT FOUND THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(m.asset_id::text,91));
 IF EXISTS(SELECT FROM assets.register_journals j WHERE j.asset_id=m.asset_id AND j.company_id=m.company_id AND j.workflow_id<>m.workflow_id AND
 (j.state='pending' OR (j.state='posted' AND (m.kind='purchase' OR (m.kind='depreciate' AND (j.day>m.day OR j.kind='dispose')))))) THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 UPDATE assets.register_journals SET state='reversed' WHERE workflow_id=m.workflow_id RETURNING * INTO m;
 ELSE
 UPDATE assets.register_journals SET state=CASE WHEN NEW.status='posted' THEN 'posted' ELSE 'released' END WHERE workflow_id=NEW.id AND state='pending' RETURNING * INTO m;
 END IF;
 IF m.kind='dispose' AND m.state IN ('posted','reversed') THEN
 SELECT task INTO task_id FROM audit.control_events WHERE area='fixed-assets' AND source=m.asset_id AND company_id=m.company_id ORDER BY version DESC LIMIT 1;
 UPDATE business.calendar_entries SET state=CASE WHEN m.state='posted' THEN 'cancelled' ELSE 'open' END,version=version+1,updated_at=now() WHERE id=task_id AND company_id=m.company_id AND state IN ('open','cancelled');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER asset_workflow_state AFTER UPDATE OF status ON accounting.journal_workflows FOR EACH ROW EXECUTE FUNCTION assets.register_state();

CREATE FUNCTION assets.protect_register() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.asset_id::text,91));
 IF EXISTS(SELECT FROM assets.register_journals WHERE (tenant_id,company_id,asset_id)=(NEW.tenant_id,NEW.company_id,NEW.asset_id) AND state IN ('pending','posted'))
 THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_posted_asset BEFORE INSERT ON assets.asset_register_revisions FOR EACH ROW EXECUTE FUNCTION assets.protect_register();

CREATE FUNCTION business.control_access(subject text,section text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();
 act text:=args->>'action';k uuid:=(args->>'source')::uuid;op uuid:=(args->>'operationId')::uuid;staff_id uuid:=(args->>'staff')::uuid;
 today date; d date; cur text; results jsonb; people jsonb; history jsonb; accounts jsonb; old audit.control_events; replay audit.control_events;
 eid uuid:=accounting.journal_uuid_v7(); next_day date:=(args->>'due')::date; task_id uuid; snap jsonb:='{}'; pos record; v numeric; line_id_found uuid; label text;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR a IS NULL OR platform.operating_branch() IS NOT NULL OR section IS NULL OR section NOT IN ('daily-cash','collections','fixed-assets','profit-leakage') THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.ledger.read') OR NOT accounting.workflow_actor_has(t,c,a,subject,'accounting.account.read')
 OR (section IN ('collections','profit-leakage') AND (NOT accounting.workflow_actor_has(t,c,a,subject,'travel.reporting.read') OR NOT accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.read')))
 OR (section='profit-leakage' AND NOT accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.cost'))
 OR (act<>'list' AND NOT accounting.workflow_actor_has(t,c,a,subject,CASE WHEN act IN ('approve','return') THEN 'accounting.journal.approve' ELSE 'accounting.journal.create' END)) THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 SELECT (now() AT TIME ZONE timezone)::date,base_currency INTO STRICT today,cur FROM platform.companies WHERE tenant_id=t AND id=c AND status='active';
 d:=CASE WHEN section='daily-cash' THEN coalesce((args->>'day')::date,(args->>'asOf')::date,today) ELSE '-infinity'::date END;
 IF d>today THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF act='list' THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) ORDER BY s.name),'[]') INTO people FROM business.calendar_staff(t,c,a) s;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'source',e.source,'actor',coalesce(p->>'name','Former staff'),'action',e.command->>'action',
 'at',e.recorded_at,'note',coalesce(e.command->>'note',''),'detail',concat_ws(' · ',e.command->>'day',e.command->>'counted',e.command->>'due',e.command->>'promise',e.command->>'journal',e.command->>'kind',u->>'name')) ORDER BY e.recorded_at DESC),'[]')
 INTO history FROM (SELECT * FROM audit.control_events h WHERE (h.tenant_id,h.company_id,h.area)=(t,c,section)
 AND (section NOT IN ('collections','profit-leakage') OR EXISTS(SELECT FROM travel.ticket_documents x WHERE (x.tenant_id,x.company_id,x.id)=(t,c,(h.snapshot->>'document')::uuid) AND travel.ticket_visible(x,subject)))
 ORDER BY h.recorded_at DESC LIMIT 250) e LEFT JOIN jsonb_array_elements(people) p ON p->>'id'=e.actor::text LEFT JOIN jsonb_array_elements(people) u ON u->>'id'=e.command->>'staff';
 IF section='daily-cash' THEN
 SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',concat(b.code,' · ',b.name),'version',coalesce(h.version,0),'staff',h.snapshot->>'staff','note',coalesce(h.command->>'note',''),
 'day',d,'opening',x.opening::text,'received',x.received::text,'paid',x.paid::text,'expected',x.expected::text,'stamp',x.stamp,'maker',h.snapshot->>'maker',
 'counted',h.snapshot->>'counted','variance',((h.snapshot->>'counted')::numeric-x.expected)::text,'state',CASE WHEN h.id IS NULL THEN 'Open' WHEN h.snapshot->>'stamp'<>x.stamp THEN 'Changed'
 WHEN h.command->>'action'='approve' THEN 'Approved' WHEN h.command->>'action'='return' THEN 'Returned' ELSE 'In review' END) ORDER BY b.code)
 INTO results FROM accounting.accounts b CROSS JOIN LATERAL business.cash_position(t,c,b.id,d) x
 LEFT JOIN LATERAL (SELECT * FROM audit.control_events WHERE (tenant_id,company_id,area,source,key_day)=(t,c,section,b.id,d) ORDER BY version DESC LIMIT 1) h ON true
 WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active' AND b.is_posting_account AND b.account_subtype::text IN ('cash_in_hand','petty_cash') AND coalesce(b.currency_code,cur)=cur;
 ELSIF section='collections' THEN
 SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'document',b.document,'party',b.party,'reference',b.reference,'balance',b.balance::text,'limit',b.credit::text,'exposure',b.exposure::text,
 'due',b.due,'days',greatest(today-b.due,0),'version',coalesce(h.version,0),'note',coalesce(h.command->>'note',''),'staff',h.command->>'staff','next',h.command->>'due','task',h.task,
 'promise',h.command->>'promise','state',CASE WHEN h.command->>'escalate'='true' THEN 'Escalated'
 WHEN (h.command->>'due')::date<today AND h.command->>'promise' IS NOT NULL AND (h.command->>'balance')::numeric-b.balance<(h.command->>'promise')::numeric THEN 'Broken promise'
 WHEN (h.command->>'due')::date<today THEN 'Follow up' WHEN b.credit IS NOT NULL AND b.exposure>b.credit THEN 'Over limit' WHEN b.due<today THEN 'Overdue' ELSE 'Current' END) ORDER BY b.due,b.name)
 INTO results FROM business.control_receivables(t,c,subject,today) b LEFT JOIN LATERAL (SELECT * FROM audit.control_events WHERE (tenant_id,company_id,area,source)=(t,c,section,b.id) ORDER BY version DESC LIMIT 1) h ON h.command->>'party'=b.party::text;
 ELSIF section='fixed-assets' THEN
 SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',concat(b.code,' · ',b.name),'classification',b.classification,'cash',coalesce(accounting.contra_account_eligible(b,cur),false)) ORDER BY b.code)
 INTO accounts FROM accounting.accounts b WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active' AND b.is_posting_account AND NOT b.is_control_account AND coalesce(b.currency_code,cur)=cur;
 SELECT jsonb_agg(jsonb_build_object('id',r.asset_id,'name',r.name,'assetVersion',r.version,'version',coalesce(h.version,0),'note',coalesce(h.command->>'note',''),'staff',h.command->>'staff',
 'due',h.command->>'due','task',h.task,'purchased',r.purchase_date,'cost',r.cost::text,'rate',r.depreciation_percent::text,'debit',r.debit_account_id,'credit',r.credit_account_id,
 'accumulated',x.reserve,'last',x.recent,'depreciated',x.total::text,'book',CASE WHEN x.retired OR NOT x.started THEN '0' ELSE (r.cost-x.total)::text END,
 'monthly',least(r.cost-x.total,round(r.cost*r.depreciation_percent/1200,2))::text,'entries',coalesce(x.entries,'[]'),
 'state',CASE WHEN x.pending THEN 'Pending' WHEN x.retired THEN 'Disposed' WHEN NOT x.started THEN 'Registered' WHEN x.total=r.cost THEN 'Depreciated' ELSE 'In use' END) ORDER BY r.name)
 INTO results FROM (SELECT DISTINCT ON (asset_id) * FROM assets.asset_register_revisions WHERE (tenant_id,company_id)=(t,c) ORDER BY asset_id,version DESC) r
 LEFT JOIN LATERAL (SELECT * FROM audit.control_events WHERE (tenant_id,company_id,area,source)=(t,c,section,r.asset_id) ORDER BY version DESC LIMIT 1) h ON true
 CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE l.state='pending')>0 pending,count(*) FILTER(WHERE l.kind='purchase' AND l.state='posted')>0 started,
 count(*) FILTER(WHERE l.kind='dispose' AND l.state='posted')>0 retired,coalesce(sum(l.amount) FILTER(WHERE l.kind='depreciate' AND l.state='posted'),0) total,
 max(l.day) FILTER(WHERE l.kind='depreciate' AND l.state='posted') recent,max(l.reserve_id::text) FILTER(WHERE l.state='posted') reserve,
 jsonb_agg(jsonb_build_object('workflow',l.workflow_id,'number',j.journal_number,'day',l.day,'kind',l.kind,'state',l.state,'amount',l.amount::text) ORDER BY l.day DESC) entries
 FROM assets.register_journals l JOIN accounting.journal_workflows w ON w.id=l.workflow_id LEFT JOIN accounting.journal_entries j ON j.id=w.posted_journal_id
 WHERE (l.tenant_id,l.company_id,l.asset_id)=(t,c,r.asset_id)) x WHERE r.status='draft';
 ELSE
 -- Attribute actual posted income and expense lines once, including correction and refund journals.
 WITH sales AS MATERIALIZED (
 SELECT x.id,x.journal_id,x.document_number,x.accounting_date,p.name,x.amount-x.supplier_amount original,coalesce(pr.sale_amount,x.amount) selling,coalesce(pr.supplier_amount,x.supplier_amount) cost
 FROM travel.ticket_documents x JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,x.customer_id)
 LEFT JOIN travel.receipt_prices pr ON (pr.tenant_id,pr.company_id,pr.document_id)=(t,c,x.id)
 WHERE (x.tenant_id,x.company_id,x.kind,x.status)=(t,c,'sale','posted') AND travel.ticket_visible(x,subject)
 AND x.accounting_date BETWEEN coalesce((args->>'from')::date,today-30) AND coalesce((args->>'asOf')::date,today)),
 sources AS (
 SELECT id,journal_id,'Ticket sale' label FROM sales
 UNION SELECT s.id,e.journal_id,'Receipt adjustment' FROM sales s JOIN travel.receipt_edits e ON (e.tenant_id,e.company_id,e.document_id)=(t,c,s.id) WHERE e.journal_id IS NOT NULL
 UNION SELECT s.id,r.journal_id,'Refund' FROM sales s JOIN travel.ticket_refund_revisions r ON (r.tenant_id,r.company_id,r.sale_id)=(t,c,s.id) WHERE r.status='posted' AND r.journal_id IS NOT NULL),
 evidence AS (
 SELECT z.id,j.id journal,j.journal_number,z.label,sum(l.base_credit-l.base_debit) delta,NULL::uuid event
 FROM (SELECT DISTINCT ON (id,journal_id) * FROM sources ORDER BY id,journal_id,sources.label) z
 JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,z.journal_id)
 JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(t,c,j.id)
 WHERE l.account_classification IN ('income','expense') GROUP BY z.id,j.id,j.journal_number,z.label
 UNION ALL
 SELECT s.id,j.id,j.journal_number,h.command->>'kind',CASE WHEN rev.id IS NULL THEN l.base_credit-l.base_debit ELSE 0 END,h.id
 FROM sales s JOIN finance.receipt_margin_links ml ON (ml.tenant_id,ml.company_id,ml.sale)=(t,c,s.id) AND ml.removed IS NULL
 JOIN audit.control_events h ON h.id=ml.event JOIN accounting.journal_lines l ON l.id=ml.line_id
 JOIN accounting.journal_entries j ON j.id=l.journal_id LEFT JOIN accounting.journal_entries rev ON rev.reverses_id=j.id),
 totals AS (SELECT id,sum(delta) margin,coalesce(sum(delta) FILTER(WHERE event IS NOT NULL),0) adjustments,
 jsonb_agg(jsonb_build_object('journal',journal,'number',journal_number,'label',evidence.label,'amount',delta::text,'event',event) ORDER BY journal_number) details FROM evidence GROUP BY id)
 SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'day',s.accounting_date,'reference',s.document_number,'journal',s.journal_id,
 'version',coalesce((SELECT max(version) FROM audit.control_events WHERE (tenant_id,company_id,area,source)=(t,c,section,s.id)),0),
 'original',s.original::text,'selling',s.selling::text,'cost',s.cost::text,'margin',e.margin::text,'impact',(e.margin-s.original)::text,'credits',f.credit::text,
 'recovered',f.recovery::text,'adjustments',e.adjustments::text,'evidence',e.details) ORDER BY e.margin,s.accounting_date DESC)
 INTO results FROM sales s JOIN totals e ON e.id=s.id CROSS JOIN LATERAL (SELECT coalesce(sum((r.breakdown->>'netCredit')::numeric),0) credit,
 coalesce(sum((r.breakdown->>'supplierCredit')::numeric),0) recovery FROM travel.ticket_refund_revisions r WHERE (r.tenant_id,r.company_id,r.sale_id)=(t,c,s.id) AND r.status='posted') f;
 END IF;
 RETURN jsonb_build_object('area',section,'actor',a,'today',today,'staff',people,'events',history,'accounts',coalesce(accounts,'[]'),'rows',coalesce(results,'[]'));
 END IF;

 IF k IS NULL OR op IS NULL OR act IS NULL OR length(args->>'note')>350 THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(k::text,91));
 SELECT * INTO replay FROM audit.control_events WHERE (tenant_id,company_id,actor,control_events.op)=(t,c,a,(args->>'operationId')::uuid);
 IF FOUND THEN
 IF replay.area<>section OR replay.command<>args THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 RETURN '{"saved":true}';
 END IF;
 SELECT * INTO old FROM audit.control_events h WHERE (h.tenant_id,h.company_id,h.area,h.source,h.key_day)=(t,c,section,k,d) ORDER BY version DESC LIMIT 1;
 IF coalesce(old.version,0) IS DISTINCT FROM (args->>'version')::int THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 IF act IN ('assign','follow','count','service') AND NOT EXISTS(SELECT FROM business.calendar_staff(t,c,a) s WHERE s.id=staff_id) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF section='daily-cash' AND act IN ('count','approve','return') THEN
 IF NOT EXISTS(SELECT FROM accounting.accounts b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,k) AND b.status='active' AND b.account_subtype::text IN ('cash_in_hand','petty_cash') AND b.is_posting_account AND coalesce(b.currency_code,cur)=cur) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 SELECT * INTO pos FROM business.cash_position(t,c,k,d);
 IF act='count' THEN
 v:=(args->>'counted')::numeric;
 IF v IS NULL OR v<0 OR v='NaN'::numeric OR (v<>pos.expected AND nullif(trim(args->>'note'),'') IS NULL) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF pos.stamp IS DISTINCT FROM args->>'stamp' OR (old.command->>'action'<>'return' AND old.snapshot->>'stamp'=pos.stamp) THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 snap:=jsonb_build_object('counted',v::text,'expected',pos.expected::text,'stamp',pos.stamp,'staff',staff_id,'maker',a);
 ELSE
 IF old.actor=a THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 IF old.command->>'action' IS DISTINCT FROM 'count' OR pos.stamp IS DISTINCT FROM old.snapshot->>'stamp' THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 IF act='return' AND nullif(trim(args->>'note'),'') IS NULL THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 snap:=old.snapshot;
 END IF;
 ELSIF section='collections' AND act='follow' THEN
 SELECT * INTO pos FROM business.control_receivables(t,c,subject,today) b WHERE b.id=k;
 IF NOT FOUND OR pos.party IS DISTINCT FROM (args->>'party')::uuid OR pos.balance IS DISTINCT FROM (args->>'balance')::numeric THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 v:=(args->>'promise')::numeric;
 IF next_day IS NULL OR next_day<today OR v<=0 OR v>pos.balance OR (args->>'escalate'='true' AND nullif(trim(args->>'note'),'') IS NULL) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 snap:=jsonb_build_object('document',pos.document);
 label:='Collection · '||pos.reference;
 ELSIF section='fixed-assets' AND act IN ('assign','service') THEN
 SELECT * INTO pos FROM assets.asset_register_revisions r WHERE (r.tenant_id,r.company_id,r.asset_id)=(t,c,k) ORDER BY r.version DESC LIMIT 1;
 IF NOT FOUND OR pos.version IS DISTINCT FROM (args->>'assetVersion')::int OR pos.status<>'draft' OR EXISTS(SELECT FROM assets.register_journals WHERE company_id=c AND asset_id=k AND kind='dispose' AND state IN ('pending','posted')) THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 IF next_day<today OR (act='service' AND nullif(trim(args->>'note'),'') IS NULL) THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 label:='Asset service · '||left(pos.name,75);
 ELSIF section='profit-leakage' AND act IN ('link','unlink') THEN
 IF NOT EXISTS(SELECT FROM travel.ticket_documents x WHERE (x.tenant_id,x.company_id,x.id,x.kind,x.status)=(t,c,k,'sale','posted') AND travel.ticket_visible(x,subject)) THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 snap:=jsonb_build_object('document',k);
 IF nullif(trim(args->>'note'),'') IS NULL THEN RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF act='link' THEN
 SELECT l.id INTO line_id_found FROM accounting.journal_entries j JOIN accounting.journal_lines l ON l.journal_id=j.id
 WHERE (j.tenant_id,j.company_id,j.journal_number,l.line_number)=(t,c,args->>'journal',(args->>'line')::int)
 AND l.account_classification IN ('expense','income') AND j.reverses_id IS NULL
 AND NOT EXISTS(SELECT FROM accounting.journal_entries WHERE reverses_id=j.id)
 AND NOT EXISTS(SELECT FROM travel.ticket_documents WHERE journal_id=j.id)
 AND NOT EXISTS(SELECT FROM travel.receipt_edits WHERE journal_id=j.id)
 AND NOT EXISTS(SELECT FROM travel.ticket_refund_revisions WHERE journal_id=j.id)
 AND (args->>'kind'<>'Bank charge' OR l.base_debit>0) AND (args->>'kind'<>'Commission' OR l.base_credit>0);
 IF NOT FOUND OR EXISTS(SELECT FROM finance.receipt_margin_links WHERE line_id=line_id_found AND removed IS NULL) THEN RAISE EXCEPTION 'CONTROL_LINE'; END IF;
 END IF;
 ELSE RAISE EXCEPTION 'CONTROL_INPUT'; END IF;
 IF label IS NOT NULL THEN
 task_id:=old.task;
 IF task_id IS NOT NULL AND (act='service' OR next_day IS NULL) THEN
 UPDATE business.calendar_entries SET state=CASE WHEN act='service' THEN 'done' ELSE 'cancelled' END,version=version+1,updated_at=now() WHERE id=task_id AND company_id=c;
 task_id:=NULL;
 END IF;
 IF next_day IS NOT NULL THEN
 task_id:=coalesce(task_id,accounting.journal_uuid_v7());
 PERFORM business.expense_calendar(t,c,task_id,a,jsonb_build_object('assigneeId',staff_id,'reminders','[]'::jsonb),next_day,'open',label);
 END IF;
 END IF;
 INSERT INTO audit.control_events(tenant_id,company_id,id,area,source,key_day,version,actor,op,command,snapshot,task)
 VALUES(t,c,eid,section,k,d,coalesce(old.version,0)+1,a,op,args,snap,task_id);
 IF act='link' THEN INSERT INTO finance.receipt_margin_links VALUES(t,c,k,eid,line_id_found,NULL);
 ELSIF act='unlink' THEN
 UPDATE finance.receipt_margin_links SET removed=eid WHERE (tenant_id,company_id,sale,event)=(t,c,k,(args->>'event')::uuid) AND removed IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_CHANGED'; END IF;
 END IF;
 RETURN '{"saved":true}';
END $$;

-- Collection tasks track the posted open item, including refunds, corrections and split receipts.
CREATE FUNCTION business.refresh_collection_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=NEW.tenant_id;c uuid:=NEW.company_id; k uuid; h audit.control_events; is_open boolean;
BEGIN
 IF TG_TABLE_NAME='receipt_edits' THEN k:=NEW.document_id;
 ELSIF TG_TABLE_NAME='ticket_refund_revisions' THEN k:=NEW.sale_id; ELSE k:=NEW.item_id; END IF;
 IF NOT EXISTS(SELECT FROM audit.control_events WHERE (tenant_id,company_id,area,source)=(t,c,'collections',k)) THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(k::text,91));
 SELECT * INTO h FROM audit.control_events WHERE (tenant_id,company_id,area,source)=(t,c,'collections',k) ORDER BY version DESC LIMIT 1;
 SELECT EXISTS(SELECT FROM travel.ticket_open_balances(t,c,'infinity'::date) b WHERE b.id=k AND b.remaining>0 AND b.party_id::text=h.command->>'party') INTO is_open;
 UPDATE business.calendar_entries SET state=CASE WHEN is_open THEN 'open' ELSE 'done' END,version=version+1,updated_at=now()
 WHERE company_id=c AND id=h.task AND state IS DISTINCT FROM CASE WHEN is_open THEN 'open' ELSE 'done' END;
 RETURN NEW;
END $$;
CREATE TRIGGER follow_receipt AFTER INSERT ON finance.ticket_receipt_allocations FOR EACH ROW EXECUTE FUNCTION business.refresh_collection_task();
CREATE TRIGGER follow_refund AFTER INSERT ON travel.ticket_refund_revisions FOR EACH ROW WHEN (NEW.status='posted') EXECUTE FUNCTION business.refresh_collection_task();
CREATE TRIGGER follow_adjustment AFTER INSERT ON travel.receipt_edits FOR EACH ROW EXECUTE FUNCTION business.refresh_collection_task();
REVOKE ALL ON FUNCTION business.control_access(text,text,jsonb),business.refresh_collection_task(),assets.reserve_register_journal(),assets.protect_register(),assets.register_state(),business.cash_position(uuid,uuid,uuid,date),business.control_receivables(uuid,uuid,text,date) FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION business.control_access(text,text,jsonb) TO erp_app_runtime;

-- Preserve the calendar's existing item scope, settings and delivery path. Source-managed tasks are edited at source.
ALTER FUNCTION business.calendar_access(text,text,jsonb) RENAME TO calendar_before_controls;
REVOKE ALL ON FUNCTION business.calendar_before_controls(text,text,jsonb) FROM PUBLIC,erp_app_runtime;
CREATE FUNCTION business.calendar_access(subject text,action text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); result jsonb;
BEGIN
 IF accounting.journal_company_scope(t,c) AND platform.current_actor_id() IS NOT NULL THEN
 PERFORM set_config('app.journal_gateway','on',true);
 IF action='save' AND EXISTS(SELECT FROM audit.control_events e WHERE (e.tenant_id,e.company_id,e.task)=(t,c,(args->>'id')::uuid)) THEN RETURN jsonb_build_object('error','CALENDAR_CHANGED'); END IF;
 END IF;
 result:=business.calendar_before_controls(subject,action,args);
 IF action='list' AND jsonb_typeof(result->'items')='array' THEN
 result:=jsonb_set(result,'{items}',coalesce((SELECT jsonb_agg(CASE WHEN h.area IS NULL THEN x ELSE x||jsonb_build_object('controlArea',h.area) END ORDER BY n)
 FROM jsonb_array_elements(result->'items') WITH ORDINALITY AS entries(x,n) LEFT JOIN LATERAL
 (SELECT e.area FROM audit.control_events e WHERE (e.tenant_id,e.company_id,e.task)=(t,c,(x->>'id')::uuid) LIMIT 1) h ON true),'[]'));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION business.calendar_access(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.calendar_access(text,text,jsonb) TO erp_app_runtime;
