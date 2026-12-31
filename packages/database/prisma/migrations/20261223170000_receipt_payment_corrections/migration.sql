-- ADR-059. Local linked corrections. No change to active roles, original
-- journals, allocations, supplier or refund workflow authority.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE travel.receipt_edits ADD COLUMN financial_change jsonb;
CREATE TABLE travel.receipt_control_events (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,
 document_id uuid, request_id uuid, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 operation_id uuid NOT NULL, fingerprint text NOT NULL,
 action text NOT NULL CHECK(action IN ('settings','pending','approve','reject','withdraw','posted')),
 payload jsonb NOT NULL, created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,company_id,actor_id,operation_id),
 UNIQUE(tenant_id,company_id,id),
 FOREIGN KEY(tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,request_id) REFERENCES travel.receipt_control_events(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX receipt_control_by_request ON travel.receipt_control_events(tenant_id,company_id,request_id,id);
ALTER TABLE travel.receipt_control_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.receipt_control_events FORCE ROW LEVEL SECURITY;
CREATE POLICY receipt_controls_read ON travel.receipt_control_events FOR SELECT TO erp_migrator
 USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY receipt_controls_insert ON travel.receipt_control_events FOR INSERT TO erp_migrator
 WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND actor_id=platform.current_actor_id());
REVOKE ALL ON travel.receipt_control_events FROM PUBLIC,erp_app_runtime;

-- Expose the amount actually received, including credits awaiting resolution.
CREATE OR REPLACE VIEW travel.receipt_prices WITH (security_invoker=true) AS
 SELECT DISTINCT ON (tenant_id,company_id,document_id) tenant_id,company_id,document_id,
 sale_amount,supplier_amount,coalesce((financial_change->>'originalPaid')::numeric,collection_amount)::numeric(20,4) AS collection_amount,collection_plan
 FROM travel.receipt_edits WHERE sale_amount IS NOT NULL ORDER BY tenant_id,company_id,document_id,version DESC;

-- A later voucher belongs to its own payment group. Only single-sale
-- vouchers can be corrected. Never spread a correction onto a second sale.
CREATE VIEW travel.revised_vouchers WITH (security_invoker=true) AS
 SELECT DISTINCT ON (tenant_id,company_id,(financial_change->>'voucherId'))
  tenant_id,company_id,document_id AS sale_id,(financial_change->>'voucherId')::uuid AS voucher_id,
  (financial_change->>'voucherTotal')::numeric(20,4) AS amount, financial_change->'payments' AS payments
 FROM travel.receipt_edits WHERE financial_change->>'voucherId' IS NOT NULL
 ORDER BY tenant_id,company_id,(financial_change->>'voucherId'),version DESC;
REVOKE ALL ON travel.revised_vouchers FROM PUBLIC,erp_app_runtime;

CREATE OR REPLACE VIEW finance.current_ticket_allocations WITH (security_invoker=true) AS
 SELECT a.id,a.tenant_id,a.company_id,a.document_id,a.item_id,a.accounting_date,coalesce(z.amount,p.collection_amount,a.amount) AS amount
 FROM finance.ticket_receipt_allocations a
 JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
 LEFT JOIN travel.receipt_prices p ON v.direct_posting AND v.plan_sale_id=a.item_id
 AND (p.tenant_id,p.company_id,p.document_id)=(a.tenant_id,a.company_id,a.item_id)
 LEFT JOIN travel.revised_vouchers z ON (z.tenant_id,z.company_id,z.voucher_id,z.sale_id)=(a.tenant_id,a.company_id,a.document_id,a.item_id);

CREATE OR REPLACE VIEW finance.dated_ticket_allocations WITH (security_invoker=true) AS
 SELECT a.id,a.tenant_id,a.company_id,a.document_id,a.item_id,a.accounting_date,a.amount-coalesce(x.total,0) AS amount
 FROM finance.current_ticket_allocations a LEFT JOIN LATERAL (
 SELECT sum((e.financial_change->>'paymentDelta')::numeric) total FROM travel.receipt_edits e
 WHERE (e.tenant_id,e.company_id,e.document_id)=(a.tenant_id,a.company_id,a.item_id)
 AND e.financial_change->>'voucherId'=a.document_id::text) x ON true
 UNION ALL
 SELECT e.id,e.tenant_id,e.company_id,(e.financial_change->>'voucherId')::uuid,e.document_id,
 (e.financial_change->>'day')::date,(e.financial_change->>'paymentDelta')::numeric
 FROM travel.receipt_edits e WHERE (e.financial_change->>'paymentDelta')::numeric<>0;
REVOKE ALL ON finance.dated_ticket_allocations FROM PUBLIC,erp_app_runtime;
CREATE OR REPLACE VIEW travel.receipt_services WITH (security_invoker=true) AS
 SELECT tenant_id,company_id,document_id,id,(ticket_service->>'changeDate')::date AS day,
 (ticket_service->>'lineIndex')::integer AS line_index,(ticket_service->>'sellDelta')::numeric AS sell,
 (ticket_service->>'costDelta')::numeric AS cost,ticket_service->>'kind' AS kind
 FROM travel.receipt_edits WHERE ticket_service IS NOT NULL
 UNION ALL
 SELECT tenant_id,company_id,document_id,id,(financial_change->>'day')::date,
 (financial_change->>'line')::int,(financial_change->>'sellDelta')::numeric,(financial_change->>'costDelta')::numeric,'correction'
 FROM travel.receipt_edits WHERE financial_change->>'line' IS NOT NULL;

CREATE OR REPLACE FUNCTION travel.current_tickets() RETURNS SETOF travel.ticket_documents LANGUAGE sql STABLE SECURITY INVOKER AS $$
 SELECT d.id,d.tenant_id,d.company_id,d.kind,d.status,d.revision,d.version,d.customer_id,d.accounting_date,d.currency,
   d.prepared_by,d.prepared_subject,d.approved_by,d.approved_subject,d.executor_id,d.authorization_id,d.expires_at,
   d.review_digest,d.review,d.journal_id,d.document_number,
   coalesce(z.amount,CASE WHEN d.kind='sale' THEN p.sale_amount ELSE p.collection_amount END,d.amount),
   CASE WHEN d.kind='sale' THEN coalesce(p.supplier_amount,d.supplier_amount) ELSE d.supplier_amount END,
   d.payable_item_id,d.ticket_count,d.created_at,d.supplier_id,d.original_payment_id,d.plan_sale_id,d.plan_revision,d.direct_posting
 FROM travel.ticket_documents d LEFT JOIN travel.receipt_prices p
 ON d.status='posted' AND d.direct_posting AND d.kind IN ('sale','receipt')
 AND (p.tenant_id,p.company_id,p.document_id)=(d.tenant_id,d.company_id,coalesce(d.plan_sale_id,d.id))
 LEFT JOIN travel.revised_vouchers z ON (z.tenant_id,z.company_id,z.voucher_id)=(d.tenant_id,d.company_id,d.id)
$$;

CREATE OR REPLACE VIEW travel.current_ticket_revisions WITH (security_invoker=true) AS
 SELECT r.id,r.tenant_id,r.company_id,r.document_id,r.revision,
 CASE WHEN z.voucher_id IS NOT NULL THEN jsonb_set(r.draft||jsonb_build_object('payments',z.payments),'{allocations,0,amount}',to_jsonb(z.amount::text))
 WHEN d.kind='receipt' AND p.collection_plan IS NOT NULL THEN
 jsonb_set((r.draft-'payer')||p.collection_plan,'{allocations,0,amount}',to_jsonb(p.collection_amount::text))
 ELSE coalesce(e.draft,r.draft) END AS draft,r.created_at,
 CASE WHEN d.kind='sale' AND p.document_id IS NOT NULL THEN p.collection_plan ELSE r.collection_plan END AS collection_plan,
 CASE WHEN d.kind='receipt' AND (z.voucher_id IS NOT NULL OR p.collection_plan IS NOT NULL) THEN
 (SELECT jsonb_object_agg(x.id,x.code||' · '||x.name) FROM accounting.accounts x JOIN jsonb_array_elements(coalesce(z.payments,p.collection_plan->'payments')) line
 ON (x.tenant_id,x.company_id,x.id)=(r.tenant_id,r.company_id,(line->>'accountId')::uuid))
 ELSE r.account_labels END AS account_labels
 FROM travel.ticket_revisions r
 JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(r.tenant_id,r.company_id,r.document_id)
 LEFT JOIN LATERAL (SELECT x.draft FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id,x.original_revision)=
    (r.tenant_id,r.company_id,r.document_id,r.revision) ORDER BY x.version DESC LIMIT 1) e ON true
 LEFT JOIN travel.receipt_prices p ON d.direct_posting AND d.status='posted' AND r.revision=d.revision
 AND (p.tenant_id,p.company_id,p.document_id)=(d.tenant_id,d.company_id,coalesce(d.plan_sale_id,d.id))
 LEFT JOIN travel.revised_vouchers z ON r.revision=d.revision AND (z.tenant_id,z.company_id,z.voucher_id)=(r.tenant_id,r.company_id,r.document_id);

CREATE FUNCTION travel.current_service(e travel.receipt_edits) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT x.financial_change->'service' FROM travel.receipt_edits x
  WHERE (x.tenant_id,x.company_id,x.document_id)=(e.tenant_id,e.company_id,e.document_id)
  AND x.financial_change->>'serviceVersion'=e.version::text ORDER BY x.version DESC LIMIT 1),e.ticket_service)
$$;
REVOKE ALL ON FUNCTION travel.current_service(travel.receipt_edits) FROM PUBLIC,erp_app_runtime;

-- The current ticket and the as-of statement have different time axes.
DO $migration$
DECLARE f record; def text; orig text;
BEGIN
 FOR f IN SELECT oid,proname FROM pg_proc WHERE pronamespace='travel'::regnamespace
 AND proname IN ('ticket_remaining','ticket_open_balances','ticket_statement','ticket_dashboard_before_branch') LOOP
  orig:=pg_get_functiondef(f.oid);
  IF f.proname='ticket_dashboard_before_branch' THEN
   def:=replace(orig,$a$coalesce((e.ticket_service->>'changeDate')::date,s.accounting_date)$a$,
      $b$coalesce((e.financial_change->>'day')::date,(e.ticket_service->>'changeDate')::date,s.accounting_date)$b$);
   def:=replace(def,$a$'collections',(SELECT jsonb_build_object('count',count(*),'amount',coalesce(sum(w.amount),0)::text)$a$,
     $b$'collections',(SELECT jsonb_build_object('count',count(*),'amount',(coalesce(sum(w.amount),0)+coalesce((
      SELECT sum((e.financial_change->>'paymentDelta')::numeric *
       (((e.financial_change->>'day')::date BETWEEN first_day AND last_day)::int-(v.accounting_date BETWEEN first_day AND last_day)::int))
      FROM travel.receipt_edits e JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(t,c,(e.financial_change->>'voucherId')::uuid)
      WHERE (e.tenant_id,e.company_id)=(t,c)),0))::text)$b$);
  ELSE
   def:=replace(orig,'finance.current_ticket_allocations','finance.dated_ticket_allocations');
   IF f.proname='ticket_statement' THEN
    def:=replace(def,'ELSE e.cost END)>0','ELSE e.cost END)<>0');
    def:=replace(def,$a$'collection',0,a.amount,$a$,$b$'collection',greatest(-a.amount,0),greatest(a.amount,0),$b$);
    def:=replace(def,$a$CASE WHEN i.kind='receivable' THEN e.sell ELSE 0 END,CASE WHEN i.kind='payable' THEN e.cost ELSE 0 END,$a$,
    $b$greatest(CASE WHEN i.kind='receivable' THEN e.sell ELSE -e.cost END,0),greatest(CASE WHEN i.kind='payable' THEN e.cost ELSE -e.sell END,0),$b$);
   END IF;
  END IF;
  IF def=orig THEN RAISE EXCEPTION 'Unexpected receipt projection %',f.proname; END IF;
  EXECUTE def;
 END LOOP;
END $migration$;

CREATE FUNCTION travel.receipt_reviewer(t uuid,c uuid,staff uuid,subject text,maker uuid,routing jsonb,stage int) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (staff<>maker AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.approve')
   AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.read')
   AND accounting.workflow_actor_has(t,c,staff,subject,'travel.ticketing.cost')
   AND accounting.workflow_actor_has(t,c,staff,subject,'accounting.ledger.read')
   AND (routing='{}' OR (finance.approval_candidate_subject(t,c,staff,'supplier_correction')=subject AND
        CASE WHEN stage=1 THEN staff=(routing->>'secondId')::uuid ELSE
        staff=(routing->>'primaryId')::uuid OR (staff=(routing->>'fallbackId')::uuid AND
         ((routing->>'primaryId')::uuid=maker OR now()>=(routing->>'fallbackAt')::timestamptz)) END))) IS TRUE
$$;
REVOKE ALL ON FUNCTION travel.receipt_reviewer(uuid,uuid,uuid,text,uuid,jsonb,int) FROM PUBLIC,erp_app_runtime;

-- All calls are reached through the existing locked ticket command transaction.
-- A review is an independent decision, never a switch of actor to the maker.
CREATE FUNCTION travel.receipt_control(subject text,aal text,correlation text,input jsonb,fingerprint text) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
  change jsonb:=input->'change'; day date;
  idx integer; line jsonb; issuer_code text; linked text:=change->>'linkedTicket';
  penalty numeric; fee numeric; tax numeric:=0;
  sale_delta numeric; cost_delta numeric; new_sell numeric; new_cost numeric; plan_paid numeric:=0;
  policy uuid; settings jsonb; ar finance.ticket_open_items%ROWTYPE; ap finance.ticket_open_items%ROWTYPE;
  buyer travel.ticket_parties%ROWTYPE; original accounting.journal_entries%ROWTYPE;
  entries jsonb:='[]'; calc record; cmd jsonb; proof uuid; result jsonb; issued timestamptz; request_digest text;
  fields jsonb;
  editor_name text;
  prior_plan jsonb; edit_id uuid:=accounting.journal_uuid_v7();
  prior travel.receipt_control_events%ROWTYPE; req travel.receipt_control_events%ROWTYPE;
  action_name text:=input->>'action'; decision text:=input->>'decision'; decision_status text; answer jsonb;
  request_id uuid; event_id uuid:=accounting.journal_uuid_v7(); requested uuid:=(input->>'saleId')::uuid;
  opts jsonb; rev int; routing jsonb:='{}'; second_needed boolean:=false; approvals int; reviewer record;
  payload jsonb; effect jsonb; flags jsonb:='[]'; duplicate boolean:=false; preview_digest text;
  meta jsonb; svc jsonb; was jsonb; charge jsonb; keys text[]; line_old jsonb; k text; service_ver int;
  voucher travel.ticket_documents%ROWTYPE; rows_before jsonb; rows_after jsonb;
  prev_paid numeric; cash_delta numeric:=0; paid numeric; plan jsonb; old_sell numeric; old_cost numeric;
  issued_total numeric; prev_total numeric; leg record; snapshot jsonb; new_fee numeric; new_tax numeric:=0;
  prior_price numeric; prior_cost numeric; prior_tax numeric; changed_payment boolean:=false;
BEGIN
 IF NOT EXISTS(SELECT FROM config.local_receipt_corrections l WHERE (l.tenant_id,l.company_id,l.db_name)=(t,c,current_database()))
    OR platform.workspace_assurance_satisfied(aal) IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.read') IS NOT TRUE
    OR accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') IS NOT TRUE
    OR action_name IS NULL OR action_name NOT IN ('preview','submit','decide','settings')
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 SELECT (transaction_timestamp() AT TIME ZONE timezone)::date INTO STRICT day FROM platform.companies WHERE (tenant_id,id)=(t,c);
 SELECT * INTO prior FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.actor_id,a.operation_id)=(t,c,actor,op);
 IF FOUND THEN
   IF prior.fingerprint<>fingerprint THEN RAISE EXCEPTION 'TICKET_OPERATION_MISMATCH' USING ERRCODE='23505'; END IF;
   RETURN prior.payload->'answer';
 END IF;
 SELECT a.payload INTO opts FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.action)=(t,c,'settings') ORDER BY a.id DESC LIMIT 1;
 rev:=coalesce((opts->>'revision')::int,0);
 IF action_name='settings' THEN
   IF platform.operating_branch() IS NOT NULL OR platform.staff_branch_ids() IS NOT NULL
     OR accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage') IS NOT TRUE
     OR (input->>'expectedRevision')::int IS DISTINCT FROM rev
     OR jsonb_typeof(input->'reviewPrices') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(input->'reviewAccounts') IS DISTINCT FROM 'boolean'
   THEN RAISE EXCEPTION 'PAYMENT_APPROVAL_RULE_CHANGED' USING ERRCODE='23514'; END IF;
   answer:=jsonb_build_object('id',event_id,'status','saved');
   INSERT INTO travel.receipt_control_events(id,tenant_id,company_id,actor_id,operation_id,fingerprint,action,payload)
   VALUES(event_id,t,c,actor,op,fingerprint,'settings',jsonb_build_object('revision',rev+1,'reviewPrices',input->'reviewPrices',
    'reviewAccounts',input->'reviewAccounts','answer',answer));
   RETURN answer;
 END IF;
 SELECT nullif(btrim(identity->'user'->>'displayName'),'') INTO editor_name
    FROM platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text;
 IF editor_name IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 IF action_name='decide' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('receipt-control:'||c::text||':'||((input->>'requestId')::uuid)::text,0));
    SELECT * INTO req FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.id,a.action)=(t,c,(input->>'requestId')::uuid,'pending');
    IF NOT FOUND OR decision IS NULL OR decision NOT IN ('approve','reject','withdraw','post')
      OR EXISTS(SELECT FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.request_id)=(t,c,req.id) AND a.action IN ('posted','reject','withdraw'))
      OR NOT EXISTS(SELECT FROM travel.ticket_documents d JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
        WHERE (d.tenant_id,d.company_id,d.id)=(t,c,req.document_id) AND (platform.operating_branch() IS NULL OR platform.operating_branch()=j.branch_id)
        AND (platform.staff_branch_ids() IS NULL OR j.branch_id=ANY(platform.staff_branch_ids())))
    THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
    requested:=req.document_id; request_id:=req.id;
    SELECT count(*) INTO approvals FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.request_id,a.action)=(t,c,req.id,'approve');
    IF decision IN ('approve','post') AND req.payload#>>'{effect,date}' IS DISTINCT FROM day::text
      THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
    IF decision IN ('approve','reject') THEN
      IF NOT travel.receipt_reviewer(t,c,actor,subject,req.actor_id,req.payload->'routing',approvals)
       OR approvals>=(req.payload->>'required')::int
       OR EXISTS(SELECT FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.request_id,a.actor_id)=(t,c,req.id,actor))
      THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    ELSIF actor<>req.actor_id OR (decision='post' AND approvals<>(req.payload->>'required')::int)
       THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501';
    END IF;
    IF decision<>'post' THEN
      decision_status:=CASE WHEN decision='withdraw' THEN 'withdrawn' WHEN decision='reject' THEN 'rejected'
             WHEN approvals+1=(req.payload->>'required')::int THEN 'approved' ELSE 'pending' END;
      answer:=jsonb_build_object('id',requested,'status',decision_status);
      INSERT INTO travel.receipt_control_events(id,tenant_id,company_id,document_id,request_id,actor_id,operation_id,fingerprint,action,payload)
      VALUES(event_id,t,c,requested,req.id,actor,op,fingerprint,decision,jsonb_build_object('answer',answer,'staff',editor_name,'reviewSubject',subject));
      RETURN answer;
    END IF;
    FOR reviewer IN SELECT a.actor_id,a.payload->>'reviewSubject' review_subject,row_number() OVER (ORDER BY a.id)-1 AS pos FROM travel.receipt_control_events a
      WHERE (a.tenant_id,a.company_id,a.request_id,a.action)=(t,c,req.id,'approve')
    LOOP
      IF NOT travel.receipt_reviewer(t,c,reviewer.actor_id,reviewer.review_subject,actor,req.payload->'routing',reviewer.pos::int)
      THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
    END LOOP;
    input:=req.payload->'input'; change:=input->'change';
 END IF;
 why:=btrim(input->>'reason');
 IF coalesce(length(why),0) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'RECEIPT_EDIT_LOCKED' USING ERRCODE='23514'; END IF;
  SELECT * INTO w FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,requested) FOR UPDATE;
  IF NOT FOUND OR w.prepared_by IS DISTINCT FROM actor OR w.prepared_subject IS DISTINCT FROM subject
     OR NOT travel.ticket_visible(w,subject) THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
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


 IF NOT EXISTS(SELECT 1 FROM accounting.accounting_periods p JOIN accounting.financial_years y ON
 (p.tenant_id,p.company_id,p.financial_year_id)=(y.tenant_id,y.company_id,y.id)
 WHERE (p.tenant_id,p.company_id,p.status,y.status,p.period_type)=(t,c,'open','open','ordinary') AND day BETWEEN p.start_date AND p.end_date)
 THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(a.amount),0),jsonb_agg(jsonb_build_array(a.id,a.amount) ORDER BY a.id) INTO prev_paid,snapshot
 FROM finance.current_ticket_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id);
 SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO old_sell,old_cost FROM jsonb_array_elements(prev->'lines') x;
 nxt:=prev; sale_delta:=0; cost_delta:=0; plan:=prior_plan;
 meta:=jsonb_build_object('day',day,'kind',change->>'kind');
 IF day<>w.accounting_date THEN flags:=flags||'["Prior-day sale"]'; END IF;
 IF change->>'kind'='payment' THEN
   changed_payment:=true;
   SELECT * INTO voucher FROM travel.ticket_documents d
    WHERE (d.tenant_id,d.company_id,d.id)=(t,c,(change->>'voucherId')::uuid) FOR UPDATE;
   IF NOT FOUND OR voucher.kind<>'receipt' OR voucher.status<>'posted' OR NOT voucher.direct_posting
     OR voucher.prepared_by<>actor OR voucher.prepared_subject<>subject OR NOT travel.ticket_visible(voucher,subject)
     OR voucher.customer_id<>w.customer_id OR voucher.currency<>w.currency OR voucher.accounting_date>day
     OR NOT travel.receipt_payments_allowed(w,subject,policy)
     OR NOT EXISTS(SELECT FROM finance.ticket_receipt_allocations a WHERE (a.tenant_id,a.company_id,a.document_id,a.item_id,a.amount)=(t,c,voucher.id,w.id,voucher.amount))
     OR EXISTS(SELECT FROM finance.ticket_receipt_allocations a WHERE (a.tenant_id,a.company_id,a.document_id)=(t,c,voucher.id) AND a.item_id<>w.id)
     OR jsonb_typeof(change->'payments') IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   SELECT r.draft->'payments' INTO STRICT rows_before FROM travel.current_ticket_revisions r
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,voucher.id,voucher.revision);
   SELECT sum(travel.ticket_amount(x->>'amount')) INTO prev_total FROM jsonb_array_elements(rows_before) x;
   IF prev_total IS NULL OR NOT EXISTS(SELECT FROM finance.current_ticket_allocations a
     WHERE (a.tenant_id,a.company_id,a.document_id,a.item_id,a.amount)=(t,c,voucher.id,w.id,prev_total))
   THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
   rows_after:=change->'payments';
   IF EXISTS(SELECT FROM jsonb_array_elements(rows_after) x WHERE x-ARRAY['accountId','amount','method','reference','valueDate','currency']<>'{}'
      OR x->>'method' NOT IN ('bank','cash') OR coalesce(length(x->>'reference'),0)>120)
     THEN RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514'; END IF;
   issued_total:=CASE WHEN rows_after='[]' THEN 0 ELSE travel.validate_collection_rows(t,c,w.currency,day,rows_after) END;
   cash_delta:=issued_total-prev_total;
   IF cash_delta<0 THEN flags:=flags||jsonb_build_array(CASE WHEN issued_total=0 THEN 'Undo payment' ELSE 'Reduced collection' END); END IF;
   IF coalesce((opts->>'reviewAccounts')::boolean,false) THEN flags:=flags||'["Company payment policy"]'; END IF;
   IF EXISTS(SELECT FROM finance.bank_review_revisions b JOIN jsonb_array_elements(rows_before||rows_after) p
      ON b.account_id=(p->>'accountId')::uuid AND (p->>'valueDate')::date BETWEEN b.start_date AND b.end_date
      WHERE (b.tenant_id,b.company_id)=(t,c) AND b.matches<>'[]'::jsonb)
    THEN flags:=flags||'["Bank statement reviewed · check matching again"]'; END IF;
   SELECT EXISTS(SELECT FROM (
      SELECT x FROM jsonb_array_elements(rows_after) x
      UNION ALL SELECT x FROM finance.current_ticket_allocations a JOIN travel.current_ticket_revisions r
       ON (r.tenant_id,r.company_id,r.document_id)=(t,c,a.document_id)
       JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id,v.revision)=(t,c,r.document_id,r.revision)
       CROSS JOIN LATERAL jsonb_array_elements(r.draft->'payments') x
       WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND a.document_id<>voucher.id) all_rows
      GROUP BY x->>'accountId',(x->>'amount')::numeric,upper(btrim(coalesce(x->>'reference',''))) HAVING count(*)>1)
     INTO duplicate;
   IF voucher.plan_sale_id=w.id THEN
      plan:=CASE WHEN issued_total>0 THEN coalesce(prior_plan,'{}')||jsonb_build_object('payments',rows_after) END;
   END IF;
   meta:=meta||jsonb_build_object('voucherId',voucher.id,'voucherTotal',issued_total,'beforePayments',rows_before,
       'payments',rows_after,'paymentDelta',cash_delta);
   fields:=jsonb_build_array(jsonb_build_object('label','Payment','before',voucher.document_number||' · '||travel.receipt_plan_summary(t,c,jsonb_build_object('payments',rows_before)),
       'after',coalesce(travel.receipt_plan_summary(t,c,jsonb_build_object('payments',rows_after)),'Reversed · 0.00')));
   IF fields#>>'{0,before}'=voucher.document_number||' · '||(fields#>>'{0,after}') THEN RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514'; END IF;
 ELSIF change->>'kind' IN ('fare','included','service') THEN
   IF coalesce((opts->>'reviewPrices')::boolean,false) THEN flags:=flags||'["Company price policy"]'; END IF;
   IF change->>'kind'='service' THEN
     service_ver:=(change->>'version')::int;
     SELECT travel.current_service(x) INTO was FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id,x.version)=(t,c,w.id,service_ver)
       AND x.ticket_service IS NOT NULL;
     idx:=(was->>'lineIndex')::int;
   ELSE idx:=(change->>'line')::int; END IF;
   line_old:=prev->'lines'->idx;
   IF idx IS NULL OR idx<0 OR line_old IS NULL THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   line:=line_old;
   IF change->>'kind'='fare' THEN
     -- The operator edits just the flight. Keep each already-issued service on the ticket.
     SELECT coalesce(sum(s),0),coalesce(sum(f),0) INTO prior_price,prior_cost FROM (
       SELECT (x->>'sell')::numeric+(x->>'agencyFee')::numeric s,(x->>'cost')::numeric f FROM jsonb_array_elements(line->'ancillaries') x
       UNION ALL SELECT (travel.current_service(x)->>'sellDelta')::numeric,(travel.current_service(x)->>'costDelta')::numeric
       FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id)=(t,c,w.id) AND (x.ticket_service->>'lineIndex')::int=idx) a;
     sale_delta:=travel.ticket_amount(change->>'sell')+prior_price-(line->>'sell')::numeric;
     cost_delta:=travel.ticket_amount(change->>'cost')+prior_cost-(line->>'cost')::numeric;
     IF sale_delta=0 AND cost_delta=0 THEN RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514'; END IF;
   ELSE
     IF service_ver IS NULL THEN
       IF (change->>'index')::int<0 THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
       was:=line->'ancillaries'->((change->>'index')::int);
     END IF;
     keys:=CASE WHEN was->>'kind'='reissue' THEN ARRAY['fareDifference','taxDifference','airlinePenalty','penaltyBearer','agencyFee']
           ELSE ARRAY['sell','cost','agencyFee'] END;
     charge:=change->'charge';
     IF was IS NULL OR charge IS NULL OR (charge-keys) IS DISTINCT FROM (was-keys-ARRAY['sellDelta','costDelta','issuer','lineIndex'])
       THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
     fee:=travel.ticket_amount(charge->>'agencyFee',true);
     IF was->>'kind'='reissue' THEN
       IF coalesce(charge->>'penaltyBearer','') NOT IN ('agency','customer') THEN RAISE EXCEPTION 'TICKET_SERVICE_INVALID' USING ERRCODE='23514'; END IF;
       penalty:=travel.ticket_amount(charge->>'airlinePenalty',true);
       new_tax:=travel.ticket_amount(charge->>'taxDifference',true);
       tax:=new_tax-(was->>'taxDifference')::numeric;
       prior_cost:=travel.ticket_amount(charge->>'fareDifference',true)+new_tax+penalty;
       prior_price:=prior_cost+fee-CASE WHEN charge->>'penaltyBearer'='agency' THEN penalty ELSE 0 END;
     ELSE
       prior_price:=travel.ticket_amount(charge->>'sell',true)+fee;
       prior_cost:=travel.ticket_amount(charge->>'cost',true);
     END IF;
     IF service_ver IS NULL THEN
       sale_delta:=prior_price-(was->>'sell')::numeric-(was->>'agencyFee')::numeric;
       cost_delta:=prior_cost-(was->>'cost')::numeric;
       line:=jsonb_set(line,ARRAY['ancillaries',change->>'index'],charge);
     ELSE
       sale_delta:=prior_price-(was->>'sellDelta')::numeric;
       cost_delta:=prior_cost-(was->>'costDelta')::numeric;
       meta:=meta||jsonb_build_object('serviceVersion',service_ver,'service',was||charge||
          jsonb_build_object('sellDelta',prior_price::text,'costDelta',prior_cost::text));
     END IF;
     SELECT coalesce(jsonb_agg(jsonb_build_object('label',coalesce(was->>'service','Reissue')||' · '||f,
           'before',was->>f,'after',charge->>f)),'[]') INTO fields FROM unnest(keys) f
       WHERE CASE WHEN f='penaltyBearer' THEN was->>f IS DISTINCT FROM charge->>f
          ELSE (was->>f)::numeric IS DISTINCT FROM (charge->>f)::numeric END;
     IF fields='[]' THEN RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514'; END IF;
   END IF;
   IF cost_delta<>0 AND EXISTS(SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.payable_item_id))
     THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
   line:=line||jsonb_build_object('sell',((line->>'sell')::numeric+sale_delta)::text,'cost',((line->>'cost')::numeric+cost_delta)::text,
     'supplierTax',((line->>'supplierTax')::numeric+tax)::text);
   IF (line->>'supplierTax')::numeric>(line->>'cost')::numeric OR (line->>'supplierTax')::numeric<0
     THEN RAISE EXCEPTION 'TICKET_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
   nxt:=jsonb_set(prev,ARRAY['lines',idx::text],line);
   PERFORM travel.validate_included_services(nxt);
   fields:=coalesce(fields,'[]')||travel.receipt_diff(old_name,old_name,prev,nxt);
   meta:=meta||jsonb_build_object('line',idx,'sellDelta',sale_delta,'costDelta',cost_delta);
 ELSE RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;

  SELECT sum(travel.ticket_amount(x->>'sell')),sum(travel.ticket_amount(x->>'cost')) INTO new_sell,new_cost
    FROM jsonb_array_elements(nxt->'lines') x;
  IF greatest(new_sell,new_cost)>=1e16 OR NOT EXISTS(SELECT 1 FROM travel.current_tickets() s
     WHERE (s.tenant_id,s.company_id,s.id,s.amount,s.supplier_amount)=(t,c,w.id,new_sell-sale_delta,new_cost-cost_delta))
  THEN RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514'; END IF;
  IF buyer.credit_limit IS NOT NULL AND sale_delta>cash_delta AND
    sale_delta-cash_delta+(SELECT coalesce(sum(travel.ticket_remaining(t,c,i.id,i.amount,'infinity'::date)),0)
     FROM finance.current_ticket_open_items i WHERE (i.tenant_id,i.company_id,i.party_id)=(t,c,buyer.id)
       AND i.kind='receivable')>buyer.credit_limit
  THEN RAISE EXCEPTION 'TICKET_CREDIT_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;

 paid:=prev_paid+cash_delta;
 IF paid>new_sell AND cash_delta>0 THEN RAISE EXCEPTION 'TICKET_OVERALLOCATION' USING ERRCODE='23514'; END IF;
 IF paid>new_sell THEN flags:=flags||'["Customer credit · no payout"]'; END IF;
 IF plan IS NOT NULL THEN SELECT sum(travel.ticket_amount(x->>'amount')) INTO plan_paid FROM jsonb_array_elements(plan->'payments') x; END IF;
  IF sale_delta<>cash_delta THEN
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN sale_delta>cash_delta THEN 'debit' ELSE 'credit' END,
      w.currency,abs(sale_delta-cash_delta),'asset',jsonb_build_object('kind','control','purpose',ar.purpose,'scopeQualifier','default'),'ticket_customer',ar.id));
  END IF;
  IF sale_delta<>0 THEN
    entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN sale_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(sale_delta),
      'income',jsonb_build_object('kind','account','accountId',settings->>'revenueAccountId')));
  END IF;
  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;
  IF changed_payment THEN
    FOR leg IN SELECT account,sum(difference) AS delta FROM (
      SELECT x->>'accountId' AS account,travel.ticket_amount(x->>'amount') AS difference FROM jsonb_array_elements(rows_after) x
      UNION ALL SELECT x->>'accountId',-travel.ticket_amount(x->>'amount') FROM jsonb_array_elements(rows_before) x
    ) legs GROUP BY account HAVING sum(difference)<>0 ORDER BY account LOOP
      entries:=entries||jsonb_build_array(travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,
        w.currency,abs(leg.delta),'asset',jsonb_build_object('kind','account','accountId',leg.account)));
    END LOOP;
  END IF;

 IF finance.payment_approval_active() AND flags<>'[]' THEN
    SELECT r||jsonb_build_object('ruleRevision',cfg.revision) INTO STRICT routing
    FROM (SELECT revision,rules FROM config.payment_approval_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY revision DESC LIMIT 1) cfg
      CROSS JOIN LATERAL jsonb_array_elements(cfg.rules) r WHERE r->>'kind'='supplier_correction';
    second_needed:=coalesce(greatest(abs(cash_delta),abs(sale_delta),abs(cost_delta),coalesce(prev_total,0),coalesce(issued_total,0))
       >=(routing->>'secondFrom')::numeric,false);
 END IF;
 effect:=jsonb_build_object('fields',fields,'flags',flags,'duplicate',duplicate,'review',flags<>'[]','currency',w.currency,
   'number',w.document_number,'date',day,'reason',why,
   'before',jsonb_build_object('sell',old_sell::text,'cost',old_cost::text,'paid',prev_paid::text,'balance',(old_sell-prev_paid)::text),
   'after',jsonb_build_object('sell',new_sell::text,'cost',new_cost::text,'paid',paid::text,'balance',(new_sell-paid)::text));
 preview_digest:=accounting.journal_effect_digest(jsonb_build_array(t,c,actor,w.id,ver,policy,original.branch_id,
   entries,change,snapshot,effect,rev,routing));
 effect:=effect||jsonb_build_object('digest',preview_digest);
 IF action_name='preview' THEN RETURN jsonb_build_object('id',w.id,'status','preview','effect',effect); END IF;
 IF input->>'digest' IS DISTINCT FROM preview_digest THEN RAISE EXCEPTION 'CORRECTION_STALE' USING ERRCODE='23514'; END IF;
 IF duplicate AND input->'duplicateConfirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'CORRECTION_DUPLICATE' USING ERRCODE='23514'; END IF;
 IF flags<>'[]' AND req.id IS NULL THEN
    IF routing<>'{}' THEN routing:=routing||jsonb_build_object('fallbackAt',now()+make_interval(hours=>(routing->>'escalateAfterHours')::int)); END IF;
    answer:=jsonb_build_object('id',w.id,'status','pending');
    INSERT INTO travel.receipt_control_events(id,tenant_id,company_id,document_id,actor_id,operation_id,fingerprint,action,payload)
    VALUES(event_id,t,c,w.id,actor,op,fingerprint,'pending',jsonb_build_object('staff',editor_name,'input',input,'answer',answer,
      'effect',effect,'routing',routing,'required',CASE WHEN second_needed THEN 2 ELSE 1 END));
    RETURN answer;
 END IF;

 -- Current-day linked service adjustment. The same confirmed-sale authority
 -- verifies the original maker, policy, branch, date, version and exact effect.
  PERFORM set_config('app.verified_aal',aal,true);
  IF jsonb_array_length(entries)>0 THEN
    cmd:=jsonb_build_object('kind','post','sourceModule','travel_ticketing','sourceDocumentType','receipt_adjustment',
      'sourceDocumentId',w.id,'sourceEventId',edit_id,'sourceEventVersion',ver+1,'branchId',original.branch_id,
      'businessDate',day,'accountingDate',day,'description','Receipt correction '||w.document_number,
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

 -- Only the applied portion belongs to the original sale plan. Excess money
 -- stays visible in the posted voucher and as unrefunded customer credit.
 INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,
   reason,previous_draft,draft,previous_name,customer_name,fields,previous_plan,collection_plan,sale_amount,supplier_amount,collection_amount,journal_id,financial_change)
 VALUES(edit_id,t,c,w.id,w.revision,ver+1,op,actor,editor_name,why,prev,nxt,old_name,old_name,fields,
   prior_plan,plan,new_sell,new_cost,least(plan_paid,new_sell),(result->>'journalId')::uuid,meta||jsonb_build_object('originalPaid',plan_paid));
 INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
 VALUES(accounting.journal_uuid_v7(),t,c,w.id,actor,'correct-receipt',correlation,op,fingerprint,
   jsonb_strip_nulls(jsonb_build_object('version',ver+1,'adjustment',result->>'journalId','request',req.id,'digest',preview_digest)));
 answer:=jsonb_strip_nulls(jsonb_build_object('id',w.id,'status','posted','journalId',result->'journalId'));
 INSERT INTO travel.receipt_control_events(id,tenant_id,company_id,document_id,request_id,actor_id,operation_id,fingerprint,action,payload)
 VALUES(event_id,t,c,w.id,req.id,actor,op,fingerprint,'posted',jsonb_build_object('effect',effect,'answer',answer));
 PERFORM travel.ticket_bump(t,c);
 RETURN jsonb_strip_nulls(answer||jsonb_build_object('command',cmd,'receipt',result));
END $$;
REVOKE ALL ON FUNCTION travel.receipt_control(text,text,text,jsonb,text) FROM PUBLIC,erp_app_runtime;


CREATE FUNCTION travel.receipt_control_report(subject text,input jsonb) RETURNS jsonb
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 opts jsonb; items jsonb; requests jsonb; can_manage boolean; can_collect boolean;
BEGIN
 IF accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost') IS NOT TRUE
   OR NOT EXISTS(SELECT FROM config.local_receipt_corrections l WHERE (l.tenant_id,l.company_id,l.db_name)=(t,c,current_database()))
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 can_manage:=platform.operating_branch() IS NULL AND platform.staff_branch_ids() IS NULL AND
   accounting.workflow_actor_has(t,c,actor,subject,'accounting.posting_config.manage');
 can_collect:=accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.collect');
 SELECT a.payload INTO opts FROM travel.receipt_control_events a WHERE (a.tenant_id,a.company_id,a.action)=(t,c,'settings') ORDER BY a.id DESC LIMIT 1;
 SELECT jsonb_agg(data ORDER BY id DESC) INTO items FROM (
  SELECT e.id,jsonb_build_object('id',e.id,'saleId',d.id,'number',d.document_number,'branch',b.name,'staff',e.editor_name,
   'at',e.created_at,'reason',e.reason,'journalId',e.journal_id,'fields',CASE WHEN can_collect THEN e.fields
     ELSE (SELECT coalesce(jsonb_agg(f),'[]') FROM jsonb_array_elements(e.fields) f WHERE f->>'label'<>'Payment') END) data
  FROM travel.receipt_edits e JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,e.document_id)
  JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
  JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(t,c,j.branch_id)
  JOIN platform.companies co ON (co.tenant_id,co.id)=(t,c)
  WHERE (e.tenant_id,e.company_id)=(t,c) AND travel.ticket_visible(d,subject)
   AND (platform.operating_branch() IS NULL OR platform.operating_branch()=j.branch_id)
   AND (platform.staff_branch_ids() IS NULL OR j.branch_id=ANY(platform.staff_branch_ids()))
   AND (input->>'branchId' IS NULL OR j.branch_id=(input->>'branchId')::uuid)
   AND (input->>'saleId' IS NULL OR d.id=(input->>'saleId')::uuid)
   AND (input->>'from' IS NULL OR (e.created_at AT TIME ZONE co.timezone)::date>=(input->>'from')::date)
   AND (input->>'to' IS NULL OR (e.created_at AT TIME ZONE co.timezone)::date<=(input->>'to')::date)
   AND (input->>'before' IS NULL OR e.id<(input->>'before')::uuid)
   AND strpos(lower(e.editor_name),lower(coalesce(input->>'staff','')))>0
   ORDER BY e.id DESC LIMIT 100) changes;
 SELECT jsonb_agg(jsonb_build_object('id',r.id,'saleId',r.document_id,'staff',r.payload->>'staff','at',r.created_at,
   'effect',r.payload->'effect','own',actor=r.actor_id,'reviewers',coalesce(a.names,'[]'),
   'state',CASE WHEN a.n=(r.payload->>'required')::int THEN 'approved' ELSE 'pending' END,
   'canPost',actor=r.actor_id AND a.n=(r.payload->>'required')::int,
   'canDecide',a.n<(r.payload->>'required')::int AND NOT coalesce(a.acted,false) AND gate.ok) ORDER BY r.id)
 INTO requests FROM travel.receipt_control_events r
 
 JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,r.document_id)
 JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
 CROSS JOIN LATERAL (SELECT count(*)::int n,bool_or(x.actor_id=actor) acted,jsonb_agg(x.payload->>'staff' ORDER BY x.id) names
   FROM travel.receipt_control_events x  WHERE
   (x.tenant_id,x.company_id,x.request_id,x.action)=(t,c,r.id,'approve')) a
 CROSS JOIN LATERAL (SELECT travel.receipt_reviewer(t,c,actor,subject,r.actor_id,r.payload->'routing',a.n) ok) gate
 WHERE (r.tenant_id,r.company_id,r.action)=(t,c,'pending')
   AND (actor=r.actor_id OR gate.ok)
   AND (platform.operating_branch() IS NULL OR platform.operating_branch()=j.branch_id)
   AND (platform.staff_branch_ids() IS NULL OR j.branch_id=ANY(platform.staff_branch_ids()))
   AND (input->>'saleId' IS NULL OR r.document_id=(input->>'saleId')::uuid)
   AND NOT EXISTS(SELECT FROM travel.receipt_control_events x WHERE (x.tenant_id,x.company_id,x.request_id)=(t,c,r.id) AND x.action IN ('posted','withdraw','reject'));
 RETURN jsonb_build_object('canManage',coalesce(can_manage,false),'revision',coalesce((opts->>'revision')::int,0),
   'reviewPrices',coalesce((opts->>'reviewPrices')::boolean,false),'reviewAccounts',coalesce((opts->>'reviewAccounts')::boolean,false),
   'items',coalesce(items,'[]'),'requests',coalesce(requests,'[]'));
END $$;
REVOKE ALL ON FUNCTION travel.receipt_control_report(text,jsonb) FROM PUBLIC,erp_app_runtime;


-- Route only the two specific actions through the existing authenticated
-- company transaction. Preserve all posting and authorization functions.
DO $migration$
DECLARE orig text; def text;
BEGIN
 orig:=pg_get_functiondef('travel.ticketing_write(text,text,text,text,uuid,jsonb)'::regprocedure);
 def:=replace(orig,$a$IF action_name='post-change' THEN$a$,$b$IF action_name='receipt-control' THEN
   RETURN travel.receipt_control(subject,aal,correlation,input,fingerprint);
 END IF;
 IF action_name='post-change' THEN$b$);
 IF orig=def THEN RAISE EXCEPTION 'Unexpected ticket write'; END IF;
 EXECUTE def;
 orig:=pg_get_functiondef('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)'::regprocedure);
 def:=replace(orig,$a$IF view_name='operation' THEN$a$,$b$IF view_name='receipt-controls' THEN
   RETURN travel.receipt_control_report(subject,input);
 END IF;
 IF view_name='operation' THEN$b$);
 def:=replace(def,$a$SELECT * INTO event FROM audit.ticketing_events e WHERE$a$,$b$
    SELECT a.payload->'answer' INTO metadata FROM travel.receipt_control_events a
    WHERE (a.tenant_id,a.company_id,a.actor_id,a.operation_id)=(t,c,actor,requested)
      AND accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost')
      AND platform.workspace_assurance_satisfied(aal) AND (a.document_id IS NULL OR EXISTS(
       SELECT FROM travel.ticket_documents d JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,d.journal_id)
        WHERE (d.tenant_id,d.company_id,d.id)=(t,c,a.document_id)
         AND (platform.operating_branch() IS NULL OR platform.operating_branch()=j.branch_id)
         AND (platform.staff_branch_ids() IS NULL OR j.branch_id=ANY(platform.staff_branch_ids()))));
    IF FOUND THEN RETURN metadata||jsonb_build_object('outcome','committed'); END IF;
    SELECT * INTO event FROM audit.ticketing_events e WHERE$b$);
 IF orig=def THEN RAISE EXCEPTION 'Unexpected ticket read'; END IF;
 EXECUTE def;
 orig:=pg_get_functiondef('travel.receipt_edit_info(travel.ticket_documents,text)'::regprocedure);
 def:=replace(orig,$a$'voucherId',v.id,'method'$a$,$b$'voucherId',v.id,'accountId',x.id,'editable',v.direct_posting AND v.prepared_by=platform.current_actor_id() AND v.amount>0,'method'$b$);
 def:=replace(def,$a$'service',e.ticket_service$a$,$b$'service',travel.current_service(e)$b$);
 def:=replace(def,$a$'canEdit',travel.receipt_edit_allowed(w,subject)$a$,$b$'financialCorrections',
   travel.ticket_service_policy(w,subject,(SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date FROM platform.companies co WHERE (co.tenant_id,co.id)=(w.tenant_id,w.company_id))) IS NOT NULL,
   'canEdit',travel.receipt_edit_allowed(w,subject)$b$);
 IF orig=def THEN RAISE EXCEPTION 'Unexpected ticket review'; END IF;
 EXECUTE def;
 -- Old clients must not be able to bypass a review via a raw Edit Receipt.
 orig:=pg_get_functiondef('travel.apply_receipt_difference(travel.ticket_documents,text,text,uuid,integer,jsonb,jsonb,jsonb,jsonb,text)'::regprocedure);
 def:=replace(orig,$a$policy:=travel.receipt_adjustment_policy(w,subject);$a$,$b$
   IF w.accounting_date IS DISTINCT FROM (SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date FROM platform.companies co WHERE (co.tenant_id,co.id)=(t,c))
     OR EXISTS (SELECT FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id)=(t,c,w.id) AND x.financial_change IS NOT NULL)
     OR EXISTS (SELECT FROM travel.receipt_control_events x WHERE (x.tenant_id,x.company_id,x.action)=(t,c,'settings'))
     OR (prior_plan IS NOT NULL AND prior_plan IS DISTINCT FROM plan)
   THEN RAISE EXCEPTION 'CORRECTION_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
   policy:=travel.receipt_adjustment_policy(w,subject);$b$);
 IF orig=def THEN RAISE EXCEPTION 'Unexpected legacy adjustment'; END IF;
 EXECUTE def;
END $migration$;
COMMIT;
