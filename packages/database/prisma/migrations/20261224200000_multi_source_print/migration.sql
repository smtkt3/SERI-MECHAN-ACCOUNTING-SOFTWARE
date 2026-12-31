-- One customer obligation per receipt, one supplier obligation for each booking.
BEGIN;
ALTER TABLE finance.ticket_open_items
  ADD COLUMN booking_index integer NOT NULL DEFAULT 0 CHECK (booking_index>=0 AND (kind='payable' OR booking_index=0)),
  DROP CONSTRAINT ticket_open_items_tenant_id_company_id_document_id_kind_key,
  ADD CONSTRAINT ticket_open_booking_key UNIQUE (tenant_id,company_id,document_id,kind,booking_index);

CREATE FUNCTION travel.booking(d jsonb, n integer) RETURNS jsonb LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog AS $$
 SELECT CASE WHEN n=0 THEN d ELSE d->'extraBookings'->(n-1) END
$$;
CREATE FUNCTION travel.booking_no(d jsonb, idx int) RETURNS integer LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog AS $$
 SELECT coalesce((d->'lines'->idx->>'bookingIndex')::integer,0)
$$;
CREATE FUNCTION travel.booking_text(d jsonb, k text) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog AS $$
 SELECT concat_ws(' / ',d->>k,(SELECT string_agg(x->>k,' / ' ORDER BY ord) FROM jsonb_array_elements(d->'extraBookings') WITH ORDINALITY b(x,ord)))
$$;
CREATE FUNCTION travel.booking_payable(t uuid,c uuid,doc uuid,idx int) RETURNS uuid LANGUAGE sql STABLE
SET search_path=pg_catalog AS $$
 SELECT i.id FROM finance.ticket_open_items i JOIN travel.ticket_documents d
   ON (d.tenant_id,d.company_id,d.id)=(t,c,doc)
 JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,doc,d.revision)
 WHERE (i.tenant_id,i.company_id,i.document_id,i.kind,i.booking_index)=(t,c,doc,'payable',travel.booking_no(r.draft,idx))
$$;
REVOKE ALL ON FUNCTION travel.booking(jsonb,int),travel.booking_no(jsonb,int),travel.booking_text(jsonb,text),
 travel.booking_payable(uuid,uuid,uuid,int) FROM PUBLIC,erp_app_runtime;

-- Preserve the original single-source and historical as-of calculations.
CREATE OR REPLACE VIEW finance.current_ticket_open_items AS
 SELECT i.id,i.tenant_id,i.company_id,i.document_id,i.party_id,i.kind,i.purpose,i.control_account_id,i.accounting_date,i.due_date,
 coalesce(CASE WHEN i.kind='receivable' THEN p.sale_amount
  WHEN EXISTS (SELECT FROM finance.ticket_open_items sibling WHERE (sibling.tenant_id,sibling.company_id,sibling.document_id)=(i.tenant_id,i.company_id,i.document_id) AND sibling.booking_index>0)
  THEN i.amount+coalesce((SELECT sum(e.cost) FROM travel.receipt_services e
    WHERE (e.tenant_id,e.company_id,e.document_id)=(i.tenant_id,i.company_id,i.document_id)
      AND travel.booking_payable(i.tenant_id,i.company_id,i.document_id,e.line_index::int)=i.id),0)
  ELSE p.supplier_amount END,i.amount)::numeric(20,4) AS amount
 FROM finance.ticket_open_items i LEFT JOIN travel.receipt_prices p ON
   (p.tenant_id,p.company_id,p.document_id)=(i.tenant_id,i.company_id,i.document_id);

CREATE OR REPLACE VIEW travel.refund_offsets AS
 SELECT r.tenant_id,r.company_id,r.id,r.sale_id AS document_id,i.id AS item_id,(r.draft->>'entryDate')::date AS accounting_date,
 CASE WHEN i.kind='receivable' THEN (r.breakdown->>'dueOffset')::numeric ELSE (r.breakdown->>'supplierOffset')::numeric END AS amount
 FROM travel.ticket_refund_revisions r JOIN finance.ticket_open_items i ON
 (i.tenant_id,i.company_id,i.document_id)=(r.tenant_id,r.company_id,r.sale_id)
 WHERE r.status='posted' AND (i.kind='receivable' OR i.id=travel.booking_payable(r.tenant_id,r.company_id,r.sale_id,(r.draft#>>'{tickets,0}')::int-1));

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('accounting.confirmed_sale_policy'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  claims jsonb;$before$)=0 THEN RAISE EXCEPTION 'Unexpected accounting.confirmed_sale_policy definition at   claims jsonb;'; END IF;
  body:=replace(body,$before$  claims jsonb;$before$,$after$  claims jsonb;
  sub_rule jsonb; first_rule jsonb; parts jsonb:='[]'; part jsonb;$after$);
  IF strpos(body,$before$  -- Companies that have never approved$before$)=0 THEN RAISE EXCEPTION 'Unexpected accounting.confirmed_sale_policy definition at   -- Companies that have n'; END IF;
  body:=replace(body,$before$  -- Companies that have never approved$before$,$after$  IF draft ? 'extraBookings' THEN
    IF jsonb_array_length(draft->'extraBookings')<1 OR draft->>'bookingType' IS NULL
      OR EXISTS (SELECT FROM jsonb_array_elements(draft->'lines') l WHERE coalesce((l->>'bookingIndex')::int,0) NOT BETWEEN 0 AND jsonb_array_length(draft->'extraBookings'))
      OR EXISTS (SELECT FROM jsonb_array_elements(draft->'lines') l WHERE l ? 'passengerKey' GROUP BY l->>'passengerKey'
         HAVING count(DISTINCT (l->>'passenger',l->>'category'))>1 OR count(*)<>count(DISTINCT coalesce((l->>'bookingIndex')::int,0))) THEN
      RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514';
    END IF;
    FOR idx IN 0..jsonb_array_length(draft->'extraBookings') LOOP
      part:=travel.booking(draft,idx);
      IF idx>0 AND (part-ARRAY['sourceId','purchaseSource','routeId','route','pnr','sector','travelDate']<>'{}' OR part->>'travelDate' IS NULL)
        THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
      part:=(draft||part)-'extraBookings'-'secondaryPhone'||jsonb_build_object('lines',
        (SELECT jsonb_agg(x ORDER BY ord) FROM jsonb_array_elements(draft->'lines') WITH ORDINALITY l(x,ord) WHERE coalesce((x->>'bookingIndex')::int,0)=idx));
      IF jsonb_typeof(part->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'TICKET_DOCUMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
      PERFORM travel.receipt_booking_snapshot(part);
      sub_rule:=accounting.confirmed_sale_policy(t,c,actor,subject,part);
      IF sub_rule IS NULL OR (idx>0 AND sub_rule->>'policyId' IS DISTINCT FROM first_rule->>'policyId')
        THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
      IF idx=0 THEN first_rule:=sub_rule; END IF;
      parts:=parts||jsonb_build_array(sub_rule);
    END LOOP;
    RETURN first_rule||jsonb_build_object('reference',accounting.journal_effect_digest(parts));
  END IF;
  -- Companies that have never approved$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.receipt_booking_snapshot'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$    OR (d->>'bookingType'='FIT' AND jsonb_array_length(d->'lines')>9)$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_booking_snapshot definition at 15'; END IF;
  body:=replace(body,$before$    OR (d->>'bookingType'='FIT' AND jsonb_array_length(d->'lines')>9)$before$,$after$    OR (d->>'bookingType'='FIT' AND (SELECT count(DISTINCT coalesce(l->>'passengerKey',n::text)) FROM jsonb_array_elements(d->'lines') WITH ORDINALITY f(l,n))>9)$after$);
  IF strpos(body,$before$    OR (extra IS NOT NULL AND (extra !~ '^\+[1-9][0-9]{6,14}$' OR split_part(path,'/',3)=''))$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_booking_snapshot definition at 19'; END IF;
  body:=replace(body,$before$    OR (extra IS NOT NULL AND (extra !~ '^\+[1-9][0-9]{6,14}$' OR split_part(path,'/',3)=''))$before$,$after$    OR (extra IS NOT NULL AND (extra !~ '^\+[1-9][0-9]{6,14}$' OR (NOT d ? 'extraBookings' AND split_part(path,'/',3)='')))$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_master_snapshot'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  previous jsonb;$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_master_snapshot definition at 7'; END IF;
  body:=replace(body,$before$  previous jsonb;$before$,$after$  previous jsonb;
  part jsonb; snapped jsonb:='[]'; sub jsonb;$after$);
  IF strpos(body,$before$  NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_master_snapshot definition at 40'; END IF;
  body:=replace(body,$before$  NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$before$,$after$  IF NEW.draft ? 'extraBookings' THEN
    FOR part IN SELECT value FROM jsonb_array_elements(NEW.draft->'extraBookings') LOOP
      SELECT * INTO entry FROM travel.ticket_master_entries WHERE
        (tenant_id,company_id,id,kind,active)=(NEW.tenant_id,NEW.company_id,(part->>'sourceId')::uuid,'source',true) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
      part:=part||jsonb_build_object('purchaseSource',entry.name);
      IF part ? 'routeId' THEN
        SELECT * INTO entry FROM travel.ticket_master_entries WHERE
          (tenant_id,company_id,id,kind,active)=(NEW.tenant_id,NEW.company_id,(part->>'routeId')::uuid,'route',true) FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'TICKET_MASTER_UNAVAILABLE' USING ERRCODE='23514'; END IF;
        part:=part||jsonb_build_object('sector',entry.sector);
      END IF;
      sub:=travel.receipt_booking_snapshot(part||jsonb_build_object('bookingType',NEW.draft->>'bookingType','lines',
        (SELECT jsonb_agg(l ORDER BY n) FROM jsonb_array_elements(NEW.draft->'lines') WITH ORDINALITY f(l,n)
          WHERE (l->>'bookingIndex')::int=jsonb_array_length(snapped)+1)));
      snapped:=snapped||jsonb_build_array(sub-'lines'-'bookingType');
    END LOOP;
    NEW.draft:=jsonb_set(NEW.draft,'{extraBookings}',snapped);
  END IF;
  NEW.draft:=travel.receipt_booking_snapshot(NEW.draft);$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_prepare'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$DECLARE$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition at 5'; END IF;
  body:=replace(body,$before$DECLARE$before$,$after$DECLARE
  legs jsonb:='[]'; leg_item uuid; leg_supplier uuid; leg_cost numeric;$after$);
  IF strpos(body,$before$    );$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition at 110'; END IF;
  body:=replace(body,$before$    );$before$,$after$    );
    IF draft ? 'extraBookings' THEN
      entries:=entries-3;
      FOR idx IN 0..jsonb_array_length(draft->'extraBookings') LOOP
        leg_item:=CASE WHEN idx=0 THEN supplier_item ELSE accounting.journal_uuid_v7() END;
        leg_supplier:=(policy.policy_payload#>'{ticketDirectSaleV1,sources}'->(travel.booking(draft,idx)->>'sourceId')->>'supplierId')::uuid;
        SELECT sum(travel.ticket_amount(l->>'cost')) INTO leg_cost FROM jsonb_array_elements(draft->'lines') l WHERE coalesce((l->>'bookingIndex')::int,0)=idx;
        IF leg_supplier IS NULL OR leg_cost IS NULL OR leg_cost<=0 OR (idx=0 AND leg_supplier<>(draft->>'supplierId')::uuid)
         THEN RAISE EXCEPTION 'TICKET_DIRECT_SOURCE_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
        legs:=legs||jsonb_build_array(jsonb_build_object('id',leg_item,'supplier',leg_supplier,'amount',leg_cost,'idx',idx));
        entries:=entries||jsonb_build_array(travel.ticket_line('credit',w.currency,leg_cost,'liability',jsonb_build_object('kind','control','purpose','trade_payables','scopeQualifier','default'),'ticket_supplier',leg_item));
      END LOOP;
    END IF;$after$);
  IF strpos(body,$before$          AND sale.currency=w.currency AND sale.payable_item_id=item.id AND item.purpose='trade_payables'$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition at 215'; END IF;
  body:=replace(body,$before$          AND sale.currency=w.currency AND sale.payable_item_id=item.id AND item.purpose='trade_payables'$before$,$after$          AND sale.currency=w.currency AND line.subledger_type='ticket_supplier' AND line.subledger_id=item.id::text AND item.purpose='trade_payables'$after$);
  IF strpos(body,$before$    'ticketCount',n,'supplierItem',supplier_item,'arPurpose',ar_purpose);$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_prepare definition at 274'; END IF;
  body:=replace(body,$before$    'ticketCount',n,'supplierItem',supplier_item,'arPurpose',ar_purpose);$before$,$after$    'bookings',legs,'ticketCount',n,'supplierItem',supplier_item,'arPurpose',ar_purpose);$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticketing_write'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$    draft := input->'draft';$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition at 212'; END IF;
  body:=replace(body,$before$    draft := input->'draft';$before$,$after$    draft := input->'draft';
    IF draft ? 'extraBookings' AND NOT record_receipt THEN RAISE EXCEPTION 'TICKET_DIRECT_POLICY_INACTIVE' USING ERRCODE='23514'; END IF;$after$);
  IF strpos(body,$before$          INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,accounting_date,due_date,amount)
            SELECT w.id,t,c,w.id,w.customer_id,'receivable',(prepared->>'arPurpose')::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->0->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'amount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
            UNION ALL
            SELECT w.payable_item_id,t,c,w.id,p.id,'payable','trade_payables'::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->3->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'supplierAmount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid);$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_write definition at 437'; END IF;
  body:=replace(body,$before$          INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,accounting_date,due_date,amount)
            SELECT w.id,t,c,w.id,w.customer_id,'receivable',(prepared->>'arPurpose')::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->0->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'amount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
            UNION ALL
            SELECT w.payable_item_id,t,c,w.id,p.id,'payable','trade_payables'::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->3->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'supplierAmount')::numeric
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid);$before$,$after$          INSERT INTO finance.ticket_open_items(id,tenant_id,company_id,document_id,party_id,kind,purpose,control_account_id,accounting_date,due_date,amount,booking_index)
            SELECT w.id,t,c,w.id,w.customer_id,'receivable',(prepared->>'arPurpose')::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->0->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'amount')::numeric,0
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,w.customer_id)
            UNION ALL
            SELECT w.payable_item_id,t,c,w.id,p.id,'payable','trade_payables'::accounting.control_account_purpose,
              (prepared->'effect'->'lines'->3->>'account_id')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(prepared->>'supplierAmount')::numeric,0
              FROM travel.ticket_parties p WHERE (p.tenant_id,p.company_id,p.id)=(t,c,(draft->>'supplierId')::uuid)
                AND NOT draft ? 'extraBookings'
            UNION ALL
            SELECT (leg->>'id')::uuid,t,c,w.id,p.id,'payable','trade_payables'::accounting.control_account_purpose,
              (prepared#>>'{effect,lines,3,account_id}')::uuid,w.accounting_date,w.accounting_date+p.terms_days,(leg->>'amount')::numeric,(leg->>'idx')::int
              FROM jsonb_array_elements(prepared->'bookings') leg JOIN travel.ticket_parties p
               ON (p.tenant_id,p.company_id,p.id)=(t,c,(leg->>'supplier')::uuid);$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_document_commit'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$        AND i.kind='payable' AND i.amount=w.supplier_amount)$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_document_commit definition at 22'; END IF;
  body:=replace(body,$before$        AND i.kind='payable' AND i.amount=w.supplier_amount)$before$,$after$             AND i.kind='payable' AND i.booking_index=0)
        OR w.supplier_amount IS DISTINCT FROM (SELECT sum(i.amount) FROM finance.ticket_open_items i WHERE
          (i.tenant_id,i.company_id,i.document_id,i.kind)=(w.tenant_id,w.company_id,w.id,'payable'))$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_remaining'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$      WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND e.day>as_of),0) - coalesce((SELECT sum(amount) FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) - coalesce((SELECT sum(amount) FROM finance.dated_ticket_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_remaining definition at 9'; END IF;
  body:=replace(body,$before$      WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND e.day>as_of),0) - coalesce((SELECT sum(amount) FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) - coalesce((SELECT sum(amount) FROM finance.dated_ticket_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)$before$,$after$      WHERE (i.tenant_id,i.company_id,i.id)=(t,c,item) AND (i.kind='receivable' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int)) AND e.day>as_of),0) - coalesce((SELECT sum(amount) FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0) - coalesce((SELECT sum(amount) FROM finance.dated_ticket_allocations WHERE (tenant_id,company_id,item_id)=(t,c,item) AND accounting_date<=as_of),0)$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_open_balances'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.day>as_of$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_open_balances definition at 10'; END IF;
  body:=replace(body,$before$      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.day>as_of$before$,$after$      WHERE (e.tenant_id,e.company_id)=(t,c) AND e.day>as_of AND (i.kind='receivable' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int))$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_statement'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$      WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)) ex ON true$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition at 17'; END IF;
  body:=replace(body,$before$      WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id)) ex ON true$before$,$after$      WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,i.document_id) AND (i.kind='receivable' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int))) ex ON true$after$);
  IF strpos(body,$before$    WHERE e.day<=as_of AND (CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)<>0$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_statement definition at 23'; END IF;
  body:=replace(body,$before$    WHERE e.day<=as_of AND (CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)<>0$before$,$after$    WHERE e.day<=as_of AND (CASE WHEN i.kind='receivable' THEN e.sell ELSE e.cost END)<>0 AND (i.kind='receivable' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int))$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_supplier_capacity'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$   UNION ALL SELECT from_day,0::numeric$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_supplier_capacity definition at 12'; END IF;
  body:=replace(body,$before$   UNION ALL SELECT from_day,0::numeric$before$,$after$   UNION ALL SELECT accounting_date,amount FROM travel.refund_offsets WHERE (tenant_id,company_id,item_id)=(t,c,item)
   UNION ALL SELECT from_day,0::numeric$after$);
  IF strpos(body,$before$     WHERE (e.tenant_id,e.company_id,i.id)=(t,c,item) AND e.day>closing.day),0)),min(settled) FROM closing WHERE day>=from_day$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_supplier_capacity definition at 19'; END IF;
  body:=replace(body,$before$     WHERE (e.tenant_id,e.company_id,i.id)=(t,c,item) AND e.day>closing.day),0)),min(settled) FROM closing WHERE day>=from_day$before$,$after$     WHERE (e.tenant_id,e.company_id,i.id)=(t,c,item) AND (i.kind='receivable' OR i.id=travel.booking_payable(t,c,i.document_id,e.line_index::int)) AND e.day>closing.day),0)),min(settled) FROM closing WHERE day>=from_day$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.refund_pricing'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$ SELECT draft INTO STRICT original FROM travel.current_ticket_revisions WHERE (tenant_id,company_id,document_id,revision)=(t,c,sale.id,sale.revision);$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_pricing definition at 12'; END IF;
  body:=replace(body,$before$ SELECT draft INTO STRICT original FROM travel.current_ticket_revisions WHERE (tenant_id,company_id,document_id,revision)=(t,c,sale.id,sale.revision);$before$,$after$ SELECT draft INTO STRICT original FROM travel.current_ticket_revisions WHERE (tenant_id,company_id,document_id,revision)=(t,c,sale.id,sale.revision);
 IF (SELECT count(DISTINCT travel.booking_no(original,n::int-1)) FROM jsonb_array_elements_text(d->'tickets') n)>1 THEN
   RAISE EXCEPTION 'REFUND_PRICING_INVALID' USING ERRCODE='23514';
 END IF;$after$);
  IF strpos(body,$before$sale.payable_item_id$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_pricing definition at sale.payable_item_id'; END IF;
  body:=replace(body,$before$sale.payable_item_id$before$,$after$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.refund_review'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$sale.payable_item_id$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.refund_review definition at sale.payable_item_id'; END IF;
  body:=replace(body,$before$sale.payable_item_id$before$,$after$travel.booking_payable(t,c,sale.id,(d#>>'{tickets,0}')::int-1)$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_refund_draft'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$          'issuer',ticket.line->>'issuer','carrier',ticket.line->>'carrier','passenger',ticket.line->>'passenger',$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_refund_draft definition at 75'; END IF;
  body:=replace(body,$before$          'issuer',ticket.line->>'issuer','carrier',ticket.line->>'carrier','passenger',ticket.line->>'passenger',$before$,$after$          'issuer',ticket.line->>'issuer','carrier',ticket.line->>'carrier','passenger',ticket.line->>'passenger',
          'bookingIndex',travel.booking_no(r.draft,(line_no-1)::int),'source',travel.booking(r.draft,travel.booking_no(r.draft,(line_no-1)::int))->>'purchaseSource',$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.post_ticket_service'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.payable_item_id) FOR UPDATE;$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.post_ticket_service definition at 114'; END IF;
  body:=replace(body,$before$  SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,w.payable_item_id) FOR UPDATE;$before$,$after$  SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,travel.booking_payable(t,c,w.id,idx)) FOR UPDATE;$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_service_policy'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_service_policy definition at 26'; END IF;
  body:=replace(body,$before$  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($before$,$after$  IF policy IS NULL OR EXISTS (SELECT FROM finance.ticket_open_items oi JOIN config.accounting_policy_versions v
    ON (v.tenant_id,v.company_id,v.id)=(t,c,policy)
    WHERE (oi.tenant_id,oi.company_id,oi.document_id,oi.kind)=(t,c,w.id,'payable') AND oi.booking_index>0
     AND oi.party_id::text IS DISTINCT FROM v.policy_payload#>'{ticketDirectSaleV1,sources}'->(travel.booking(orig,oi.booking_index)->>'sourceId')->>'supplierId') OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.receipt_adjustment_policy'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_adjustment_policy definition at 27'; END IF;
  body:=replace(body,$before$  IF policy IS NULL OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($before$,$after$  IF policy IS NULL OR EXISTS (SELECT FROM finance.ticket_open_items oi JOIN config.accounting_policy_versions v
    ON (v.tenant_id,v.company_id,v.id)=(t,c,policy)
    WHERE (oi.tenant_id,oi.company_id,oi.document_id,oi.kind)=(t,c,w.id,'payable') AND oi.booking_index>0
     AND oi.party_id::text IS DISTINCT FROM v.policy_payload#>'{ticketDirectSaleV1,sources}'->(travel.booking(orig,oi.booking_index)->>'sourceId')->>'supplierId') OR rule->>'supplierId' IS DISTINCT FROM (SELECT i.party_id::text FROM finance.ticket_open_items i WHERE (i.tenant_id,i.company_id,i.id)=(t,c,w.payable_item_id)) OR NOT EXISTS ($after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.receipt_control'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$   IF cost_delta<>0 AND EXISTS(SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.payable_item_id))$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition at 271'; END IF;
  body:=replace(body,$before$   IF cost_delta<>0 AND EXISTS(SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.payable_item_id))$before$,$after$   IF cost_delta<>0 AND EXISTS(SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,travel.booking_payable(t,c,w.id,idx)))$after$);
  IF strpos(body,$before$  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.receipt_control definition at 339'; END IF;
  body:=replace(body,$before$  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;$before$,$after$  FOR leg IN
    SELECT travel.booking_payable(t,c,w.id,(ord-1)::int) AS payable,sum((l->>'cost')::numeric-(prev->'lines'->((ord-1)::int)->>'cost')::numeric) AS delta
     FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY src(l,ord)
     GROUP BY 1 ORDER BY 1
  LOOP
    IF leg.delta=0 THEN CONTINUE; END IF;
    SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,leg.payable) FOR UPDATE;
    IF EXISTS (SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,leg.payable))
       THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(leg.delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(leg.delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END LOOP;$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.apply_receipt_difference'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.apply_receipt_difference definition at 80'; END IF;
  body:=replace(body,$before$  IF cost_delta<>0 THEN
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(cost_delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN cost_delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(cost_delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END IF;$before$,$after$  FOR leg IN
    SELECT travel.booking_payable(t,c,w.id,(ord-1)::int) AS payable,sum((l->>'cost')::numeric-(prev->'lines'->((ord-1)::int)->>'cost')::numeric) AS delta
     FROM jsonb_array_elements(nxt->'lines') WITH ORDINALITY src(l,ord)
     GROUP BY 1 ORDER BY 1
  LOOP
    IF leg.delta=0 THEN CONTINUE; END IF;
    SELECT * INTO STRICT ap FROM finance.ticket_open_items WHERE (tenant_id,company_id,id)=(t,c,leg.payable) FOR UPDATE;
    IF EXISTS (SELECT FROM finance.ticket_supplier_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,leg.payable))
       THEN RAISE EXCEPTION 'CORRECTION_INELIGIBLE' USING ERRCODE='23514'; END IF;
    entries:=entries||jsonb_build_array(
     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'debit' ELSE 'credit' END,w.currency,abs(leg.delta),'expense',jsonb_build_object('kind','account','accountId',settings->>'costAccountId')),
     travel.ticket_line(CASE WHEN leg.delta>0 THEN 'credit' ELSE 'debit' END,w.currency,abs(leg.delta),'liability',jsonb_build_object('kind','control','purpose',ap.purpose,'scopeQualifier','default'),'ticket_supplier',ap.id));
  END LOOP;$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticket_compare'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$      'ticketNumber',o.ticket_number,'issuer',o.issuer,'source',r.draft->>'purchaseSource',$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_compare definition at 58'; END IF;
  body:=replace(body,$before$      'ticketNumber',o.ticket_number,'issuer',o.issuer,'source',r.draft->>'purchaseSource',$before$,$after$      'ticketNumber',o.ticket_number,'issuer',o.issuer,'source',travel.booking(r.draft,travel.booking_no(r.draft,o.line_number::int-1))->>'purchaseSource',$after$);
  IF strpos(body,$before$        'master:'||(r.draft->>'sourceId'),'legacy:'||(r.draft->>'purchaseSource')))$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticket_compare definition at 69'; END IF;
  body:=replace(body,$before$        'master:'||(r.draft->>'sourceId'),'legacy:'||(r.draft->>'purchaseSource')))$before$,$after$        'master:'||(travel.booking(r.draft,travel.booking_no(r.draft,o.line_number::int-1))->>'sourceId'),'legacy:'||(travel.booking(r.draft,travel.booking_no(r.draft,o.line_number::int-1))->>'purchaseSource')))$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.sale_receipt_register'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$        AND (filters->>'sector' IS NULL OR strpos(lower(r.draft->>'sector'),lower(filters->>'sector'))>0)
        AND (filters->>'source' IS NULL OR strpos(lower(r.draft->>'purchaseSource'),lower(filters->>'source'))>0)
        AND (filters->>'pnr' IS NULL OR strpos(lower(r.draft->>'pnr'),lower(filters->>'pnr'))>0)$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.sale_receipt_register definition at 66'; END IF;
  body:=replace(body,$before$        AND (filters->>'sector' IS NULL OR strpos(lower(r.draft->>'sector'),lower(filters->>'sector'))>0)
        AND (filters->>'source' IS NULL OR strpos(lower(r.draft->>'purchaseSource'),lower(filters->>'source'))>0)
        AND (filters->>'pnr' IS NULL OR strpos(lower(r.draft->>'pnr'),lower(filters->>'pnr'))>0)$before$,$after$        AND (filters->>'sector' IS NULL OR strpos(lower(travel.booking_text(r.draft,'sector')),lower(filters->>'sector'))>0)
        AND (filters->>'source' IS NULL OR strpos(lower(travel.booking_text(r.draft,'purchaseSource')),lower(filters->>'source'))>0)
        AND (filters->>'pnr' IS NULL OR strpos(lower(travel.booking_text(r.draft,'pnr')),lower(filters->>'pnr'))>0)$after$);
  IF strpos(body,$before$        'sector',p.draft->>'sector','source',p.draft->>'purchaseSource','pnr',p.draft->>'pnr',$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.sale_receipt_register definition at 111'; END IF;
  body:=replace(body,$before$        'sector',p.draft->>'sector','source',p.draft->>'purchaseSource','pnr',p.draft->>'pnr',$before$,$after$        'sector',travel.booking_text(p.draft,'sector'),'source',travel.booking_text(p.draft,'purchaseSource'),'pnr',travel.booking_text(p.draft,'pnr'),$after$);
  EXECUTE body;
END $patch$;

DO $patch$
DECLARE body text;
BEGIN
  SELECT replace(pg_get_functiondef('travel.ticketing_read_before_branch'::regproc),chr(13),'') INTO STRICT body;
  IF strpos(body,$before$        r.draft->>'settlementReference' AS reference$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read_before_branch definition at 107'; END IF;
  body:=replace(body,$before$        r.draft->>'settlementReference' AS reference$before$,$after$        CASE WHEN r.draft ? 'extraBookings' THEN concat_ws(' · ',travel.booking(r.draft,(SELECT k.booking_index FROM finance.ticket_open_items k WHERE (k.tenant_id,k.company_id,k.id)=(t,c,i.id)))->>'purchaseSource',travel.booking(r.draft,(SELECT k.booking_index FROM finance.ticket_open_items k WHERE (k.tenant_id,k.company_id,k.id)=(t,c,i.id)))->>'pnr') ELSE r.draft->>'settlementReference' END AS reference$after$);
  IF strpos(body,$before$        AND strpos(lower(concat_ws(' ',s.document_number,r.draft->>'settlementReference',r.draft->>'invoiceReference')),lower(coalesce(input->>'search','')))>0$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read_before_branch definition at 113'; END IF;
  body:=replace(body,$before$        AND strpos(lower(concat_ws(' ',s.document_number,r.draft->>'settlementReference',r.draft->>'invoiceReference')),lower(coalesce(input->>'search','')))>0$before$,$after$        AND strpos(lower(concat_ws(' ',s.document_number,travel.booking(r.draft,(SELECT k.booking_index FROM finance.ticket_open_items k WHERE (k.tenant_id,k.company_id,k.id)=(t,c,i.id)))->>'purchaseSource',travel.booking(r.draft,(SELECT k.booking_index FROM finance.ticket_open_items k WHERE (k.tenant_id,k.company_id,k.id)=(t,c,i.id)))->>'pnr',r.draft->>'settlementReference',r.draft->>'invoiceReference')),lower(coalesce(input->>'search','')))>0$after$);
  IF strpos(body,$before$          ELSE nullif(trim(input->>'search'),'') IS NOT NULL AND strpos(lower(concat_ws(' ',d.document_number,p.name,p.code,CASE WHEN travel.ticket_visible(d,subject) THEN r.draft->>'pnr' END)),lower(input->>'search'))>0 END$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read_before_branch definition at 129'; END IF;
  body:=replace(body,$before$          ELSE nullif(trim(input->>'search'),'') IS NOT NULL AND strpos(lower(concat_ws(' ',d.document_number,p.name,p.code,CASE WHEN travel.ticket_visible(d,subject) THEN r.draft->>'pnr' END)),lower(input->>'search'))>0 END$before$,$after$          ELSE nullif(trim(input->>'search'),'') IS NOT NULL AND strpos(lower(concat_ws(' ',d.document_number,p.name,p.code,CASE WHEN travel.ticket_visible(d,subject) THEN travel.booking_text(r.draft,'pnr') END)),lower(input->>'search'))>0 END$after$);
  IF strpos(body,$before$          p.code,CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN p.phone END,d.document_number,r.draft->>'pnr',
        r.draft->>'purchaseSource',r.draft->>'sector',d.status,d.prepared_by::text)),search_text)>0$before$)=0 THEN RAISE EXCEPTION 'Unexpected travel.ticketing_read_before_branch definition at 157'; END IF;
  body:=replace(body,$before$          p.code,CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN p.phone END,d.document_number,r.draft->>'pnr',
        r.draft->>'purchaseSource',r.draft->>'sector',d.status,d.prepared_by::text)),search_text)>0$before$,$after$          p.code,CASE WHEN accounting.workflow_actor_has(t,c,actor,subject,'travel.master.read') THEN p.phone END,d.document_number,travel.booking_text(r.draft,'pnr'),
        travel.booking_text(r.draft,'purchaseSource'),travel.booking_text(r.draft,'sector'),d.status,d.prepared_by::text)),search_text)>0$after$);
  EXECUTE body;
END $patch$;

-- Private, append-only, company-scoped print settings. Posted documents use
-- the version in effect at journal time, with the first template for legacy history.
CREATE TABLE integration.company_print_profiles(
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,version integer NOT NULL CHECK (version>0),
 profile jsonb NOT NULL CHECK (jsonb_typeof(profile)='object' AND octet_length(profile::text)<380000),
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(), created_by uuid NOT NULL,
 CONSTRAINT fk_print_company FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT uq_print_version UNIQUE(tenant_id,company_id,version)
);
ALTER TABLE integration.company_print_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.company_print_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY print_company ON integration.company_print_profiles FOR ALL TO erp_app_runtime
 USING(platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id()
    AND company_id=platform.current_company_id() AND platform.current_actor_id() IS NOT NULL)
 WITH CHECK(platform.current_scope_level()='company' AND tenant_id=platform.current_tenant_id()
    AND company_id=platform.current_company_id() AND created_by=platform.current_actor_id());
REVOKE ALL ON integration.company_print_profiles FROM PUBLIC,erp_app_runtime;
GRANT SELECT,INSERT ON integration.company_print_profiles TO erp_app_runtime;

COMMIT;
