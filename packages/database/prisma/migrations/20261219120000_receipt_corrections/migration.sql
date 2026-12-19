-- Append-only display corrections. Posted sale, journal, original issuance and payments remain immutable.
BEGIN;
CREATE TABLE travel.receipt_edits (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  document_id uuid NOT NULL,
  original_revision integer NOT NULL,
  version integer NOT NULL,
  operation_id uuid NOT NULL,
  editor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  editor_name text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 300),
  previous_draft jsonb NOT NULL,
  draft jsonb NOT NULL,
  previous_name text NOT NULL,
  customer_name text NOT NULL CHECK (length(btrim(customer_name)) BETWEEN 1 AND 120),
  fields jsonb NOT NULL CHECK (jsonb_array_length(fields)>0),
  created_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  FOREIGN KEY (tenant_id,company_id,document_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id,company_id,document_id,original_revision)
    REFERENCES travel.ticket_revisions(tenant_id,company_id,document_id,revision) ON DELETE RESTRICT ON UPDATE RESTRICT,
  UNIQUE (tenant_id,company_id,document_id,version),
  UNIQUE (tenant_id,company_id,editor_id,operation_id)
);
ALTER TABLE travel.receipt_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE travel.receipt_edits FORCE ROW LEVEL SECURITY;
CREATE POLICY receipt_edit_scope ON travel.receipt_edits TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id))
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND editor_id=platform.current_actor_id());
CREATE TRIGGER protect_receipt_edits BEFORE UPDATE OR DELETE OR TRUNCATE ON travel.receipt_edits
  FOR EACH STATEMENT EXECUTE FUNCTION accounting.protect_posting_history();

-- Indexed lateral lookups keep a single effective row and leave the original revision available for audit.
CREATE VIEW travel.current_ticket_revisions WITH (security_invoker=true) AS
SELECT r.id,r.tenant_id,r.company_id,r.document_id,r.revision,coalesce(e.draft,r.draft) AS draft,
  r.created_at,r.collection_plan,r.account_labels
FROM travel.ticket_revisions r
LEFT JOIN LATERAL (
  SELECT x.draft FROM travel.receipt_edits x
  WHERE (x.tenant_id,x.company_id,x.document_id,x.original_revision)=(r.tenant_id,r.company_id,r.document_id,r.revision)
  ORDER BY x.version DESC LIMIT 1
) e ON true;
CREATE VIEW travel.current_issued_tickets WITH (security_invoker=true) AS
SELECT o.id,o.tenant_id,o.company_id,o.document_id,o.revision,o.line_number,
  coalesce(e.line->>'issuer',o.issuer) AS issuer,coalesce(e.line->>'ticketNumber',o.ticket_number) AS ticket_number
FROM travel.issued_ticket_occurrences o
LEFT JOIN LATERAL (
  SELECT x.draft->'lines'->(o.line_number-1) AS line FROM travel.receipt_edits x
  WHERE (x.tenant_id,x.company_id,x.document_id,x.original_revision)=(o.tenant_id,o.company_id,o.document_id,o.revision)
  ORDER BY x.version DESC LIMIT 1
) e ON true;
REVOKE ALL ON travel.receipt_edits, travel.current_ticket_revisions, travel.current_issued_tickets FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.receipt_edit_allowed(w travel.ticket_documents,subject text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT (accounting.journal_company_scope(w.tenant_id,w.company_id)
    AND w.kind='sale' AND w.status='posted' AND w.direct_posting
    AND w.prepared_by=platform.current_actor_id() AND w.prepared_subject=subject
    AND travel.ticket_visible(w,subject)
    AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['travel.ticketing.read','travel.ticketing.draft','travel.ticketing.cost',
      'travel.master.read','travel.ticketing.post']) p
      WHERE accounting.workflow_actor_has(w.tenant_id,w.company_id,w.prepared_by,subject,p) IS NOT TRUE)
    AND NOT EXISTS (SELECT 1 FROM travel.ticket_change_drafts d
      WHERE (d.tenant_id,d.company_id,d.sale_id)=(w.tenant_id,w.company_id,w.id))
    AND NOT EXISTS (SELECT 1 FROM travel.ticket_refund_revisions f
      WHERE (f.tenant_id,f.company_id,f.sale_id)=(w.tenant_id,w.company_id,w.id))
  ) IS TRUE
$$;

CREATE FUNCTION travel.receipt_edit_info(w travel.ticket_documents,subject text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'canEdit',travel.receipt_edit_allowed(w,subject),'canAdjustAmounts',false,'canAdjustCollection',false,
    'collected',(SELECT coalesce(sum(a.amount),0)::text FROM finance.ticket_receipt_allocations a
      WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)),
    'payments',CASE WHEN accounting.workflow_actor_has(w.tenant_id,w.company_id,platform.current_actor_id(),subject,'travel.ticketing.collect')
      THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('voucherId',v.id,'method',p.method,'account',x.name,
          'reference',p.reference,'valueDate',p.value_date,'amount',p.amount::text)
          ORDER BY v.id,p.line_number),'[]'::jsonb)
        FROM finance.ticket_receipt_allocations a
        JOIN travel.ticket_documents v ON (v.tenant_id,v.company_id,v.id)=(a.tenant_id,a.company_id,a.document_id)
        JOIN finance.ticket_receipt_payments p ON (p.tenant_id,p.company_id,p.document_id)=(v.tenant_id,v.company_id,v.id)
        JOIN accounting.accounts x ON (x.tenant_id,x.company_id,x.id)=(p.tenant_id,p.company_id,p.account_id)
        WHERE (a.tenant_id,a.company_id,a.item_id)=(w.tenant_id,w.company_id,w.id)
          AND v.status='posted' AND v.amount=a.amount AND travel.ticket_visible(v,subject)) ELSE '[]'::jsonb END,
    'changes',(SELECT coalesce(jsonb_agg(jsonb_build_object('version',e.version,'time',e.created_at,
        'editor',e.editor_name,'reason',e.reason,'fields',e.fields) ORDER BY e.version DESC),'[]'::jsonb)
      FROM travel.receipt_edits e
      WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id))
  )
$$;

CREATE FUNCTION travel.receipt_diff(old_name text,new_name text,prev jsonb,nxt jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  WITH fields AS (
    SELECT 0 AS seq,0 AS pos,'Customer name' AS label,old_name AS old_value,new_name AS new_value
    UNION ALL
    SELECT 0,f.pos,f.label,prev->>f.key,nxt->>f.key FROM (VALUES
      (1,'customerPhone','Customer phone'),(2,'travelDate','Travel date'),(3,'route','Route'),(4,'sector','Sector'),
      (5,'pnr','PNR'),(6,'invoiceReference','Tax invoice reference'),(7,'notes','Notes')) f(pos,key,label)
    UNION ALL
    SELECT l.idx,f.pos,'Ticket '||l.idx||' · '||f.label,prev->'lines'->(l.idx::int-1)->>f.key,l.item->>f.key
      FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(item,idx)
      CROSS JOIN (VALUES (1,'passenger','Passenger'),(2,'category','Category'),(3,'ticketNumber','Ticket number'),
        (4,'issuer','Issuer'),(5,'carrier','Carrier'),(6,'flight','Flight')) f(pos,key,label)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('label',label,'before',old_value,'after',new_value) ORDER BY seq,pos),'[]')
  FROM fields WHERE old_value IS DISTINCT FROM new_value
$$;

CREATE FUNCTION travel.correct_receipt(subject text,aal text,correlation text,requested uuid,input jsonb,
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
  nxt jsonb := input->'draft';
  old_name text;
  new_name text := btrim(input->>'customerName');
  why text := btrim(input->>'reason');
  ver integer;
  row_data record;
  orig jsonb;
  fields jsonb;
  editor_name text;
  allowed text[] := ARRAY['pnr','customerPhone','route','routeId','sector','travelDate','notes','invoiceReference','lines'];
  allowed_line text[] := ARRAY['passenger','category','issuer','ticketNumber','carrier','flight'];
BEGIN
  SELECT * INTO w FROM travel.ticket_documents WHERE (tenant_id,company_id,id)=(t,c,requested) FOR UPDATE;
  IF NOT FOUND OR travel.receipt_edit_allowed(w,subject) IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514';
  END IF;
  IF platform.workspace_assurance_satisfied(aal) IS NOT TRUE THEN
    RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF replayed THEN RETURN jsonb_build_object('id',w.id,'journalId',w.journal_id); END IF;
  SELECT * INTO e FROM travel.receipt_edits x WHERE (x.tenant_id,x.company_id,x.document_id)=(t,c,w.id)
    ORDER BY x.version DESC LIMIT 1;
  ver:=coalesce(e.version,w.version);
  IF ver IS DISTINCT FROM (input->>'expectedVersion')::int THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_CONFLICT' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(e.draft,r.draft),coalesce(e.customer_name,p.name) INTO STRICT prev,old_name
    FROM travel.ticket_revisions r JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
    WHERE (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision);
  IF input ? 'collectionPlan' THEN RAISE EXCEPTION 'RECEIPT_EDIT_PAYMENT' USING ERRCODE='23514'; END IF;
  IF input->'correctReceipt' IS DISTINCT FROM 'true'::jsonb OR
     input-ARRAY['operationId','draft','correctReceipt','customerName','reason','expectedVersion']<>'{}'::jsonb
     OR coalesce(length(why),0) NOT BETWEEN 10 AND 300 OR coalesce(length(new_name),0) NOT BETWEEN 1 AND 120
     OR nxt-allowed IS DISTINCT FROM prev-allowed
     OR jsonb_typeof(nxt->'lines') IS DISTINCT FROM 'array'
     OR jsonb_array_length(nxt->'lines') IS DISTINCT FROM jsonb_array_length(prev->'lines')
     OR coalesce(length(btrim(nxt->>'pnr')),0) NOT BETWEEN 1 AND 35
     OR coalesce(length(btrim(nxt->>'sector')),0) NOT BETWEEN 1 AND 80
     OR coalesce(length(nxt->>'notes'),0)>500 OR coalesce(length(nxt->>'invoiceReference'),0)>100
     OR (nxt->>'customerPhone' IS NOT NULL AND (length(nxt->>'customerPhone')>35 OR nxt->>'customerPhone' !~ '^\+?[0-9(). -]+$'
       OR length(regexp_replace(nxt->>'customerPhone','[^0-9]','','g')) NOT BETWEEN 7 AND 15)) OR coalesce(length(nxt->>'route'),0)>80
     OR (nxt->>'travelDate')::date IS NULL OR ((nxt->>'travelDate')::date)::text<>nxt->>'travelDate' THEN
    RAISE EXCEPTION 'RECEIPT_EDIT_LOCKED' USING ERRCODE='23514';
  END IF;
  IF nxt->>'routeId' IS NOT NULL THEN
    IF nxt->>'routeId'=prev->>'routeId' THEN
      nxt:=nxt || jsonb_build_object('route',prev->>'route','sector',prev->>'sector');
    ELSE
      SELECT nxt || jsonb_build_object('route',r.name,'sector',r.sector) INTO nxt FROM travel.ticket_master_entries r
        WHERE (r.tenant_id,r.company_id,r.kind,r.id)=(t,c,'route',(nxt->>'routeId')::uuid) AND r.active;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  FOR row_data IN SELECT * FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY l(item,idx) LOOP
    orig:=prev->'lines'->(row_data.idx::int-1);
    IF row_data.item-allowed_line IS DISTINCT FROM orig-allowed_line THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_FINANCIAL' USING ERRCODE='23514';
    END IF;
    IF coalesce(row_data.item->>'ticketNumber','') !~ '^[0-9]{8,18}$'
       OR coalesce(row_data.item->>'carrier','') !~ '^[A-Z0-9]{2,3}$'
       OR coalesce(row_data.item->>'issuer','') !~ '^[A-Z0-9]{2,3}$'
       OR coalesce(row_data.item->>'category','') NOT IN ('adult','child','infant')
       OR coalesce(length(row_data.item->>'flight'),0)>16
       OR coalesce(length(btrim(row_data.item->>'passenger')),0) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'RECEIPT_EDIT_LOCKED' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT FROM travel.issued_ticket_occurrences o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
        (t,c,row_data.item->>'issuer',row_data.item->>'ticketNumber') AND o.document_id<>w.id)
       OR EXISTS (SELECT FROM travel.current_issued_tickets o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
        (t,c,row_data.item->>'issuer',row_data.item->>'ticketNumber') AND o.document_id<>w.id) THEN
      RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM jsonb_array_elements(nxt->'lines') x GROUP BY x->>'issuer',x->>'ticketNumber' HAVING count(*)>1)
    THEN RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514'; END IF;
  fields:=travel.receipt_diff(old_name,new_name,prev,nxt);
  IF fields='[]'::jsonb THEN RAISE EXCEPTION 'RECEIPT_EDIT_EMPTY' USING ERRCODE='23514'; END IF;
  SELECT nullif(btrim(identity->'user'->>'displayName'),'') INTO editor_name
    FROM platform.resolve_user_memberships('supabase',subject) identity WHERE identity->'user'->>'id'=actor::text;
  IF editor_name IS NULL THEN RAISE EXCEPTION 'RECEIPT_EDIT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
  INSERT INTO travel.receipt_edits(id,tenant_id,company_id,document_id,original_revision,version,operation_id,editor_id,editor_name,
    reason,previous_draft,draft,previous_name,customer_name,fields)
  VALUES(accounting.journal_uuid_v7(),t,c,w.id,w.revision,ver+1,op,actor,editor_name,why,prev,nxt,old_name,new_name,fields);
  INSERT INTO audit.ticketing_events(id,tenant_id,company_id,document_id,actor_id,action,correlation,operation_id,fingerprint,review)
    VALUES(accounting.journal_uuid_v7(),t,c,w.id,actor,'correct-receipt',correlation,op,fingerprint,jsonb_build_object('version',ver+1));
  PERFORM travel.ticket_bump(t,c);
  RETURN jsonb_build_object('id',w.id,'journalId',w.journal_id);
END $$;

CREATE FUNCTION travel.guard_corrected_ticket() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM travel.receipt_edits e WHERE (e.tenant_id,e.company_id)=(NEW.tenant_id,NEW.company_id)) AND
    EXISTS (SELECT 1 FROM travel.current_issued_tickets o WHERE (o.tenant_id,o.company_id,o.issuer,o.ticket_number)=
     (NEW.tenant_id,NEW.company_id,NEW.issuer,NEW.ticket_number) AND o.document_id<>NEW.document_id) THEN
    RAISE EXCEPTION 'TICKET_DUPLICATE_OCCURRENCE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_corrected_ticket BEFORE INSERT ON travel.issued_ticket_occurrences
  FOR EACH ROW EXECUTE FUNCTION travel.guard_corrected_ticket();
REVOKE ALL ON FUNCTION travel.receipt_edit_allowed(travel.ticket_documents,text),
  travel.receipt_edit_info(travel.ticket_documents,text),travel.receipt_diff(text,text,jsonb,jsonb),
  travel.correct_receipt(text,text,text,uuid,jsonb,text,boolean),travel.guard_corrected_ticket() FROM PUBLIC,erp_app_runtime;


-- Keep the original commands and financial evidence bound to the original rows. Only
-- project effective values into the explicit operational/reporting readers below.
DO $migration$
DECLARE
  target record;
  def text;
  old_def text;
BEGIN
  FOR target IN SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='travel' AND p.proname IN ('ticketing_read_before_branch','ticketing_write','ticket_document_view',
      'ticket_issuance_summary','ticket_compare','sale_receipt_register','ticket_refund_record','ticket_refund_draft',
      'refund_pricing','ticket_refund_compare','dashboard_sales_insights','cash_customer_profile','cash_customer_contact'))
      OR (n.nspname='business' AND p.proname='exception_candidates_bound')
  LOOP
    old_def:=pg_get_functiondef(target.oid);
    def:=old_def;
    IF target.proname='ticketing_write' THEN
      def:=replace(def,$a$IF action_name='collection-policy' THEN$a$,$b$IF action_name='correct-receipt' THEN
    RETURN travel.correct_receipt(subject,aal,correlation,requested,input,fingerprint,prior.id IS NOT NULL);
  END IF;
  IF action_name='collection-policy' THEN$b$);
    ELSIF target.proname='ticket_document_view' THEN
      def:=replace(def,$a$'customer',p.name$a$,$b$'customer',coalesce((SELECT e.customer_name FROM travel.receipt_edits e
        WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id)
        ORDER BY e.version DESC LIMIT 1),p.name)$b$);
      def:=replace(def,$a$'version',w.version$a$,$b$'version',coalesce((SELECT max(e.version) FROM travel.receipt_edits e
        WHERE (e.tenant_id,e.company_id,e.document_id)=(w.tenant_id,w.company_id,w.id)),w.version)$b$);
    ELSE
      def:=replace(replace(def,' travel.ticket_revisions ',' travel.current_ticket_revisions '),
        ' travel.issued_ticket_occurrences ',' travel.current_issued_tickets ');
      IF target.proname='ticketing_read_before_branch' THEN
        def:=replace(def,$a$'paymentHistory',$a$,$b$'receiptEdit',CASE WHEN w.kind='sale' AND w.status='posted' AND can_cost
        AND accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN travel.receipt_edit_info(w,subject) END,
      'paymentHistory',$b$);
        def:=replace(def,$a$concat_ws(' ',p.name,p.code,CASE WHEN accounting.workflow_actor_has$a$,
          $b$concat_ws(' ',p.name,(SELECT e.customer_name FROM travel.receipt_edits e
            WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,d.id) ORDER BY e.version DESC LIMIT 1),
          p.code,CASE WHEN accounting.workflow_actor_has$b$);
      ELSIF target.proname='sale_receipt_register' THEN
        def:=replace(def,'SELECT d AS document,r.draft,p.name,',
          'SELECT d AS document,r.draft,coalesce((SELECT e.customer_name FROM travel.receipt_edits e
             WHERE (e.tenant_id,e.company_id,e.document_id)=(d.tenant_id,d.company_id,d.id)
             ORDER BY e.version DESC LIMIT 1),p.name) AS name,');
      END IF;
    END IF;
    IF def=old_def OR (target.proname='ticketing_read_before_branch' AND strpos(def,'travel.receipt_edit_info')=0)
       OR (target.proname IN ('ticket_document_view','sale_receipt_register') AND strpos(def,'e.customer_name')=0)
    THEN RAISE EXCEPTION 'Unexpected definition for %',target.oid::regprocedure; END IF;
    EXECUTE def;
  END LOOP;
END $migration$;
COMMIT;
