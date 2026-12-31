-- ADR-063. No changes to existing accounts, policies, entries or receipt allocations.
CREATE TABLE finance.party_credits (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, party_id uuid NOT NULL,
 branch_id uuid NOT NULL, actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL, fingerprint text NOT NULL, day date NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL CHECK(kind IN ('advance','apply','request','approve','reject','withdraw','pay')),
 amount numeric(20,4) NOT NULL CHECK(amount>0 AND amount=round(amount,2)),
 liability uuid NOT NULL, item_id uuid, receipt_id uuid, journal_id uuid UNIQUE,
 reason text NOT NULL, legs jsonb NOT NULL, routing jsonb NOT NULL, request_id uuid, version int NOT NULL CHECK(version>0),
 UNIQUE(tenant_id,company_id,id), UNIQUE(tenant_id,company_id,operation_id), UNIQUE(tenant_id,company_id,request_id,version),
 FOREIGN KEY(tenant_id,company_id,party_id) REFERENCES travel.ticket_parties(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,item_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,receipt_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,journal_id) REFERENCES accounting.journal_entries(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,liability) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,request_id) REFERENCES finance.party_credits(tenant_id,company_id,id) ON DELETE RESTRICT,
 CHECK((kind IN ('advance','apply','pay'))=(journal_id IS NOT NULL)),
 CHECK(kind<>'apply' OR item_id IS NOT NULL),
 CHECK((kind IN ('request','approve','reject','withdraw','pay'))=(request_id IS NOT NULL))
);
CREATE INDEX party_credit_balances ON finance.party_credits(tenant_id,company_id,party_id,branch_id,day);
CREATE INDEX party_credit_sale ON finance.party_credits(tenant_id,company_id,item_id) WHERE item_id IS NOT NULL;
CREATE TABLE finance.credit_operations(
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, actor uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 op uuid NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,company_id,op), FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
DO $guard$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['finance.party_credits','finance.credit_operations'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
  EXECUTE format('CREATE POLICY credit_company ON %s FOR SELECT TO erp_migrator USING (accounting.journal_company_scope(tenant_id,company_id))',rel);
  EXECUTE format('CREATE POLICY credit_append ON %s FOR INSERT TO erp_migrator WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND actor=platform.current_actor_id())',rel);
 END LOOP;
END $guard$;

CREATE VIEW finance.credit_positions WITH (security_invoker=true) AS
WITH totals AS (
 SELECT tenant_id,company_id,party_id,branch_id,liability,day,id,
 sum(CASE kind WHEN 'advance' THEN amount WHEN 'apply' THEN -amount WHEN 'pay' THEN -amount ELSE 0 END)
 OVER(PARTITION BY tenant_id,company_id,party_id,branch_id,liability ORDER BY recorded_at,id) AS held,
 sum(CASE kind WHEN 'request' THEN amount WHEN 'withdraw' THEN -amount WHEN 'reject' THEN -amount WHEN 'pay' THEN -amount ELSE 0 END)
 OVER(PARTITION BY tenant_id,company_id,party_id,branch_id,liability ORDER BY recorded_at,id) AS pending,recorded_at
 FROM finance.party_credits
), runs AS (
 SELECT *, count(*) FILTER (WHERE held=0) OVER(PARTITION BY tenant_id,company_id,party_id,branch_id,liability ORDER BY recorded_at,id) AS cycle FROM totals
)
SELECT DISTINCT ON (tenant_id,company_id,party_id,branch_id,liability)
 tenant_id,company_id,party_id,branch_id,liability,held,pending,held-pending AS available,
 min(day) OVER(PARTITION BY tenant_id,company_id,party_id,branch_id,liability,cycle) AS since
 FROM runs ORDER BY tenant_id,company_id,party_id,branch_id,liability,recorded_at DESC,id DESC;
REVOKE ALL ON finance.credit_positions FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION finance.credit_owner(sub text,d date,paying boolean) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE rule config.voucher_posting_rules; t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();
BEGIN
 rule:=accounting.active_voucher_rule(sub,d);
 IF ('receipt'=ANY(accounting.owner_ticket_kinds(sub,d,rule))) IS NOT TRUE OR
    accounting.workflow_actor_has(t,c,a,sub,'travel.master.read') IS NOT TRUE OR
    (paying AND (('payment'=ANY(rule.kinds)) IS NOT TRUE OR NOT accounting.workflow_actor_has(t,c,a,sub,'travel.ticketing.pay')))
 THEN RETURN NULL; END IF;
 RETURN rule.policy_version_id;
END $$;

CREATE FUNCTION finance.credit_reviewer(sub text,r finance.party_credits,stage int) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (r.actor<>platform.current_actor_id() AND stage BETWEEN 0 AND (r.routing->>'needed')::int-1 AND
   accounting.workflow_actor_has(r.tenant_id,r.company_id,platform.current_actor_id(),sub,'accounting.journal.approve')
   AND accounting.workflow_actor_has(r.tenant_id,r.company_id,platform.current_actor_id(),sub,'accounting.ledger.read')
   AND NOT EXISTS(SELECT FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.request_id,e.actor,e.kind)=
     (r.tenant_id,r.company_id,r.id,platform.current_actor_id(),'approve')) AND
   (NOT(r.routing?'ruleRevision') OR (finance.approval_candidate_subject(r.tenant_id,r.company_id,platform.current_actor_id(),'payment') IS NOT NULL
    AND CASE WHEN stage=1 THEN platform.current_actor_id()=(r.routing->>'secondId')::uuid ELSE
     platform.current_actor_id()=(r.routing->>'primaryId')::uuid OR (platform.current_actor_id()=(r.routing->>'fallbackId')::uuid
     AND ((r.routing->>'primaryId')::uuid=r.actor OR now()>=(r.routing->>'fallbackAt')::timestamptz)) END))) IS TRUE
$$;

-- Re-evaluate the current voucher mandate at commit, bound to the reviewed effect.
CREATE FUNCTION finance.credit_authority(sub text,cmd jsonb,proof accounting.posting_authorizations)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF cmd->>'sourceModule' IS DISTINCT FROM 'travel_ticketing' OR cmd->>'sourceDocumentType' IS DISTINCT FROM 'party_credit'
  OR cmd->>'kind' IS DISTINCT FROM 'post' OR cmd->>'sourceEventId' IS DISTINCT FROM cmd->>'sourceDocumentId'
  OR (cmd->>'idempotencyKey' IN ('advance:'||(cmd->>'sourceEventId'),'apply:'||(cmd->>'sourceEventId'),'pay:'||(cmd->>'sourceEventId'))) IS NOT TRUE
  OR proof.prepared_by_id IS DISTINCT FROM platform.current_actor_id() OR proof.executor_id IS DISTINCT FROM proof.prepared_by_id
  OR platform.workspace_assurance_satisfied(current_setting('app.verified_aal',true)) IS NOT TRUE
  OR proof.ticket_sale_policy_id IS NULL OR proof.ticket_sale_policy_id IS DISTINCT FROM finance.credit_owner(sub,(cmd->>'accountingDate')::date,cmd->>'idempotencyKey' LIKE 'pay:%')
  OR proof.request_hash IS DISTINCT FROM accounting.journal_request_hash(cmd)
  OR proof.evidence_ref IS DISTINCT FROM 'ticket-credit-policy:'||accounting.journal_effect_digest(jsonb_build_array(proof.tenant_id,proof.company_id,proof.prepared_by_id,proof.ticket_sale_policy_id,proof.request_hash,proof.effect_hash))
 THEN RAISE EXCEPTION 'POSTING_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION pg_temp.credit_replace(proc regprocedure, anchor text, replacement text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE src text:=pg_get_functiondef(proc);
BEGIN
 IF array_length(string_to_array(src,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected definition % at %',proc,anchor; END IF;
 EXECUTE replace(src,anchor,replacement);
END $$;
DO $issuer$
DECLARE def text;
BEGIN
 SELECT pg_get_constraintdef(oid) INTO STRICT def FROM pg_constraint WHERE conrelid='accounting.posting_authorizations'::regclass AND conname='ck_posting_authorization_issuer';
 IF strpos(def,'ticket-(sale|collection|voucher|adjustment)-policy')=0 THEN RAISE EXCEPTION 'Check authorization issuer'; END IF;
 ALTER TABLE accounting.posting_authorizations DROP CONSTRAINT ck_posting_authorization_issuer;
 EXECUTE 'ALTER TABLE accounting.posting_authorizations ADD CONSTRAINT ck_posting_authorization_issuer '||
   replace(def,'ticket-(sale|collection|voucher|adjustment)-policy','ticket-(sale|collection|voucher|adjustment|credit)-policy');
END $issuer$;
SELECT pg_temp.credit_replace('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)',
 $a$IF a.evidence_ref LIKE 'ticket-adjustment-policy:%'$a$,
 $b$IF a.evidence_ref LIKE 'ticket-credit-policy:%' OR command->>'sourceDocumentType'='party_credit' THEN
  PERFORM finance.credit_authority(subject,command,a); RETURN;
 END IF;
 IF a.evidence_ref LIKE 'ticket-adjustment-policy:%'$b$);
SELECT pg_temp.credit_replace('accounting.resolve_journal_effect(jsonb,uuid)',
 $a$'supplier_payment','receipt_adjustment'$a$,$b$'supplier_payment','receipt_adjustment','party_credit'$b$);

-- A return reserves credit until withdrawal, rejection or the original maker records settlement.
CREATE FUNCTION finance.credit_event(sub text,aal text,corr text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();
 d date;ccy text;act text:=args->>'action';op uuid:=(args->>'operationId')::uuid;
 b uuid:=(args->>'branchId')::uuid;k uuid:=(args->>'partyId')::uuid;item uuid:=(args->>'itemId')::uuid;
 p travel.ticket_parties;account uuid;advance_purpose text;policy uuid;v int:=1;ar uuid;
 key_id uuid:=accounting.journal_uuid_v7(); parent uuid:=(args->>'requestId')::uuid;
 r finance.party_credits;latest finance.party_credits;author record;balance finance.credit_positions;
 why text:=coalesce(args->>'reason','');amt numeric:=0;legs jsonb:='[]';line jsonb;entries jsonb:='[]';rule jsonb:='{}';
 cmd jsonb;proof uuid;receipt jsonb;effect record;stamp timestamptz;mapping jsonb;open_sale record;finger text;
BEGIN
 SELECT (clock_timestamp() AT TIME ZONE timezone)::date,base_currency INTO STRICT d,ccy FROM platform.companies WHERE (tenant_id,id)=(t,c);
 IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level()<>'company'
  OR platform.workspace_assurance_satisfied(aal) IS NOT TRUE OR op IS NULL OR a IS NULL
  OR NOT accounting.workflow_actor_has(t,c,a,sub,'accounting.ledger.read')
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';END IF;
 PERFORM set_config('app.verified_aal',aal,true);
 IF act IN ('pay','approve','reject','withdraw') THEN
  SELECT * INTO r FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.id,e.kind)=(t,c,parent,'request');
  SELECT * INTO latest FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.request_id)=(t,c,parent) ORDER BY e.version DESC LIMIT 1;
  IF r.id IS NULL OR latest.kind NOT IN ('request','approve') OR latest.version IS DISTINCT FROM (args->>'version')::int THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
  v:=latest.version+1; b:=r.branch_id;k:=r.party_id;amt:=r.amount;rule:=r.routing;legs:=r.legs;
  IF act IN ('withdraw','pay') AND r.actor<>a THEN RAISE EXCEPTION 'CREDIT_REVIEW' USING ERRCODE='42501';END IF;
  IF act<>'withdraw' AND ((rule->>'ruleRevision')::int IS DISTINCT FROM
    (SELECT max(revision) FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c))
    OR r.day<>d) THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
  IF act IN ('approve','reject') AND NOT finance.credit_reviewer(sub,r,latest.version-1) THEN
   RAISE EXCEPTION 'CREDIT_REVIEW' USING ERRCODE='42501'; END IF;
  IF act='pay' THEN
   IF latest.kind<>'approve' OR latest.version-1<>(rule->>'needed')::int OR business.exception_staff(t,c,a,ARRAY['accounting.journal.post']) IS NULL
    THEN RAISE EXCEPTION 'CREDIT_REVIEW' USING ERRCODE='23514'; END IF;
   FOR author IN SELECT e.actor FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.request_id,e.kind)=(t,c,parent,'approve') LOOP
    IF business.exception_staff(t,c,author.actor,ARRAY['accounting.ledger.read','accounting.journal.approve']) IS NULL
     OR (rule?'ruleRevision' AND finance.approval_candidate_subject(t,c,author.actor,'payment') IS NULL)
     THEN RAISE EXCEPTION 'CREDIT_REVIEW' USING ERRCODE='23514'; END IF;
   END LOOP;
   why:=r.reason;
  END IF;
 ELSIF act NOT IN ('advance','apply','request') THEN RAISE EXCEPTION 'CREDIT_INELIGIBLE' USING ERRCODE='23514';
 END IF;
 IF platform.operating_branch() IS NOT NULL AND b IS DISTINCT FROM platform.operating_branch() OR
    platform.staff_branch_ids() IS NOT NULL AND (b=ANY(platform.staff_branch_ids())) IS NOT TRUE OR
    NOT EXISTS(SELECT FROM platform.branches WHERE (tenant_id,company_id,id,status)=(t,c,b,'active'))
 THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
 IF act IN ('approve','reject','withdraw') THEN
  account:=r.liability;
 ELSE
  policy:=finance.credit_owner(sub,d,act IN ('pay','request'));
  IF policy IS NULL THEN RAISE EXCEPTION 'VOUCHER_POLICY_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO p FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,k) AND kind IN ('direct','agent') FOR SHARE;
  IF p.id IS NULL OR (act='advance' AND (NOT p.active OR btrim(p.name)='' OR
   lower(btrim(p.name)) ~ '^(cash|cash customer|walk[ -]?in( customer)?|guest|anonymous)$'
   OR (p.code LIKE 'WALKIN-%' AND nullif(trim(p.phone),'') IS NULL))) THEN RAISE EXCEPTION 'CREDIT_INELIGIBLE' USING ERRCODE='23514';END IF;
  advance_purpose:=CASE p.kind WHEN 'agent' THEN 'agent_wallet_liabilities' ELSE 'customer_advances' END;
  SELECT m.account_id INTO account FROM accounting.control_account_mappings m JOIN accounting.accounts ac ON ac.id=m.account_id
   WHERE (m.tenant_id,m.company_id,m.purpose::text,m.scope_qualifier,m.status)=(t,c,advance_purpose,'default','active')
   AND ac.is_control_account AND ac.is_posting_account AND ac.classification='liability' AND ac.status='active' FOR SHARE;
  IF account IS NULL OR (act='pay' AND account<>r.liability) OR EXISTS(SELECT FROM finance.credit_positions x
    WHERE (x.tenant_id,x.company_id,x.party_id,x.branch_id)=(t,c,k,b) AND x.held<>0 AND x.liability<>account)
   THEN RAISE EXCEPTION 'CREDIT_MAPPING' USING ERRCODE='23514'; END IF;
  mapping:=jsonb_build_object('kind','control','purpose',advance_purpose,'scopeQualifier','default');
  SELECT * INTO balance FROM finance.credit_positions x WHERE (x.tenant_id,x.company_id,x.party_id,x.branch_id,x.liability)=(t,c,k,b,account);
  IF act='apply' THEN
   amt:=travel.ticket_amount(args->>'amount');
   SELECT i.amount,i.purpose,i.control_account_id,s.document_number INTO open_sale
    FROM finance.current_ticket_open_items i JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id)=(t,c,i.id)
     JOIN accounting.journal_entries j ON j.id=s.journal_id
    WHERE (i.tenant_id,i.company_id,i.id,i.kind,i.party_id,j.branch_id)=(t,c,item,'receivable',k,b) AND i.accounting_date<=d
     AND travel.ticket_obligation_allowed(s,a,sub,'travel.ticketing.collect_company_items');
   IF NOT FOUND OR amt>least(travel.ticket_remaining(t,c,item,open_sale.amount,d),travel.ticket_remaining(t,c,item,open_sale.amount,'infinity'::date))
    THEN RAISE EXCEPTION 'CREDIT_INELIGIBLE' USING ERRCODE='23514';END IF;
   ar:=open_sale.control_account_id;
   why:='Apply to '||open_sale.document_number;
   entries:=jsonb_build_array(travel.ticket_line('credit',ccy,amt,'asset',
    jsonb_build_object('kind','control','purpose',open_sale.purpose,'scopeQualifier',travel.party_scope(t,c,k,d)),'ticket_customer',item));
  ELSE
   IF act='advance' THEN legs:=args->'payments';
   ELSIF act='request' THEN
    parent:=key_id;
    SELECT jsonb_agg(row_data||jsonb_build_object('currency',ccy,'valueDate',d) ORDER BY pos) INTO legs
      FROM jsonb_array_elements(args->'rows') WITH ORDINALITY AS x(row_data,pos);
   END IF;
   amt:=travel.validate_collection_rows(t,c,ccy,d,legs);
   IF act='pay' AND amt<>r.amount OR length(btrim(why)) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
   FOR line IN SELECT value FROM jsonb_array_elements(legs) LOOP
    IF travel.ticket_amount(line->>'amount')<>round((line->>'amount')::numeric,2) THEN RAISE EXCEPTION 'CREDIT_PRECISION' USING ERRCODE='23514';END IF;
    IF line->>'method'='bank' AND (EXISTS(SELECT FROM finance.party_credits e CROSS JOIN LATERAL jsonb_array_elements(e.legs) l
      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.kind=CASE WHEN act='advance' THEN 'advance' ELSE 'pay' END
       AND l->>'accountId'=line->>'accountId' AND upper(trim(l->>'reference'))=upper(trim(line->>'reference')))
     OR (SELECT count(*) FROM jsonb_array_elements(legs) l WHERE l->>'accountId'=line->>'accountId' AND upper(trim(l->>'reference'))=upper(trim(line->>'reference')))>1)
     THEN RAISE EXCEPTION 'CREDIT_DUPLICATE' USING ERRCODE='23505';END IF;
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN act='advance' THEN 'debit' ELSE 'credit' END,ccy,
      (line->>'amount')::numeric,'asset',jsonb_build_object('kind','account','accountId',line->>'accountId')));
   END LOOP;
  END IF;
  IF amt<>round(amt,2) THEN RAISE EXCEPTION 'CREDIT_PRECISION' USING ERRCODE='23514';END IF;
  IF act IN ('apply','request') AND amt>coalesce(balance.available,0) OR act='pay' AND amt>coalesce(balance.pending,0)
   THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
  IF act='request' THEN
   IF finance.payment_approval_active() THEN
    SELECT f||jsonb_build_object('ruleRevision',cfg.revision,'fallbackAt',now()+make_interval(hours=>(f->>'escalateAfterHours')::int)) INTO STRICT rule
    FROM (SELECT revision,rules FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1) cfg
      CROSS JOIN LATERAL jsonb_array_elements(cfg.rules) f WHERE f->>'kind'='payment';
   END IF;
   rule:=rule||jsonb_build_object('needed',CASE WHEN amt>=(rule->>'secondFrom')::numeric THEN 2 ELSE 1 END);
  ELSE
   entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN act='advance' THEN 'credit' ELSE 'debit' END,ccy,amt,'liability',mapping,'party_credit',k));
   cmd:=jsonb_build_object('kind','post','branchId',b,'sourceModule','travel_ticketing','sourceDocumentType','party_credit',
     'sourceDocumentId',key_id,'sourceEventId',key_id,'sourceEventVersion',1,'idempotencyKey',act||':'||key_id,
     'businessDate',d,'accountingDate',d,'description',CASE act WHEN 'pay' THEN 'Credit return' WHEN 'apply' THEN 'Credit application' ELSE 'Advance received' END||' · '||left(p.code,40),
     'lines',entries);
   SELECT * INTO STRICT effect FROM accounting.review_journal_effect(cmd);
   IF effect.issue IS NOT NULL THEN RAISE EXCEPTION '%',effect.issue USING ERRCODE='23514'; END IF;
   IF effect.effect->>'policyVersionId' IS DISTINCT FROM policy::text THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
   proof:=accounting.journal_uuid_v7(); stamp:=clock_timestamp(); finger:=accounting.journal_request_hash(cmd);
   INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
    VALUES(proof,t,c,a,a,policy,'ticket-credit-policy:'||accounting.journal_effect_digest(jsonb_build_array(t,c,a,policy,finger,effect.effect_hash)),
      finger,effect.effect_hash,stamp,stamp+interval '1 minute');
   cmd:=cmd||jsonb_build_object('approvalId',proof);
   receipt:=accounting.post_journal(sub,corr,cmd);
   IF act='apply' AND NOT EXISTS(SELECT FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id,l.account_id,l.base_credit)=
      (t,c,(receipt->>'journalId')::uuid,ar,amt)) THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 INSERT INTO finance.party_credits(id,tenant_id,company_id,party_id,branch_id,actor,operation_id,fingerprint,day,kind,amount,liability,item_id,receipt_id,journal_id,reason,legs,routing,request_id,version)
 VALUES(key_id,t,c,k,b,a,op,accounting.journal_effect_digest(args),d,act,amt,account,item,(args->>'receiptId')::uuid,(receipt->>'journalId')::uuid,why,legs,rule,parent,v);
 IF act='request' THEN
  PERFORM business.expense_calendar(t,c,parent,a,jsonb_build_object('assigneeId',a,'reminders','[]'::jsonb),d,'open','Credit return · '||left(p.code,40));
 ELSIF act IN ('withdraw','reject','pay') THEN
  UPDATE business.calendar_entries SET state=CASE WHEN act='pay' THEN 'done' ELSE 'cancelled' END,version=version+1,updated_at=now()
   WHERE (tenant_id,company_id,id)=(t,c,parent);
 END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object('id',key_id,'status',act,'command',cmd,'receipt',receipt,'journalId',receipt->>'journalId'));
END $$;

-- Split the actual tender once, preserving its order, references and full amount. A
-- conventional voucher remains fully allocated. Its linked advance shares the commit.
CREATE FUNCTION finance.credit_command(sub text,aal text,corr text,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();
 op uuid:=(args->>'operationId')::uuid; digest text:=accounting.journal_effect_digest(args); prior finance.credit_operations;
 dr jsonb:=args->'receipt';k uuid:=(dr->>'customerId')::uuid;sale uuid:=(dr#>>'{allocations,0,itemId}')::uuid;
 day date;due numeric;owed numeric;total numeric;slice numeric;amt numeric;leg jsonb;covered jsonb:='[]';extra jsonb:='[]';
 result jsonb;part jsonb;fx jsonb:='[]';owner_data jsonb;b uuid;extra_sum numeric:=0;
BEGIN
 SELECT * INTO prior FROM finance.credit_operations WHERE (tenant_id,company_id,credit_operations.op)=(t,c,(args->>'operationId')::uuid);
 IF FOUND THEN
  IF prior.actor<>a OR prior.fingerprint<>digest THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
  RETURN prior.result||'{"replayed":true}';
 END IF;
 IF args->>'action'='receive' THEN
  SELECT (clock_timestamp() AT TIME ZONE co.timezone)::date INTO STRICT day FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c);
  SELECT j.branch_id,travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date) INTO b,due
   FROM finance.current_ticket_open_items i JOIN travel.ticket_documents s ON s.id=i.id JOIN accounting.journal_entries j ON j.id=s.journal_id
   WHERE (i.tenant_id,i.company_id,i.id,i.party_id,i.kind)=(t,c,sale,k,'receivable') AND travel.ticket_obligation_allowed(s,a,sub,'travel.ticketing.collect_company_items');
  total:=travel.validate_collection_rows(t,c,dr->>'currency',day,dr->'payments');
  IF due IS DISTINCT FROM travel.ticket_amount(args->>'expectedDue') OR due<=0 OR total<=due OR b IS NULL
   OR dr->>'accountingDate' IS DISTINCT FROM day::text OR jsonb_array_length(dr->'allocations')<>1 OR dr->>'kind'<>'receipt'
   OR travel.ticket_amount(dr#>>'{allocations,0,amount}')<>total THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
  owed:=due;
  FOR leg IN SELECT value FROM jsonb_array_elements(dr->'payments') LOOP
   amt:=travel.ticket_amount(leg->>'amount');slice:=least(owed,amt);owed:=owed-slice;
   IF slice>0 THEN covered:=covered||jsonb_build_array(leg||jsonb_build_object('amount',slice::numeric(20,4)::text)); END IF;
   IF amt>slice THEN extra:=extra||jsonb_build_array(leg||jsonb_build_object('amount',(amt-slice)::numeric(20,4)::text)); END IF;
  END LOOP;
  dr:=jsonb_set(dr||jsonb_build_object('payments',covered),'{allocations,0,amount}',to_jsonb(due::numeric(20,4)::text));
  result:=travel.ticketing_write(sub,aal,corr,'create',NULL,jsonb_build_object('operationId',accounting.journal_uuid_v7(),'postVoucher',true,'draft',dr));
  owner_data:=jsonb_build_object('branchId',b,'partyId',k);
  part:=finance.credit_event(sub,aal,corr,owner_data||jsonb_build_object('operationId',op,'action','advance','payments',extra,
   'reason','Excess receipt payment','itemId',sale,'receiptId',result->>'id'));
  fx:=fx||jsonb_build_array(part);
  IF args?'extraItem' OR args?'extraAmount' THEN
   extra_sum:=travel.ticket_amount(args->>'extraAmount');
   IF extra_sum>total-due THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
   part:=finance.credit_event(sub,aal,corr,owner_data||jsonb_build_object('operationId',accounting.journal_uuid_v7(),'action','apply','itemId',args->>'extraItem','amount',args->>'extraAmount'));
   fx:=fx||jsonb_build_array(part);
  END IF;
  IF args?'payout' THEN
   IF extra_sum+(SELECT sum(travel.ticket_amount(x->>'amount')) FROM jsonb_array_elements(args#>'{payout,rows}') x)>total-due THEN
    RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
   PERFORM finance.credit_event(sub,aal,corr,(args->'payout')||owner_data||jsonb_build_object('operationId',accounting.journal_uuid_v7(),'action','request'));
  END IF;
  result:=result||jsonb_build_object('effects',fx);
 ELSE
  result:=finance.credit_event(sub,aal,corr,args);
 END IF;
 INSERT INTO finance.credit_operations VALUES(t,c,a,op,digest,result-ARRAY['receipt','command','effects']);
 RETURN result;
END $$;

-- Expose offsets to the canonical open-item and as-of views, without creating a
-- second cash receipt. Keep original sale as document identity on applications.
DO $views$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['current_ticket_allocations','dated_ticket_allocations'] LOOP
  EXECUTE format('CREATE OR REPLACE VIEW finance.%I WITH(security_invoker=true) AS %s UNION ALL
    SELECT id,tenant_id,company_id,item_id,item_id,day,amount FROM finance.party_credits WHERE kind=''apply''',rel,
    rtrim(pg_get_viewdef(('finance.'||rel)::regclass),E'; \n\r'));
 END LOOP;
END $views$;
CREATE TRIGGER follow_credit AFTER INSERT ON finance.party_credits FOR EACH ROW WHEN(NEW.kind='apply') EXECUTE FUNCTION business.refresh_collection_task();

SELECT pg_temp.credit_replace('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
 $a$IF action_name='party-transfer' THEN$a$,
 $b$IF action_name='party-credit' THEN
    IF prior.id IS NOT NULL THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
    RETURN finance.credit_command(subject,aal,correlation,input);
 END IF;
 IF action_name='party-transfer' THEN$b$);
SELECT pg_temp.credit_replace('travel.ticketing_write(text,text,text,text,uuid,jsonb)',
 $a$'receipt',receipt,'command',CASE WHEN receipt IS NOT NULL THEN command END$a$,
 $b$'receipt',receipt,'command',CASE WHEN receipt IS NOT NULL THEN command END,
    'effects',CASE WHEN input?'applyCredit' AND record_receipt AND w.kind='sale' AND w.status='posted'
      THEN jsonb_build_array(finance.credit_event(subject,aal,correlation,jsonb_build_object(
       'action','apply','operationId',op,'partyId',w.customer_id,'itemId',w.id,'amount',input->>'applyCredit',
       'branchId',command->>'branchId'))) END$b$);
SELECT pg_temp.credit_replace('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)',
 $a$SELECT * INTO event FROM audit.ticketing_events e$a$,
 $b$SELECT z.result INTO metadata FROM finance.credit_operations z WHERE (z.tenant_id,z.company_id,z.actor,z.op)=(t,c,platform.current_actor_id(),requested);
 IF FOUND THEN RETURN metadata||jsonb_build_object('outcome','committed'); END IF;
 SELECT * INTO event FROM audit.ticketing_events e$b$);
-- A collection credit cannot silently follow a subsequently reassigned customer.
CREATE FUNCTION finance.protect_credit_buyer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.item_id)=(NEW.tenant_id,NEW.company_id,NEW.document_id) AND e.kind='apply')
 THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER credit_buyer BEFORE INSERT ON travel.receipt_edits FOR EACH ROW WHEN (NEW.financial_change->>'kind'='buyer') EXECUTE FUNCTION finance.protect_credit_buyer();

CREATE FUNCTION finance.credit_register(sub text) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();a uuid:=platform.current_actor_id();d date;ccy text;
 allowed uuid[]; manage boolean;pay boolean; answer jsonb;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR platform.current_scope_level()<>'company' OR
  NOT accounting.workflow_actor_has(t,c,a,sub,'accounting.ledger.read') THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';END IF;
 SELECT (clock_timestamp() AT TIME ZONE timezone)::date,base_currency INTO STRICT d,ccy FROM platform.companies WHERE (tenant_id,id)=(t,c);
 SELECT array_agg(id) INTO allowed FROM platform.branches WHERE (tenant_id,company_id,status)=(t,c,'active')
 AND (platform.operating_branch() IS NULL OR id=platform.operating_branch())
 AND (platform.staff_branch_ids() IS NULL OR id=ANY(platform.staff_branch_ids()));
 manage:=finance.credit_owner(sub,d,false) IS NOT NULL;
 pay:=finance.credit_owner(sub,d,true) IS NOT NULL;
 IF NOT manage AND NOT accounting.workflow_actor_has(t,c,a,sub,'accounting.journal.approve')
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';END IF;
 WITH latest AS MATERIALIZED (
  SELECT DISTINCT ON (request_id) * FROM finance.party_credits WHERE (tenant_id,company_id)=(t,c) AND branch_id=ANY(allowed)
   AND request_id IS NOT NULL ORDER BY request_id,version DESC
 ), visible AS MATERIALIZED (
  SELECT e.*,coalesce(e.kind='request' AND l.kind IN ('request','approve'),false) AS waiting,
   l.version AS step,coalesce(e.kind='request' AND l.kind IN ('request','approve') AND e.day=d AND finance.credit_reviewer(sub,e,l.version-1),false) AS can_review
   FROM finance.party_credits e LEFT JOIN latest l USING(request_id)
   WHERE (e.tenant_id,e.company_id)=(t,c) AND e.branch_id=ANY(allowed)
 ), ready AS (
  SELECT m.purpose FROM accounting.control_account_mappings m JOIN accounting.accounts ac ON ac.id=m.account_id
   WHERE (m.tenant_id,m.company_id,m.scope_qualifier,m.status)=(t,c,'default','active') AND ac.is_control_account AND ac.is_posting_account AND ac.status='active' AND ac.classification='liability'
 ), outstanding AS (
  SELECT i.id,i.party_id,j.branch_id,s.document_number,travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date) due
   FROM finance.current_ticket_open_items i JOIN travel.ticket_documents s ON i.id=s.id JOIN accounting.journal_entries j ON j.id=s.journal_id
   WHERE manage AND (i.tenant_id,i.company_id,i.kind)=(t,c,'receivable') AND i.accounting_date<=d AND j.branch_id=ANY(allowed) AND travel.ticket_obligation_allowed(s,a,sub,'travel.ticketing.collect_company_items')
 )
 SELECT jsonb_build_object('today',d,'canManage',manage,'canPay',pay,
  'customerReady',EXISTS(SELECT FROM ready WHERE purpose='customer_advances'),'agentReady',EXISTS(SELECT FROM ready WHERE purpose='agent_wallet_liabilities'),
  'parties',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'kind',p.kind,'name',p.name,'code',p.code) ORDER BY p.name)
   FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id)=(t,c) AND p.kind IN ('agent','direct') AND
   ((manage AND p.active) OR EXISTS(SELECT FROM visible e WHERE (manage OR e.can_review) AND e.party_id=p.id))),'[]'),
  'branches',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name) FROM platform.branches WHERE id=ANY(allowed)),'[]'),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.code||' · '||x.name,'method',m.method) ORDER BY x.code)
   FROM config.ticketing_cash_accounts m JOIN accounting.accounts x ON x.id=m.account_id WHERE manage AND (m.tenant_id,m.company_id)=(t,c)
   AND m.effective_from<=d AND travel.ticket_receiving_method(x,ccy)=m.method AND (x.effective_to IS NULL OR x.effective_to>=d)),'[]'),
  'open',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'number',document_number,'partyId',party_id,'branchId',branch_id,'due',due::text) ORDER BY document_number)
   FROM outstanding WHERE due>0),'[]'),
  'balances',coalesce((SELECT jsonb_agg(jsonb_build_object('partyId',party_id,'branchId',branch_id,'held',held::text,'available',available::text,'pending',pending::text,'since',since) ORDER BY since)
   FROM finance.credit_positions WHERE manage AND (tenant_id,company_id)=(t,c) AND branch_id=ANY(allowed) AND held>0),'[]'),
  'events',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'partyId',e.party_id,'branchId',e.branch_id,'amount',e.amount::text,
    'kind',e.kind,'reason',e.reason,'day',e.day,'staff',coalesce(u.name,'Former staff'),'journal',j.journal_number,'receipt',s.document_number,
    'source',e.item_id,'requestId',e.request_id,'version',coalesce(e.step,e.version),'canReview',e.can_review,'waiting',e.waiting,
    'canExecute',coalesce(e.waiting AND pay AND e.actor=a AND e.day=d AND e.step>(e.routing->>'needed')::int,false),
    'canWithdraw',e.waiting AND e.actor=a,
    'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('method',l->>'method','reference',l->>'reference','amount',l->>'amount','account',x.code||' · '||x.name))
      FROM jsonb_array_elements(e.legs) l JOIN accounting.accounts x ON x.id=(l->>'accountId')::uuid),'[]')) ORDER BY e.recorded_at DESC)
   FROM visible e LEFT JOIN business.calendar_staff(t,c,a) u ON u.id=e.actor LEFT JOIN accounting.journal_entries j ON j.id=e.journal_id
   LEFT JOIN travel.ticket_documents s ON s.id=e.item_id WHERE manage OR e.can_review),'[]')) INTO answer;
 RETURN answer;
END $$;
SELECT pg_temp.credit_replace('travel.ticketing_read(text,text,text,uuid,jsonb)',
 $a$IF view_name='party-transfers' THEN$a$,$b$IF view_name='credits' THEN
   PERFORM set_config('app.journal_gateway','on',true);
   RETURN finance.credit_register(subject);
 END IF;
 IF view_name='party-transfers' THEN$b$);
SELECT pg_temp.credit_replace('business.calendar_access(text,text,jsonb)',
 $a$IF action='save' AND EXISTS$a$,
 $b$IF action='save' AND EXISTS(SELECT FROM finance.party_credits e WHERE (e.tenant_id,e.company_id,e.id,e.kind)=(t,c,(args->>'id')::uuid,'request')) THEN RETURN jsonb_build_object('error','CALENDAR_CHANGED');END IF;
 IF action='save' AND EXISTS$b$);
SELECT pg_temp.credit_replace('business.calendar_access(text,text,jsonb)',
 $a$CASE WHEN h.area IS NULL THEN x$a$,
 $b$CASE WHEN EXISTS(SELECT FROM finance.party_credits pc WHERE (pc.tenant_id,pc.company_id,pc.id,pc.kind)=(t,c,(x->>'id')::uuid,'request'))
 THEN x||jsonb_build_object('controlArea','credits') WHEN h.area IS NULL THEN x$b$);
SELECT pg_temp.credit_replace('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)',
 $a$'id',v.id,'reference',v.document_number,'date',a.accounting_date$a$,
 $b$'id',v.id,'reference',CASE WHEN v.id=a.item_id THEN 'Credit applied' ELSE v.document_number END,'date',a.accounting_date$b$);
REVOKE ALL ON FUNCTION finance.credit_owner(text,date,boolean),finance.credit_reviewer(text,finance.party_credits,int),
 finance.credit_authority(text,jsonb,accounting.posting_authorizations),finance.credit_event(text,text,text,jsonb),
 finance.credit_command(text,text,text,jsonb),finance.credit_register(text),finance.protect_credit_buyer() FROM PUBLIC,erp_app_runtime;
