-- Local MY and BD receipt services. Retain one document, immutable issuance evidence,
-- existing allocations and the established single-effect receipt adjustment gateway.
BEGIN;
ALTER TABLE travel.receipt_edits ADD COLUMN ticket_service jsonb;
CREATE UNIQUE INDEX receipt_service_reference ON travel.receipt_edits
 (tenant_id,company_id,upper(ticket_service->>'reference')) WHERE ticket_service->>'kind'='ancillary';
CREATE UNIQUE INDEX receipt_replacement_number ON travel.receipt_edits
 (tenant_id,company_id,(ticket_service->>'issuer'),(ticket_service->>'linkedTicket')) WHERE ticket_service->>'kind'='reissue';

CREATE FUNCTION travel.ticket_service_policy(w travel.ticket_documents,subject text,day date) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
  t uuid:=w.tenant_id; c uuid:=w.company_id; rule jsonb; orig jsonb; policy uuid;
BEGIN
  IF NOT travel.receipt_edit_allowed(w,subject)
    OR NOT EXISTS (SELECT 1 FROM config.local_receipt_corrections l
      WHERE (l.tenant_id,l.company_id,l.db_name)=(t,c,current_database()))
    OR EXISTS (SELECT 1 FROM integration.sabre_sale_claims s WHERE (s.tenant_id,s.company_id,s.sale_id)=(t,c,w.id))
    OR EXISTS (SELECT 1 FROM integration.sabre_iur_files s WHERE (s.tenant_id,s.company_id,s.sale_id)=(t,c,w.id))
    OR day IS NULL OR day<w.accounting_date OR day IS DISTINCT FROM (SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date
       FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c))
    OR accounting.workflow_actor_has(t,c,w.prepared_by,subject,'accounting.journal.post') IS NOT TRUE
    OR EXISTS (SELECT 1 FROM travel.ticket_documents v WHERE (v.tenant_id,v.company_id,v.plan_sale_id)=(t,c,w.id)
      AND v.status NOT IN ('posted','cancelled'))
  THEN RETURN NULL; END IF;
  SELECT r.draft INTO STRICT orig FROM travel.ticket_revisions r WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  BEGIN
    rule:=accounting.confirmed_sale_policy(t,c,w.prepared_by,subject,orig||jsonb_build_object('accountingDate',day,'businessDate',day));
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN RETURN NULL;
  END;
  policy:=(rule->>'policyId')::uuid;
  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS (
    SELECT 1 FROM accounting.journal_entries j
    JOIN accounting.posting_authorizations a ON (a.tenant_id,a.company_id,a.id)=(t,c,w.authorization_id)
    JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,j.branch_id)
    WHERE (j.tenant_id,j.company_id,j.id)=(t,c,w.journal_id)
      AND j.policy_version_id=policy AND j.authorization_id=a.id AND a.ticket_sale_policy_id=policy
      AND a.evidence_ref='ticket-sale-policy:'||(rule->>'reference')
      AND j.branch_id::text=orig->>'branchId' AND b.status='active'
      AND (platform.operating_branch() IS NULL OR platform.operating_branch()=j.branch_id)) THEN RETURN NULL; END IF;
  RETURN policy;
END $$;


-- Preserve the correction checks. A service has a distinct signed operation key
-- and must pass the company-local posting day and active sale policy instead.
DO $migration$
DECLARE def text; old_def text;
BEGIN
  old_def:=pg_get_functiondef('accounting.assert_confirmed_sale_authority(text,jsonb,accounting.posting_authorizations)'::regprocedure);
  def:=replace(old_def,$a$OR travel.receipt_adjustment_policy(w,subject) IS DISTINCT FROM a.ticket_sale_policy_id$a$,
   $b$OR (CASE WHEN command->>'idempotencyKey'='ticket-service:'||(command->>'sourceEventId')
          THEN travel.ticket_service_policy(w,subject,(command->>'accountingDate')::date)
          ELSE travel.receipt_adjustment_policy(w,subject) END) IS DISTINCT FROM a.ticket_sale_policy_id$b$);
  IF def=old_def THEN RAISE EXCEPTION 'Missing adjustment policy gate'; END IF;
  old_def:=def;
  def:=replace(def,$a$OR command->>'accountingDate' IS DISTINCT FROM w.accounting_date::text$a$,
    $b$OR (command->>'idempotencyKey'='receipt-adjustment:'||(command->>'sourceEventId')
           AND command->>'accountingDate' IS DISTINCT FROM w.accounting_date::text)$b$);
  IF def=old_def THEN RAISE EXCEPTION 'Missing adjustment day gate'; END IF;
  old_def:=def;
  def:=replace(def,$a$OR command->>'idempotencyKey' IS DISTINCT FROM 'receipt-adjustment:'||(command->>'sourceEventId')$a$,
   $b$OR (command->>'idempotencyKey' IS DISTINCT FROM 'receipt-adjustment:'||(command->>'sourceEventId')
           AND command->>'idempotencyKey' IS DISTINCT FROM 'ticket-service:'||(command->>'sourceEventId'))$b$);
  IF def=old_def THEN RAISE EXCEPTION 'Missing adjustment key gate'; END IF;
  EXECUTE def;
END $migration$;

CREATE FUNCTION travel.post_ticket_service(subject text,aal text,correlation text,requested uuid,input jsonb,
  fingerprint text,replayed boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  w travel.ticket_documents%ROWTYPE;
  e travel.receipt_edits%ROWTYPE;
  op uuid := (input->>'operationId')::uuid;
  prev jsonb;
  nxt jsonb;
  old_name text;
  why text; ver integer;
  change jsonb:=input->'change'; day date:=(change->>'changeDate')::date;
  idx integer; line jsonb; issuer_code text; linked text:=change->>'linkedTicket';
  penalty numeric; fee numeric; tax numeric:=0;
  sale_delta numeric; cost_delta numeric; new_sell numeric; new_cost numeric; plan_paid numeric:=0;
  policy uuid; settings jsonb; ar finance.ticket_open_items%ROWTYPE; ap finance.ticket_open_items%ROWTYPE;
  buyer travel.ticket_parties%ROWTYPE; original accounting.journal_entries%ROWTYPE;
  entries jsonb:='[]'; calc record; cmd jsonb; proof uuid; result jsonb; issued timestamptz; request_digest text;
  fields jsonb;
  editor_name text;
  prior_plan jsonb; edit_id uuid:=accounting.journal_uuid_v7();
  common text[]:=ARRAY['kind','originalTicket','changeDate','agencyFee','note'];
BEGIN
  SELECT * INTO w FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,requested) FOR UPDATE;
  IF NOT FOUND OR w.prepared_by IS DISTINCT FROM actor OR w.prepared_subject IS DISTINCT FROM subject
     OR NOT travel.ticket_visible(w,subject) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF replayed THEN
    SELECT * INTO STRICT e FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id,x.editor_id,x.operation_id)=(t,c,w.id,actor,op);
    RETURN jsonb_build_object('id',w.id,'journalId',coalesce(e.journal_id,w.journal_id));
  END IF;
  SELECT * INTO e FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id)=(t,c,w.id)
    ORDER BY x.version DESC LIMIT 1;
  ver:=coalesce(e.version,w.version);
  IF ver IS DISTINCT FROM (input->>'expectedVersion')::int THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(e.draft,r.draft),coalesce(e.customer_name,p.name) INTO STRICT prev,old_name
    FROM travel.ticket_revisions r JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  SELECT r.collection_plan INTO prior_plan FROM travel.current_ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  policy:=travel.ticket_service_policy(w,subject,day);
  IF policy IS NULL THEN RAISE EXCEPTION 'TICKET_SERVICE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  IF input->'postChange' IS DISTINCT FROM 'true'::jsonb OR input-ARRAY['operationId','expectedVersion','postChange','change']<>'{}'::jsonb
     OR coalesce(length(change->>'note'),0)>240 OR change->>'changeDate' IS DISTINCT FROM day::text
     OR coalesce(change->>'originalTicket','') !~ '^[0-9]{8,18}$'
     OR (SELECT count(*) FROM jsonb_array_elements(prev->'lines') a WHERE a->>'ticketNumber'=change->>'originalTicket')<>1
  THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
  SELECT ord-1,x INTO STRICT idx,line FROM jsonb_array_elements(prev->'lines') WITH ORDINALITY l(x,ord)
    WHERE x->>'ticketNumber'=change->>'originalTicket';
  issuer_code:=line->>'issuer'; nxt:=prev;
  fee:=travel.ticket_amount(change->>'agencyFee',true);
  IF change->>'kind'='ancillary' THEN
    IF change-common-ARRAY['service','reference','cost','sell']<>'{}'::jsonb
       OR coalesce(change->>'service','') NOT IN ('Baggage','Seat','Meal','Lounge','Other')
       OR coalesce(length(btrim(change->>'reference')),0) NOT BETWEEN 1 AND 80
    THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
    change:=change||jsonb_build_object('reference',btrim(change->>'reference'));
    IF EXISTS (SELECT 1 FROM travel.receipt_edits a WHERE (a.tenant_id,a.company_id)=(t,c)
        AND a.ticket_service->>'kind'='ancillary' AND upper(a.ticket_service->>'reference')=upper(change->>'reference'))
    THEN RAISE EXCEPTION 'TICKET_SERVICE_DUPLICATE' USING ERRCODE='23505'; END IF;
    cost_delta:=travel.ticket_amount(change->>'cost',true);
    sale_delta:=travel.ticket_amount(change->>'sell',true)+fee;
    IF cost_delta=0 AND sale_delta=0 THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
    why:='Ancillary · '||(change->>'service')||' · '||(change->>'reference');
  ELSIF change->>'kind'='reissue' THEN
    IF change-common-ARRAY['linkedTicket','pnr','travelDate','fareDifference','taxDifference','airlinePenalty','penaltyBearer']<>'{}'::jsonb
       OR coalesce(linked,'') !~ '^[0-9]{8,13}$' OR coalesce(change->>'penaltyBearer','') NOT IN ('customer','agency')
       OR coalesce(change->>'pnr','') !~ '^[A-Z0-9]{1,6}$'
       OR (change->>'travelDate')::date IS NULL OR ((change->>'travelDate')::date)::text<>change->>'travelDate'
    THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
    IF EXISTS (SELECT FROM travel.issued_ticket_occurrences o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=(t,c,issuer_code,linked))
       OR EXISTS (SELECT FROM travel.current_issued_tickets o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=(t,c,issuer_code,linked))
       OR EXISTS (SELECT FROM travel.receipt_edits a WHERE (a.tenant_id,a.company_id)=(t,c) AND a.ticket_service->>'issuer'=issuer_code
           AND linked IN (a.ticket_service->>'linkedTicket',a.ticket_service->>'originalTicket'))
    THEN RAISE EXCEPTION 'TICKET_SERVICE_DUPLICATE' USING ERRCODE='23505'; END IF;
    penalty:=travel.ticket_amount(change->>'airlinePenalty',true);
    tax:=travel.ticket_amount(change->>'taxDifference',true);
    cost_delta:=travel.ticket_amount(change->>'fareDifference',true)+tax+penalty;
    sale_delta:=cost_delta+fee-CASE WHEN change->>'penaltyBearer'='agency' THEN penalty ELSE 0 END;
    why:='Reissue · '||(change->>'originalTicket')||' → '||linked;
    line:=line||jsonb_build_object('ticketNumber',linked);
    -- On group receipts the revised itinerary belongs only to this ticket.
    IF jsonb_array_length(prev->'lines')=1 THEN
      nxt:=nxt||jsonb_build_object('pnr',change->>'pnr','travelDate',change->>'travelDate');
    END IF;
  ELSE RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
  line:=line||jsonb_build_object('sell',(travel.ticket_amount(line->>'sell')+sale_delta)::text,
       'cost',(travel.ticket_amount(line->>'cost')+cost_delta)::text,
       'supplierTax',(travel.ticket_amount(coalesce(line->>'supplierTax','0'),true)+tax)::text);
  nxt:=jsonb_set(nxt,ARRAY['lines',idx::text],line);
  change:=change||jsonb_build_object('lineIndex',idx,'issuer',issuer_code,'sellDelta',sale_delta::text,'costDelta',cost_delta::text);
  fields:=jsonb_build_array(jsonb_build_object('label',initcap(change->>'kind')||' · '||day,
     'before',change->>'originalTicket','after',coalesce(linked,change->>'reference')))
     ||travel.receipt_diff(old_name,old_name,prev,nxt);
  SELECT nullif(btrim(identity->'user'->>'displayName'),'') INTO editor_name
    FROM platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text;
  IF editor_name IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT original FROM accounting.journal_entries WHERE (tenant_id,company_id,id)=(t,c,w.journal_id);
  SELECT policy_payload->'ticketingV1' INTO STRICT settings FROM config.accounting_policy_versions
    WHERE (tenant_id,company_id,id)=(t,c,policy) AND status='approved' FOR SHARE;
  SELECT * INTO STRICT buyer FROM travel.ticket_parties WHERE (tenant_id,company_id,id)=(t,c,w.customer_id) FOR UPDATE;
  SELECT * INTO STRICT ar FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.id) FOR UPDATE;
  SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.payable_item_id) FOR UPDATE;
  IF settings->>'recognition' IS DISTINCT FROM 'principal_gross' OR settings->>'taxTreatment' IS DISTINCT FROM 'supplier_document_inclusive'
    OR NOT buyer.active OR ar.party_id<>w.customer_id OR ap.document_id<>w.id
    OR NOT EXISTS(SELECT 1 FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,w.journal_id)
        AND l.account_id=(settings->>'revenueAccountId')::uuid AND l.base_credit=w.amount)
    OR NOT EXISTS(SELECT 1 FROM accounting.journal_lines l WHERE (l.tenant_id,l.company_id,l.journal_id)=(t,c,w.journal_id)
        AND l.account_id=(settings->>'costAccountId')::uuid AND l.base_debit=w.supplier_amount)
    OR NOT EXISTS (SELECT 1 FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.purpose,m.account_id)=(t,c,ar.purpose,ar.control_account_id) AND m.scope_qualifier='default' AND m.status='active')
    OR NOT EXISTS (SELECT 1 FROM accounting.control_account_mappings m WHERE (m.tenant_id,m.company_id,m.purpose,m.account_id)=(t,c,ap.purpose,ap.control_account_id) AND m.scope_qualifier='default' AND m.status='active')
  THEN RAISE EXCEPTION 'TICKET_CONTROL_REMEDIATION_REQUIRED' USING ERRCODE='23514'; END IF;

  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO new_sell,new_cost
    FROM jsonb_array_elements(nxt->'lines') x;
  IF greatest(new_sell,new_cost)>=1e16 OR NOT EXISTS(SELECT 1 FROM travel.current_tickets() s
     WHERE (s.tenant_id,s.company_id,s.id,s.amount,s.supplier_amount)=(t,c,w.id,new_sell-sale_delta,new_cost-cost_delta))
  THEN RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514'; END IF;
  IF buyer.credit_limit IS NOT NULL AND sale_delta>0 AND
    sale_delta+(SELECT coalesce(sum(travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date)),0)
     FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,buyer.id)
       AND i.kind='receivable')>buyer.credit_limit
  THEN RAISE EXCEPTION 'TICKET_CREDIT_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
  IF prior_plan IS NOT NULL THEN
    SELECT sum(travel.ticket_amount(x->>'amount')) INTO plan_paid FROM jsonb_array_elements(prior_plan->'payments') x;
  END IF;
  IF sale_delta>0 THEN
    entries:=jsonb_build_array(
      travel.ticket_line('debit',w.currency,sale_delta,'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',ar.id),
      travel.ticket_line('credit',w.currency,sale_delta,'income',jsonb_build_object('kind','account','accountId',settings->>'revenueAccountId')));
  END IF;
  IF cost_delta>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line('debit',w.currency,cost_delta,'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line('credit',w.currency,cost_delta,'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;
  PERFORM set_config('app.verified_aal',aal,true);
  IF jsonb_array_length(entries)>0 THEN
    cmd:=jsonb_build_object('kind','post','sourceModule','travel_ticketing','sourceDocumentType','receipt_adjustment',
      'sourceDocumentId',w.id,'sourceEventId',edit_id,'sourceEventVersion',ver+1,'branchId',original.branch_id,
      'businessDate',day,'accountingDate',day,'description',initcap(change->>'kind')||' '||w.document_number,
      'causationId',w.journal_id,'idempotencyKey','ticket-service:'||edit_id,'lines',entries);
    SELECT * INTO STRICT calc FROM accounting.review_journal_effect(cmd);
    IF calc.issue IS NOT NULL THEN RAISE EXCEPTION '%',calc.issue USING ERRCODE='23514'; END IF;
    IF calc.effect->>'policyVersionId' IS DISTINCT FROM policy::text THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514';
    END IF;
    issued:=clock_timestamp(); proof:=accounting.journal_uuid_v7(); request_digest:=accounting.journal_request_hash(cmd);
    INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,executor_id,
      ticket_sale_policy_id,evidence_ref,request_hash,effect_hash,approved_at,expires_at)
    VALUES(proof,t,c,w.prepared_by,w.prepared_by,policy,'ticket-adjustment-policy:'||
      accounting.journal_effect_digest(jsonb_build_array(w.id,w.journal_id,policy,request_digest,calc.effect_hash)),
      request_digest,calc.effect_hash,issued,issued+interval '1 minute');
    cmd:=cmd||jsonb_build_object('approvalId',proof);
    result:=accounting.post_journal(subject,correlation,cmd);
    IF result->>'journalId' IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514'; END IF;
  END IF;

  INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,
    reason,previous_draft,draft,previous_name,customer_name,fields,previous_plan,collection_plan,sale_amount,supplier_amount,collection_amount,journal_id,ticket_service)
  VALUES(edit_id,t,c,w.id,w.revision,ver+1,op,actor,editor_name,why,prev,nxt,old_name,old_name,fields,
    prior_plan,prior_plan,new_sell,new_cost,plan_paid,(result->>'journalId')::uuid,change);
  INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
    VALUES(accounting.journal_uuid_v7(),t,c,w.id,actor,'post-change',correlation,op,fingerprint,
      jsonb_strip_nulls(jsonb_build_object('kind',change->>'kind','version',ver+1,'adjustment',result->>'journalId')));
  PERFORM travel.ticket_bump(t,c);
  RETURN jsonb_strip_nulls(jsonb_build_object('id',w.id,'journalId',coalesce((result->>'journalId')::uuid,w.journal_id),
    'command',cmd,'receipt',result));
END $$;
REVOKE ALL ON FUNCTION travel.post_ticket_service(text,text,text,uuid,jsonb,text,boolean),
 travel.ticket_service_policy(travel.ticket_documents,text,date) FROM PUBLIC,erp_app_runtime;

-- Restrict the new command to the existing authenticated gateway and its operation lock.
DO $migration$
DECLARE def text; orig text;
BEGIN
  orig:=pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
  def:=replace(orig,$a$IF action_name='correct-receipt' THEN$a$,
  $b$IF action_name='post-change' THEN
    RETURN travel.post_ticket_service(subject,aal,correlation,requested,input,fingerprint,prior.id IS NOT NULL);
  END IF;
  IF action_name='correct-receipt' THEN$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected ticket gateway'; END IF;
  EXECUTE def;

  orig:=pg_get_functiondef('travel.receipt_edit_info(travel.ticket_documents,text)'::regprocedure);
  def:=replace(orig,$a$'canAdjustAmounts',policy IS NOT NULL$a$,$b$'canPostChange',
    travel.ticket_service_policy(w,subject,(SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date
       FROM platform.companies co WHERE (co.tenant_id,co.id)=(w.tenant_id,w.company_id))) IS NOT NULL,
    'canAdjustAmounts',policy IS NOT NULL AND NOT EXISTS(SELECT FROM travel.receipt_edits e
        WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id) AND e.ticket_service IS NOT NULL)$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt capabilities'; END IF;
  orig:=def;
  def:=replace(orig,$a$'journalId',e.journal_id,'fields'$a$,$b$'journalId',e.journal_id,'service',e.ticket_service,'fields'$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt history'; END IF;
  EXECUTE def;

  orig:=pg_get_functiondef('travel.correct_receipt(text,text,text,uuid,jsonb,text,boolean)'::regprocedure);
  def:=replace(orig,$a$  fields:=travel.receipt_diff$a$,$b$
  IF EXISTS (SELECT FROM travel.receipt_edits a WHERE (a.tenant_id,a.company_id,a.document_id)=(t,c,w.id)
       AND a.ticket_service IS NOT NULL) AND EXISTS (
     SELECT FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(x,n)
     CROSS JOIN LATERAL (SELECT prev->'lines'->(n::int-1) y) old_line
     WHERE (x->>'issuer',x->>'ticketNumber',(x->>'sell')::numeric,(x->>'cost')::numeric,(x->>'supplierTax')::numeric)
       IS DISTINCT FROM (y->>'issuer',y->>'ticketNumber',(y->>'sell')::numeric,(y->>'cost')::numeric,(y->>'supplierTax')::numeric))
  THEN RAISE EXCEPTION 'TICKET_SERVICE_LOCKED' USING ERRCODE='23514'; END IF;
  fields:=travel.receipt_diff$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt editor'; END IF;
  EXECUTE def;
END $migration$;

-- Remember intermediate reissues even after another exchange. An existing number
-- may stay on its line during a contact-only correction, but cannot move elsewhere.
CREATE FUNCTION travel.check_service_numbers() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT FROM jsonb_array_elements(NEW.draft->'lines') WITH ORDINALITY l(x,n)
      JOIN travel.receipt_edits a ON (a.tenant_id,a.company_id)=(NEW.tenant_id,NEW.company_id)
       AND a.ticket_service->>'kind'='reissue' AND a.ticket_service->>'issuer'=x->>'issuer'
       AND x->>'ticketNumber' IN (a.ticket_service->>'linkedTicket',a.ticket_service->>'originalTicket')
       WHERE (NEW.previous_draft->'lines'->(n::int-1)->>'ticketNumber',NEW.previous_draft->'lines'->(n::int-1)->>'issuer')
          IS DISTINCT FROM (x->>'ticketNumber',x->>'issuer'))
  THEN RAISE EXCEPTION 'TICKET_SERVICE_DUPLICATE' USING ERRCODE='23505'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION travel.check_service_numbers() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER check_service_numbers BEFORE INSERT ON travel.receipt_edits FOR EACH ROW EXECUTE FUNCTION travel.check_service_numbers();

CREATE OR REPLACE FUNCTION travel.guard_corrected_ticket() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id)=(NEW.tenant_id,NEW.company_id)) AND
    (EXISTS (SELECT FROM travel.current_issued_tickets o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
     (NEW.tenant_id,NEW.company_id,NEW.issuer,NEW.ticket_number) AND o.document_id<>NEW.document_id)
     OR EXISTS (SELECT FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id)=(NEW.tenant_id,NEW.company_id)
       AND e.ticket_service->>'kind'='reissue' AND e.ticket_service->>'issuer'=NEW.issuer
       AND NEW.ticket_number IN (e.ticket_service->>'linkedTicket',e.ticket_service->>'originalTicket'))) THEN
    RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE VIEW travel.receipt_services WITH (security_invoker=true) AS
 SELECT tenant_id,company_id,document_id,id,(ticket_service->>'changeDate')::date AS day,
    (ticket_service->>'lineIndex')::int AS line_index, (ticket_service->>'sellDelta')::numeric AS sell,
    (ticket_service->>'costDelta')::numeric AS cost,ticket_service->>'kind' AS kind
 FROM travel.receipt_edits WHERE ticket_service IS NOT NULL;
REVOKE ALL ON travel.receipt_services FROM PUBLIC,erp_app_runtime;

-- A service takes effect on its own posting day. Historical statements and sales
-- must not move the charge back to the original ticket's accounting period.
DO $migration$
DECLARE def text; orig text;
BEGIN
  orig:=pg_get_functiondef('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)'::regprocedure);
  def:=replace(orig,$a$IF event.action='post' AND$a$,$b$IF event.action IN ('post','post-change') AND$b$);
  def:=replace(def,$a$'journalId',(SELECT d.journal_id FROM travel.current_tickets() d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,event.document_id))$a$,
   $b$'journalId',CASE WHEN event.action='post-change' THEN event.review->>'adjustment'
    ELSE (SELECT d.journal_id::text FROM travel.current_tickets() d WHERE (d.tenant_id,d.company_id,d.id)=(t,c,event.document_id)) END$b$);
  IF strpos(def,'event.review->>''adjustment''')=0 THEN RAISE EXCEPTION 'Unexpected operation lookup'; END IF;
  EXECUTE def;

  -- Prevent paying or collecting today's change on a date before it was posted.
  orig:=pg_get_functiondef('travel.ticket_supplier_capacity(uuid,uuid,uuid,numeric,date)'::regprocedure);
  def:=replace(orig,'face-max(settled)', $b$face-max(settled+coalesce((
     SELECT sum(e.cost) FROM travel.receipt_services e JOIN finance.ticket_open_items i
       ON (i.tenant_id,i.company_id,i.document_id)=(t,c,e.document_id)
     WHERE (e.tenant_id,e.company_id,i.id)=(t,c,item) AND e.day>closing.day),0))$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected payable capacity'; END IF;
  EXECUTE def;
  orig:=pg_get_functiondef('travel.ticket_prepare(travel.ticket_documents,jsonb)'::regprocedure);
  def:=replace(orig,$a$row_amount>travel.ticket_remaining(t,c,item.id,item.amount,'infinity'::date)$a$,
      $b$row_amount>least(travel.ticket_remaining(t,c,item.id,item.amount,'infinity'::date),
           travel.ticket_remaining(t,c,item.id,item.amount,record_day))$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt allocations'; END IF;
  EXECUTE def;

  orig:=pg_get_functiondef('travel.ticket_open_balances(uuid,uuid,date)'::regprocedure);
  def:=replace(orig,'SELECT item_id,amount FROM finance.current_ticket_allocations',
    $b$SELECT i.id AS item_id,CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END AS amount
      FROM travel.receipt_services e JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.document_id)=(t,c,e.document_id)
      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.day>as_of
      UNION ALL SELECT item_id,amount FROM finance.current_ticket_allocations$b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected open balances'; END IF;
  EXECUTE def;

  orig:=pg_get_functiondef('travel.ticket_remaining(uuid,uuid,uuid,numeric,date)'::regprocedure);
  def:=replace(orig,'SELECT original - coalesce(', $b$SELECT original -
    coalesce((SELECT sum(CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)
      FROM finance.ticket_open_items i JOIN travel.receipt_services e ON (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)
      WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND e.day>as_of),0) - coalesce($b$);
  IF def=orig THEN RAISE EXCEPTION 'Unexpected ticket balance'; END IF;
  EXECUTE def;

  orig:=replace(pg_get_functiondef('travel.ticket_statement(uuid,uuid,uuid,date,date,date,jsonb)'::regprocedure),chr(13),'');
  def:=replace(orig,'THEN i.amount ELSE 0 END AS debit','THEN i.amount-coalesce(ex.sell,0) ELSE 0 END AS debit');
  def:=replace(def,'THEN i.amount ELSE 0 END AS credit','THEN i.amount-coalesce(ex.cost,0) ELSE 0 END AS credit');
  def:=replace(def,'    FROM party_items i'||chr(10),$b$    FROM party_items i
    LEFT JOIN LATERAL (SELECT sum(e.sell) sell,sum(e.cost) cost FROM travel.receipt_services e
      WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)) ex ON true
    UNION ALL
    SELECT e.id,i.document_id,e.day,i.due_date,e.kind,
       CASE WHEN i.kind='receivable' THEN e.sell ELSE 0 END,CASE WHEN i.kind='payable' THEN e.cost ELSE 0 END,
       travel.ticket_remaining(t,c,i.id,i.amount,as_of)
    FROM party_items i JOIN travel.receipt_services e ON (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)
    WHERE e.day<=as_of AND (CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)>0
$b$);
  IF strpos(def,'SELECT e.id,i.document_id,e.day')=0 THEN RAISE EXCEPTION 'Unexpected ticket statement'; END IF;
  EXECUTE def;

  SELECT pg_get_functiondef(oid) INTO STRICT orig FROM pg_proc WHERE pronamespace='travel'::regnamespace AND proname='ticket_dashboard_before_branch';
  def:=replace(orig,'SELECT e.journal_id,e.document_id,s.accounting_date',
    $b$SELECT e.journal_id,e.document_id,coalesce((e.ticket_service->>'changeDate')::date,s.accounting_date)$b$);
  def:=replace(def,'e.journal_id IS NOT NULL AND s.accounting_date<=as_of',
   $b$e.journal_id IS NOT NULL AND coalesce((e.ticket_service->>'changeDate')::date,s.accounting_date)<=as_of$b$);
  def:=replace(def,$a$coalesce(sum(w.ticket_count),0),'amount',coalesce(sum(w.amount),0)::text$a$,
   $b$coalesce(sum(w.ticket_count),0),'amount',(coalesce(sum(w.amount),0)+coalesce((
    SELECT sum(CASE WHEN e.day BETWEEN first_day AND last_day THEN e.sell ELSE 0 END -
               CASE WHEN d.accounting_date BETWEEN first_day AND last_day THEN e.sell ELSE 0 END)
    FROM travel.receipt_services e JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,e.document_id)
    WHERE (e.tenant_id,e.company_id)=(t,c)),0))::text$b$);
  IF strpos(def,'e.day BETWEEN first_day')=0 THEN RAISE EXCEPTION 'Unexpected dashboard'; END IF;
  EXECUTE def;

  orig:=pg_get_functiondef('travel.dashboard_sales_insights(uuid,uuid,date)'::regprocedure);
  def:=replace(orig,'d.accounting_date AS sold_on, line.value','movement.day AS sold_on, line.value, movement.issued, movement.sale');
  def:=replace(def,$a$jsonb_array_elements(r.draft->'lines') line(value)$a$,
    $b$jsonb_array_elements(r.draft->'lines') WITH ORDINALITY line(value,n)
  CROSS JOIN LATERAL (
    SELECT d.accounting_date AS day,true AS issued,(line.value->>'sell')::numeric-coalesce(sum(e.sell),0) AS sale
    FROM travel.receipt_services e WHERE (e.tenant_id,e.company_id,e.document_id,e.line_index)=(t,c,d.id,line.n-1)
    UNION ALL
    SELECT e.day,false,e.sell FROM travel.receipt_services e
      WHERE (e.tenant_id,e.company_id,e.document_id,e.line_index)=(t,c,d.id,line.n-1) AND e.sell>0
  ) movement$b$);
  def:=replace(def,'d.accounting_date BETWEEN (SELECT min(starts)','movement.day BETWEEN (SELECT min(starts)');
  def:=replace(def,$a$(s.value->>'sell')::numeric AS amount$a$,'s.sale AS amount,s.issued');
  def:=replace(def,'count(f.amount) AS tickets','count(f.amount) FILTER (WHERE f.issued) AS tickets');
  def:=replace(def,'count(*) AS tickets','count(*) FILTER (WHERE issued) AS tickets');
  IF strpos(def,'movement.day BETWEEN')=0 THEN RAISE EXCEPTION 'Unexpected sales analytics'; END IF;
  EXECUTE def;
END $migration$;
COMMIT;
