BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='70s';

CREATE POLICY party_control_insert ON accounting.control_account_mappings FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND current_setting('app.journal_gateway',true)='on'
 AND scope_qualifier='party:'||account_id AND purpose IN ('trade_payables','trade_receivables','b2b_agent_receivables'));
CREATE POLICY party_control_audit ON audit.financial_configuration_events FOR INSERT TO erp_migrator
 WITH CHECK(entity_type='ticket_party_control' AND accounting.journal_company_scope(tenant_id,company_id)
 AND actor_user_id=platform.current_actor_id());
CREATE FUNCTION accounting.protect_party_mapping() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF (TG_OP='UPDATE' AND left(OLD.scope_qualifier,6)='party:') OR
    (left(NEW.scope_qualifier,6)='party:' AND (TG_OP<>'INSERT' OR current_user<>'erp_migrator')) OR
    (left(NEW.scope_qualifier,6)<>'party:' AND EXISTS(SELECT FROM accounting.control_account_mappings m
      WHERE (m.tenant_id,m.company_id,m.account_id,m.scope_qualifier)=(NEW.tenant_id,NEW.company_id,NEW.account_id,'party:'||NEW.account_id)))
 THEN RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION accounting.protect_party_mapping() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER protect_dedicated_mappings BEFORE INSERT OR UPDATE ON accounting.control_account_mappings
 FOR EACH ROW EXECUTE FUNCTION accounting.protect_party_mapping();

-- Private append-only authority. The runtime cannot supply its own approvals.
CREATE TABLE finance.party_control_events (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, party_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 action text NOT NULL CHECK(action IN ('activate','request','approve','reject','withdraw')),
 request_id uuid, operation_id uuid NOT NULL, actor_id uuid NOT NULL, subject text NOT NULL,
 day date NOT NULL, previous_id uuid NOT NULL, account_id uuid NOT NULL,
 dedicated boolean NOT NULL, reason varchar(240) NOT NULL, snapshot jsonb NOT NULL,
 journals jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,party_id,revision), UNIQUE(tenant_id,company_id,actor_id,operation_id),
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,request_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,party_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,previous_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,request_id) REFERENCES finance.party_control_events(tenant_id,company_id,id) ON DELETE RESTRICT,
 CHECK((request_id IS NULL)=(action IN ('activate','request')))
);
ALTER TABLE finance.party_control_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.party_control_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_controls ON finance.party_control_events FOR SELECT TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY record_control ON finance.party_control_events FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND actor_id=platform.current_actor_id()
   AND platform.operating_branch() IS NULL AND platform.staff_branch_ids() IS NULL);
REVOKE ALL ON finance.party_control_events FROM PUBLIC,erp_app_runtime;
CREATE INDEX party_control_owner ON finance.party_control_events(tenant_id,company_id,account_id) WHERE dedicated;
CREATE INDEX party_control_history ON finance.party_control_events(tenant_id,company_id,party_id,revision DESC)
 WHERE action IN ('approve','activate');

CREATE FUNCTION travel.party_purpose(k text) RETURNS accounting.control_account_purpose
LANGUAGE sql IMMUTABLE AS $$
 SELECT (CASE k WHEN 'agent' THEN 'b2b_agent_receivables' WHEN 'direct' THEN 'trade_receivables'
   WHEN 'supplier' THEN 'trade_payables' END)::accounting.control_account_purpose
$$;
CREATE FUNCTION travel.party_scope(t uuid,c uuid,p uuid,d date DEFAULT 'infinity')
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE last_move finance.party_control_events%ROWTYPE;
BEGIN
 IF p IS NULL THEN RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO last_move FROM finance.party_control_events
 WHERE (tenant_id,company_id,party_id)=(t,c,p) AND action IN ('activate','approve') ORDER BY revision DESC LIMIT 1;
 IF last_move.day>d THEN RAISE EXCEPTION 'PARTY_CONTROL_DATED' USING ERRCODE='23514'; END IF;
 RETURN CASE WHEN last_move.dedicated THEN 'party:'||last_move.account_id ELSE 'default' END;
END $$;

CREATE FUNCTION travel.party_account(t uuid,c uuid,p uuid,k text,d date DEFAULT 'infinity')
RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT account_id FROM accounting.control_account_mappings WHERE (tenant_id,company_id,purpose,status,scope_qualifier)
  =(t,c,travel.party_purpose(k),'active',travel.party_scope(t,c,p,d))
$$;

CREATE FUNCTION travel.item_scope(t uuid,c uuid,i uuid,d date) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT travel.party_scope(t,c,(SELECT party_id FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,i)),d)
$$;

CREATE FUNCTION travel.party_account_label(t uuid,c uuid,p uuid,k text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'dedicated',m.scope_qualifier<>'default',
   'pending',(SELECT e.id FROM finance.party_control_events e WHERE (e.tenant_id,e.company_id,e.party_id,e.action)=(t,c,p,'request')
    AND NOT EXISTS(SELECT FROM finance.party_control_events x WHERE x.request_id=e.id)))
 FROM accounting.control_account_mappings m JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,m.account_id)
 WHERE (m.tenant_id,m.company_id,m.purpose,m.scope_qualifier,m.status)=(t,c,travel.party_purpose(k),
 CASE WHEN p IS NULL THEN 'default' ELSE travel.party_scope(t,c,p) END,'active')
$$;

-- A fresh ordinary account can become a protected control once, and is
-- permanently reserved for this party even when the party returns to shared.
CREATE FUNCTION travel.party_candidates(t uuid,c uuid,k text)
RETURNS TABLE(id uuid,code text,name text,owner uuid) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT a.id,a.code::text,a.name::text,old.party_id
 FROM accounting.accounts a JOIN platform.companies co ON (co.tenant_id,co.id)=(t,c)
 LEFT JOIN LATERAL (SELECT e.party_id FROM finance.party_control_events e
  WHERE (e.tenant_id,e.company_id,e.account_id)=(t,c,a.id) AND e.dedicated AND e.action IN ('activate','approve')
  LIMIT 1) old ON true
 WHERE (a.tenant_id,a.company_id)=(t,c) AND accounting.journal_company_scope(t,c)
 AND a.status='active' AND NOT a.is_contra AND a.is_posting_account AND coalesce(a.currency_code,co.base_currency)=co.base_currency
 AND a.effective_to IS NULL AND coalesce(a.effective_from,'-infinity')<=(transaction_timestamp() AT TIME ZONE co.timezone)::date
 AND a.account_subtype IS NULL AND (CASE WHEN k='supplier' THEN a.classification='liability' AND a.normal_balance='credit' AND a.reporting_subcategory='current_liability'
   ELSE a.classification='asset' AND a.normal_balance='debit' AND a.reporting_subcategory='current_asset' END)
 AND NOT EXISTS(SELECT FROM config.ticketing_cash_accounts ca WHERE (ca.tenant_id,ca.company_id,ca.account_id)=(t,c,a.id))
 AND NOT EXISTS(SELECT FROM accounting.posting_account_mappings pm WHERE (pm.tenant_id,pm.company_id,pm.account_id)=(t,c,a.id))
 AND NOT EXISTS(SELECT FROM config.accounting_policy_versions v WHERE (v.tenant_id,v.company_id,v.status)=(t,c,'approved')
  AND strpos(v.policy_payload::text,a.id::text)>0)
 AND ((old.party_id IS NOT NULL AND a.is_control_account AND EXISTS(SELECT FROM accounting.control_account_mappings m WHERE
 (m.tenant_id,m.company_id,m.account_id,m.scope_qualifier,m.status,m.purpose)=(t,c,a.id,'party:'||a.id,'active',travel.party_purpose(k))))
 OR (NOT a.is_control_account AND NOT a.has_posted_activity AND old.party_id IS NULL AND NOT EXISTS(
  SELECT FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.account_id)=(t,c,a.id))))
$$;

CREATE FUNCTION travel.party_options(t uuid,c uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('shared', (SELECT jsonb_object_agg(k,travel.party_account_label(t,c,NULL,k))
 FROM unnest(ARRAY['supplier','agent','direct']) k),
 'choices',coalesce((SELECT jsonb_agg(to_jsonb(a)||jsonb_build_object('kind',k) ORDER BY a.code)
 FROM unnest(ARRAY['supplier','agent','direct']) k CROSS JOIN LATERAL travel.party_candidates(t,c,k) a),'[]'))
$$;

-- Keep the original item, allocations and historical journal lines immutable.
-- Each reporting date sees only transfers already posted on that date.
DO $patch$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef('finance.receipt_items_as_of(date)'::regprocedure);
 src:=replace(src,'SELECT i.id,i.tenant_id,i.company_id,i.document_id,coalesce(b.buyer_id,i.party_id),i.kind,',
 'WITH initial(id,t,c,doc,party,kind,purpose,account,day,due,amount) AS (
 SELECT i.id,i.tenant_id,i.company_id,i.document_id,coalesce(b.buyer_id,i.party_id),i.kind,');
 IF strpos(src,'WITH initial(')=0 THEN RAISE EXCEPTION 'Unknown receipt history'; END IF;
 EXECUTE left(rtrim(src,E' \n\r'),-10)||$more$
 ) SELECT i.id,i.t,i.c,i.doc,i.party,i.kind,i.purpose,coalesce(m.account_id,i.account),i.day,i.due,i.amount
 FROM initial i LEFT JOIN LATERAL (
  SELECT account_id FROM finance.party_control_events e WHERE
  (e.tenant_id,e.company_id,e.party_id)=(i.t,i.c,i.party) AND e.action IN ('activate','approve')
  AND e.day<=at_day ORDER BY e.revision DESC LIMIT 1
 ) m ON true
 $function$ $more$;
END $patch$;
-- Freeze the exact open items (including negative credits) for the checker.
CREATE FUNCTION travel.party_snapshot(t uuid,c uuid,p uuid,prior uuid,d date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE snap jsonb;
BEGIN
 WITH amounts AS MATERIALIZED (
  SELECT i.id,i.document_id,i.control_account_id,i.accounting_date,j.branch_id,
  travel.ticket_remaining(t,c,i.id,i.amount,'infinity') AS val,travel.ticket_remaining(t,c,i.id,i.amount,d) AS today
  FROM finance.current_ticket_open_items i
  JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id)=(t,c,i.document_id)
  JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,s.journal_id)
  WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,p)
 )
 SELECT jsonb_build_object('bad',bool_or(accounting_date>d OR val IS DISTINCT FROM today OR (val<>0 AND control_account_id<>prior)),
 'items',coalesce(jsonb_agg(jsonb_build_object('id',id,'branch',branch_id,'value',val::text) ORDER BY id) FILTER(WHERE val<>0),'[]'),
 'total',coalesce(sum(val),0)::text) INTO snap FROM amounts;
 IF (snap->>'bad')::boolean THEN RAISE EXCEPTION 'PARTY_CONTROL_DATED' USING ERRCODE='23514'; END IF;
 RETURN snap-'bad';
END $$;

CREATE FUNCTION travel.party_review_list(t uuid,c uuid,sub text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR platform.staff_branch_ids() IS NOT NULL OR platform.operating_branch() IS NOT NULL
 OR accounting.workflow_actor_has(t,c,platform.current_actor_id(),sub,'accounting.journal.approve') IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'name',p.name,'kind',p.kind,'from',a.code||' · '||a.name,
  'to',b.code||' · '||b.name,'balance',r.snapshot->>'total','count',jsonb_array_length(r.snapshot->'items'),
  'maker',coalesce(platform.resolve_user_memberships('supabase',r.subject)#>>'{user,displayName}','Finance preparer'),'mine',r.actor_id=platform.current_actor_id(),'reason',r.reason,'day',r.day) ORDER BY r.created_at),'[]')
 FROM finance.party_control_events r JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,r.party_id)
 JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,r.previous_id)
 JOIN accounting.accounts b ON (b.tenant_id,b.company_id,b.id)=(t,c,r.account_id)
 WHERE (r.tenant_id,r.company_id,r.action)=(t,c,'request') AND NOT EXISTS(SELECT FROM finance.party_control_events f WHERE f.request_id=r.id));
END $$;

-- Changes of account with existing balances produce an independently approved
-- balanced transfer per branch. No cash, revenue or historical rows are edited.
CREATE FUNCTION travel.post_party_transfer(r finance.party_control_events,sub text,aal text,corr text,
 k text,ccy text,prior_scope text,dest_scope text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 actor uuid:=platform.current_actor_id(); purpose text:=travel.party_purpose(k);
 part record; amt numeric; side text:=CASE WHEN k='supplier' THEN 'credit' ELSE 'debit' END;
 class text:=CASE WHEN k='supplier' THEN 'liability' ELSE 'asset' END;
 cmd jsonb; proof uuid; calc record; receipt jsonb; batch jsonb:='[]'; idx int:=0; dt timestamptz;
BEGIN
 PERFORM set_config('app.verified_aal',aal,true);
 FOR part IN SELECT (v->>'branch')::uuid AS branch,sum((v->>'value')::numeric) AS balance
   FROM jsonb_array_elements(r.snapshot->'items') v GROUP BY 1 ORDER BY 1
 LOOP
   IF part.balance=0 THEN CONTINUE; END IF;
   idx:=idx+1;
   amt:=abs(part.balance);
   cmd:=jsonb_strip_nulls(jsonb_build_object('kind','post','sourceModule','travel_ticketing',
    'sourceDocumentType','party_transfer','sourceDocumentId',r.id,'sourceEventId',accounting.journal_uuid_v7(),
    'sourceEventVersion',1,'branchId',part.branch,'businessDate',r.day,'accountingDate',r.day,
    'description','Transfer open ticket balances','idempotencyKey','party-transfer:'||r.id||':'||idx,
    'lines',jsonb_build_array(
     travel.ticket_line(CASE WHEN (side='credit')=(part.balance>0) THEN 'debit' ELSE 'credit' END,ccy,amt,class,
       jsonb_build_object('kind','control','purpose',purpose,'scopeQualifier',prior_scope),'ticket_party',r.party_id),
     travel.ticket_line(CASE WHEN (side='credit')=(part.balance>0) THEN 'credit' ELSE 'debit' END,ccy,amt,class,
       jsonb_build_object('kind','control','purpose',purpose,'scopeQualifier',dest_scope),'ticket_party',r.party_id))));
   SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);
   IF calc.issue IS NOT NULL THEN RAISE EXCEPTION '%',calc.issue USING ERRCODE='23514'; END IF;
   IF calc.effect#>>'{lines,0,account_id}' IS DISTINCT FROM r.previous_id::text OR
     calc.effect#>>'{lines,1,account_id}' IS DISTINCT FROM r.account_id::text THEN
     RAISE EXCEPTION 'PARTY_CONTROL_STALE' USING ERRCODE='23514'; END IF;
   proof:=accounting.journal_uuid_v7(); dt:=clock_timestamp();
   INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
      evidence_ref,request_hash,effect_hash,approved_at,expires_at)
    VALUES(proof,r.tenant_id,r.company_id,r.actor_id,actor,actor,'party-transfer:'||r.id,
      accounting.journal_request_hash(cmd),calc.effect_hash,dt,dt+interval '1 minute');
   receipt:=accounting.post_journal(sub,corr,cmd||jsonb_build_object('approvalId',proof));
   IF receipt->>'journalId' IS NULL THEN RAISE EXCEPTION 'PARTY_CONTROL_STALE' USING ERRCODE='23514'; END IF;
   batch:=batch||jsonb_build_array(receipt->>'journalId');
 END LOOP;
 RETURN batch;
END $$;

CREATE FUNCTION travel.set_party_control(t uuid,c uuid,p uuid,sub text,aal text,corr text,op uuid,input jsonb,review boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 actor uuid:=platform.current_actor_id(); req finance.party_control_events%ROWTYPE; rec travel.ticket_parties%ROWTYPE;
 day_at date; ccy text; old_id uuid; new_id uuid; shared uuid; dedicated boolean;
 note text; decision text; qual text; snap jsonb; event uuid:=accounting.journal_uuid_v7(); seq int; journals jsonb:='[]';
BEGIN
 IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE OR platform.operating_branch() IS NOT NULL
 OR platform.staff_branch_ids() IS NOT NULL OR NOT accounting.journal_company_scope(t,c)
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 SELECT (transaction_timestamp() AT TIME ZONE timezone)::date,base_currency INTO STRICT day_at,ccy
 FROM platform.companies WHERE (tenant_id,id)=(t,c) FOR SHARE;
 IF review THEN
  decision:=input->>'decision';
  SELECT * INTO req FROM finance.party_control_events e WHERE (e.tenant_id,e.company_id,e.actor_id,e.operation_id)=(t,c,actor,op);
  IF FOUND THEN
   IF req.request_id IS DISTINCT FROM (input->>'requestId')::uuid OR req.action IS DISTINCT FROM decision THEN
    RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
   RETURN jsonb_build_object('id',req.id);
  END IF;
  SELECT * INTO req FROM finance.party_control_events e WHERE (e.tenant_id,e.company_id,e.id,e.action)=(t,c,(input->>'requestId')::uuid,'request')
    AND NOT EXISTS(SELECT FROM finance.party_control_events f WHERE f.request_id=e.id);
  IF NOT FOUND OR decision IS NULL OR decision NOT IN ('approve','reject','withdraw') OR (actor=req.actor_id)<>(decision='withdraw')
   OR accounting.workflow_actor_has(t,c,actor,sub,'accounting.journal.approve') IS NOT TRUE
   OR (decision='approve' AND (accounting.workflow_actor_has(t,c,actor,sub,'accounting.journal.post') IS NOT TRUE
     OR accounting.workflow_actor_has(t,c,req.actor_id,req.subject,'accounting.control_account.manage') IS NOT TRUE
     OR accounting.workflow_actor_has(t,c,req.actor_id,req.subject,'travel.master.manage') IS NOT TRUE))
   THEN RAISE EXCEPTION 'PARTY_CONTROL_REVIEW' USING ERRCODE='42501'; END IF;
  p:=req.party_id; new_id:=req.account_id; note:=req.reason; snap:=req.snapshot; dedicated:=req.dedicated;
 ELSE
  IF accounting.workflow_actor_has(t,c,actor,sub,'accounting.control_account.manage') IS NOT TRUE
    OR NOT (input ?& ARRAY['accountId','previous','reason']) OR length(btrim(coalesce(input->>'reason',''))) NOT BETWEEN 3 AND 240
   THEN RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT FROM finance.party_control_events e WHERE (e.tenant_id,e.company_id,e.party_id,e.action)=(t,c,p,'request')
    AND NOT EXISTS(SELECT FROM finance.party_control_events f WHERE f.request_id=e.id))
   THEN RAISE EXCEPTION 'PARTY_CONTROL_PENDING' USING ERRCODE='23514'; END IF;
  note:=btrim(input->>'reason'); new_id:=(input->>'accountId')::uuid; dedicated:=new_id IS NOT NULL;
 END IF;
 SELECT * INTO STRICT rec FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,p) FOR UPDATE;
 SELECT coalesce(max(revision),0)+1 INTO seq FROM finance.party_control_events WHERE (tenant_id,company_id,party_id)=(t,c,p);
 SELECT account_id INTO STRICT shared FROM accounting.control_account_mappings m WHERE
  (m.tenant_id,m.company_id,m.purpose,m.status,m.scope_qualifier)=(t,c,travel.party_purpose(rec.kind),'active','default');
 old_id:=travel.party_account(t,c,p,rec.kind); new_id:=coalesce(new_id,shared);
 IF decision IN ('reject','withdraw') THEN old_id:=req.previous_id;
 ELSE
  IF NOT rec.active OR old_id IS NULL OR old_id=new_id OR (NOT dedicated AND new_id<>shared)
   OR (review AND req.previous_id<>old_id)
   OR (NOT review AND (input->>'previous')::uuid IS DISTINCT FROM old_id)
  THEN RAISE EXCEPTION 'PARTY_CONTROL_STALE' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM accounting.accounts WHERE (tenant_id,company_id)=(t,c) AND id IN (old_id,new_id) ORDER BY id FOR UPDATE;
  IF dedicated AND NOT EXISTS(SELECT FROM travel.party_candidates(t,c,rec.kind) x WHERE x.id=new_id AND (x.owner IS NULL OR x.owner=p)) THEN
   RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514'; END IF;
  IF review THEN
   IF req.day<>day_at OR snap IS DISTINCT FROM travel.party_snapshot(t,c,p,old_id,day_at)
   THEN RAISE EXCEPTION 'PARTY_CONTROL_STALE' USING ERRCODE='23514'; END IF;
  ELSE
   snap:=travel.party_snapshot(t,c,p,old_id,day_at);
   decision:=CASE WHEN snap->'items'='[]' THEN 'activate' ELSE 'request' END;
  END IF;
  IF decision IN ('activate','approve') THEN
   qual:=CASE WHEN dedicated THEN 'party:'||new_id ELSE 'default' END;
   IF dedicated AND NOT EXISTS(SELECT FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.account_id,m.scope_qualifier)=(t,c,new_id,qual)) THEN
    UPDATE accounting.accounts SET is_control_account=true,version=version+1,updated_at=clock_timestamp()
     WHERE (tenant_id,company_id,id)=(t,c,new_id) AND NOT has_posted_activity AND NOT is_control_account;
    IF NOT FOUND THEN RAISE EXCEPTION 'PARTY_CONTROL_INVALID' USING ERRCODE='23514'; END IF;
    INSERT INTO accounting.control_account_mappings(id,tenant_id,company_id,purpose,scope_qualifier,account_id,notes,updated_at)
    VALUES(accounting.journal_uuid_v7(),t,c,travel.party_purpose(rec.kind),qual,new_id,'Dedicated ticket account',clock_timestamp());
   END IF;
   IF review THEN journals:=travel.post_party_transfer(req,sub,aal,corr,rec.kind,ccy,travel.party_scope(t,c,p),qual); END IF;
  END IF;
 END IF;
 INSERT INTO finance.party_control_events(id,tenant_id,company_id,party_id,revision,action,request_id,operation_id,actor_id,subject,day,
 previous_id,account_id,dedicated,reason,snapshot,journals)
 VALUES(event,t,c,p,seq,decision,req.id,op,actor,sub,day_at,old_id,new_id,dedicated,note,snap,journals);
 INSERT INTO audit.financial_configuration_events(id,tenant_id,company_id,actor_user_id,actor_subject,entity_type,entity_id,action,
 previous_values,new_values,reason,correlation_id)
 VALUES(accounting.journal_uuid_v7(),t,c,actor,sub,'ticket_party_control',p::text,decision,
 jsonb_build_object('accountId',old_id),jsonb_build_object('target',new_id,'request',req.id,'event',event,'journals',journals,'balance',snap->>'total'),note,corr);
 PERFORM travel.ticket_bump(t,c);
 RETURN jsonb_build_object('id',event,'state',decision);
END $$;


-- Change only the control selectors on the installed ticket commands. Abort
-- the migration if any prerequisite posting path differs from the baseline.
DO $patch$
DECLARE target text; old_src text; new_src text; body text; fn regprocedure;
BEGIN
 FOR target,old_src,new_src IN VALUES
  ('ticketing_write',$old$IF action_name='receipt-control' THEN$old$,$new$IF action_name='party-transfer' THEN
   RETURN travel.set_party_control(t,c,NULL,subject,aal,correlation,op,input,true);
 END IF;
 IF action_name='receipt-control' THEN$new$),
  ('ticketing_write',$old$INSERT INTO audit.ticketing_events(id,tenant_id,company_id,party_id,actor_id,action,correlation,operation_id,fingerprint)$old$,$new$IF input ? 'control' AND action_name IN ('party-create','party-edit') THEN
      PERFORM travel.set_party_control(t,c,party.id,subject,aal,correlation,op,input->'control',false);
    END IF;
    INSERT INTO audit.ticketing_events(id,tenant_id,company_id,party_id,actor_id,action,correlation,operation_id,fingerprint)$new$),
  ('ticketing_write',$old$(prepared#>>'{effect,lines,3,account_id}')::uuid$old$,$new$(SELECT (ln->>'account_id')::uuid FROM jsonb_array_elements(prepared#>'{effect,lines}') ln
               WHERE ln->>'subledger_type'='ticket_supplier' AND ln->>'subledger_id'=leg->>'id')$new$),
  ('ticketing_write',$old$RETURN jsonb_build_object('id',party.id);$old$,$new$RETURN jsonb_strip_nulls(jsonb_build_object('id',party.id,'status',(SELECT e.action FROM finance.party_control_events e
    WHERE (e.tenant_id,e.company_id,e.actor_id,e.operation_id)=(t,c,actor,op))));$new$),
  ('ticketing_read_before_branch',$old$SELECT * INTO event FROM audit.ticketing_events e$old$,$new$IF EXISTS(SELECT FROM finance.party_control_events z WHERE (z.tenant_id,z.company_id,z.actor_id,z.operation_id)=(t,c,actor,requested)
 AND z.request_id IS NOT NULL) THEN RETURN jsonb_build_object('id',requested,'outcome','committed');END IF;
 SELECT * INTO event FROM audit.ticketing_events e$new$),
  ('ticketing_read',$old$result := travel.ticketing_read_before_branch$old$,$new$IF view_name='party-transfers' THEN
    PERFORM set_config('app.journal_gateway','on',true);
    RETURN travel.party_review_list(platform.current_tenant_id(),platform.current_company_id(),subject);
  END IF;
  result := travel.ticketing_read_before_branch$new$),
  ('ticketing_read',$old$IF input->>'supplierDirectory'='true' THEN$old$,$new$IF input->>'supplierDirectory'='true' THEN
      IF platform.operating_branch() IS NULL AND platform.staff_branch_ids() IS NULL
       AND accounting.workflow_actor_has(platform.current_tenant_id(),platform.current_company_id(),platform.current_actor_id(),subject,'accounting.control_account.manage')
      THEN result:=result||jsonb_build_object('partyControls',travel.party_options(platform.current_tenant_id(),platform.current_company_id())); END IF;$new$),
  ('ticketing_read',$old$'supplierId',p.id,'supplierName',p.name$old$,$new$'supplierId',p.id,'supplierName',p.name,'control',travel.party_account_label(p.tenant_id,p.company_id,p.id,p.kind)$new$),
  ('ticket_party_view',$old$'termsDays',p.terms_days$old$,$new$'control',travel.party_account_label(p.tenant_id,p.company_id,p.id,p.kind),'termsDays',p.terms_days$new$),
  ('assert_ticket_posting',$old$IF command->>'sourceDocumentType' IS DISTINCT FROM 'ticket_refund'$old$,$new$IF command->>'sourceDocumentType'='party_transfer' THEN
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE OR receipt.approved_by_id IS DISTINCT FROM platform.current_actor_id()
   OR receipt.executor_id IS DISTINCT FROM receipt.approved_by_id OR receipt.request_hash IS DISTINCT FROM accounting.journal_request_hash(command)
   OR NOT EXISTS(SELECT FROM finance.party_control_events e WHERE (e.tenant_id,e.company_id,e.id,e.actor_id,e.action)=
    (receipt.tenant_id,receipt.company_id,(command->>'sourceDocumentId')::uuid,receipt.prepared_by_id,'request')
    AND NOT EXISTS(SELECT FROM finance.party_control_events f WHERE f.request_id=e.id)
    AND receipt.evidence_ref='party-transfer:'||e.id
    AND e.day=(command->>'accountingDate')::date AND jsonb_array_length(command->'lines')=2
    AND receipt.effect_hash=(SELECT effect_hash FROM accounting.review_journal_effect(command)))
  THEN RAISE EXCEPTION 'PARTY_CONTROL_REVIEW' USING ERRCODE='42501'; END IF;
  RETURN;
 END IF;
 IF command->>'sourceDocumentType' IS DISTINCT FROM 'ticket_refund'$new$),
  ('ticket_dashboard_before_branch',$old$posted_sources AS MATERIALIZED ($old$,$new$posted_sources AS MATERIALIZED (
    SELECT (x.value)::uuid AS journal_id,e.request_id AS id,e.day AS accounting_date
    FROM finance.party_control_events e CROSS JOIN LATERAL jsonb_array_elements_text(e.journals) x
    WHERE (e.tenant_id,e.company_id,e.action)=(t,c,'approve') AND e.day<=as_of
    UNION ALL$new$),
  ('ticket_prepare',$old$ar_purpose,'scopeQualifier','default'$old$,$new$ar_purpose,'scopeQualifier',travel.party_scope(t,c,buyer.id,record_day)$new$),
  ('ticket_prepare',$old$'default'),'ticket_supplier',supplier_item$old$,$new$travel.party_scope(t,c,(draft->>'supplierId')::uuid,record_day)),'ticket_supplier',supplier_item$new$),
  ('ticket_prepare',$old$'default'),'ticket_supplier',leg_item$old$,$new$travel.party_scope(t,c,(legs->-1->>'supplier')::uuid,record_day)),'ticket_supplier',leg_item$new$),
  ('ticket_prepare',$old$m.scope_qualifier='default' AND m.status='active'$old$,$new$m.status='active'$new$),
  ('ticket_prepare',$old$(l.tenant_id,l.company_id,l.journal_id,l.account_id)=(t,c,original.journal_id,candidate.control_account_id)$old$,$new$(l.tenant_id,l.company_id,l.journal_id,l.control_mapping_id)=(t,c,original.journal_id,m.id)$new$),
  ('ticket_prepare',$old$candidate.purpose,'scopeQualifier','default'$old$,$new$candidate.purpose,'scopeQualifier',travel.party_scope(t,c,w.supplier_id,record_day)$new$),
  ('ticket_prepare',$old$AND line.account_id=item.control_account_id$old$,$new$AND line.account_id=(SELECT control_account_id FROM finance.ticket_open_items WHERE id=item.id AND tenant_id=t AND company_id=c)$new$),
  ('ticket_prepare',$old$(t,c,item.purpose,'default')$old$,$new$(t,c,item.purpose,travel.party_scope(t,c,item.party_id,record_day))$new$),
  ('ticket_prepare',$old$item.purpose,'scopeQualifier','default'$old$,$new$item.purpose,'scopeQualifier',travel.party_scope(t,c,item.party_id,record_day)$new$),
  ('receipt_control',$old$ar.purpose,'scopeQualifier','default'$old$,$new$ar.purpose,'scopeQualifier',travel.party_scope(t,c,ar.party_id,day)$new$),
  ('receipt_control',$old$ar.control_account_id) AND m.scope_qualifier='default'$old$,$new$ar.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ar.party_id,day)$new$),
  ('receipt_control',$old$ap.control_account_id) AND m.scope_qualifier='default'$old$,$new$ap.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ap.party_id,day)$new$),
  ('receipt_control',$old$IF settings->>'recognition'$old$,$new$SELECT control_account_id INTO STRICT ap.control_account_id FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,ap.id);
  IF settings->>'recognition'$new$),
  ('receipt_control',$old$ap.purpose,ap.control_account_id,day,day+p.terms_days$old$,$new$ap.purpose,travel.party_account(t,c,p.id,p.kind,day),day,day+p.terms_days$new$),
  ('receipt_control',$old$'default'),'ticket_supplier',ap.id$old$,$new$travel.item_scope(t,c,ap.id,day)),'ticket_supplier',ap.id$new$),
  ('post_ticket_service',$old$ar.purpose,'scopeQualifier','default'$old$,$new$ar.purpose,'scopeQualifier',travel.party_scope(t,c,ar.party_id,day)$new$),
  ('post_ticket_service',$old$ar.control_account_id) AND m.scope_qualifier='default'$old$,$new$ar.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ar.party_id,day)$new$),
  ('post_ticket_service',$old$ap.control_account_id) AND m.scope_qualifier='default'$old$,$new$ap.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ap.party_id,day)$new$),
  ('post_ticket_service',$old$IF settings->>'recognition'$old$,$new$SELECT control_account_id INTO STRICT ap.control_account_id FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,ap.id);
  IF settings->>'recognition'$new$),
  ('post_ticket_service',$old$ap.purpose,ap.control_account_id,day,day+p.terms_days$old$,$new$ap.purpose,travel.party_account(t,c,p.id,p.kind,day),day,day+p.terms_days$new$),
  ('post_ticket_service',$old$'default'),'ticket_supplier',ap.id$old$,$new$travel.item_scope(t,c,ap.id,day)),'ticket_supplier',ap.id$new$),
  ('apply_receipt_difference',$old$ar.purpose,'scopeQualifier','default'$old$,$new$ar.purpose,'scopeQualifier',travel.party_scope(t,c,ar.party_id,w.accounting_date)$new$),
  ('apply_receipt_difference',$old$ar.control_account_id) AND m.scope_qualifier='default'$old$,$new$ar.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ar.party_id,w.accounting_date)$new$),
  ('apply_receipt_difference',$old$ap.control_account_id) AND m.scope_qualifier='default'$old$,$new$ap.control_account_id) AND m.scope_qualifier=travel.party_scope(t,c,ap.party_id,w.accounting_date)$new$),
  ('apply_receipt_difference',$old$IF settings->>'recognition'$old$,$new$SELECT control_account_id INTO STRICT ap.control_account_id FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,ap.id);
  IF settings->>'recognition'$new$),
  ('apply_receipt_difference',$old$'default'),'ticket_supplier',ap.id$old$,$new$travel.item_scope(t,c,ap.id,w.accounting_date)),'ticket_supplier',ap.id$new$),
  ('receipt_control',$old$dest_purpose,'scopeQualifier','default'$old$,$new$dest_purpose,'scopeQualifier',travel.party_scope(t,c,dest.id,day)$new$),
  ('receipt_control',$old$(t,c,dest_purpose,'default','active')$old$,$new$(t,c,dest_purpose,travel.party_scope(t,c,dest.id,day),'active')$new$),
  ('receipt_control',$old$'default'),'ticket_supplier',item_id$old$,$new$travel.item_scope(t,c,item_id,day)),'ticket_supplier',item_id$new$),
  ('receipt_control',$old$'default'),'ticket_supplier',(entry->>'from')::uuid$old$,$new$travel.item_scope(t,c,(entry->>'from')::uuid,day)),'ticket_supplier',(entry->>'from')::uuid$new$),
  ('receipt_control',$old$'default'),'ticket_supplier',dest_id$old$,$new$travel.item_scope(t,c,dest_id,day)),'ticket_supplier',dest_id$new$),
  ('receipt_source_plan',$old$(a.tenant_id,a.company_id,a.id,a.control_account_id)=(t,c,w.payable_item_id,item.control_account_id)$old$,$new$(a.tenant_id,a.company_id,a.document_id,a.id,a.party_id,a.control_account_id)=(t,c,w.id,item.id,item.party_id,item.control_account_id)$new$),
  ('refund_review',$old$SELECT o.amount,o.purpose,o.control_account_id INTO STRICT ar.amount,ar.purpose,ar.control_account_id$old$,$new$SELECT control_account_id INTO STRICT ap.control_account_id FROM finance.current_ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,ap.id);
 SELECT o.amount,o.purpose,o.control_account_id,o.party_id INTO STRICT ar.amount,ar.purpose,ar.control_account_id,ar.party_id$new$),
  ('refund_review',$old$ar.purpose,'scopeQualifier','default'$old$,$new$ar.purpose,'scopeQualifier',travel.party_scope(t,c,ar.party_id,day)$new$),
  ('refund_review',$old$ap.purpose,'scopeQualifier','default'$old$,$new$ap.purpose,'scopeQualifier',travel.party_scope(t,c,ap.party_id,day)$new$),
  ('refund_plan_lines',$old$ar.purpose,'scopeQualifier','default'$old$,$new$ar.purpose,'scopeQualifier',travel.party_scope(t,c,ar.party_id,(d->>'entryDate')::date)$new$),
  ('refund_plan_lines',$old$i.purpose,'scopeQualifier','default'$old$,$new$i.purpose,'scopeQualifier',travel.party_scope(t,c,i.party_id,(d->>'entryDate')::date)$new$)
 LOOP
  SELECT oid::regprocedure INTO STRICT fn FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname=target;
  body:=pg_get_functiondef(fn);
  IF strpos(body,old_src)=0 THEN RAISE EXCEPTION 'Unexpected %: %',target,old_src; END IF;
  EXECUTE replace(body,old_src,new_src);
 END LOOP;
END $patch$;
DO $grants$
DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname IN
 ('party_purpose','party_scope','party_account','party_account_label','item_scope','party_candidates','party_options','party_snapshot',
 'party_review_list','post_party_transfer','set_party_control')
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,erp_app_runtime',fn); END LOOP;
END $grants$;
COMMIT;
