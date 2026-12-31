BEGIN;
SET LOCAL lock_timeout='5s';
-- Operational observations only. No grants on, or writes to, the books.
CREATE TABLE reporting.flight_observations(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,sale_id uuid NOT NULL,line_no integer NOT NULL CHECK(line_no>0),
 version integer NOT NULL CHECK(version>0),ticket text NOT NULL,travel date NOT NULL,
 state text NOT NULL CHECK(state IN ('flown','unverified','cancelled','no-show')),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 240),
 actor_name text NOT NULL, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,operation_id uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 PRIMARY KEY(tenant_id,company_id,sale_id,line_no,version),
 UNIQUE(tenant_id,company_id,actor_id,operation_id,sale_id,line_no),
 FOREIGN KEY(tenant_id,company_id,sale_id) REFERENCES travel.ticket_documents(tenant_id,company_id,id) ON DELETE RESTRICT
);
ALTER TABLE reporting.flight_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting.flight_observations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON reporting.flight_observations FROM PUBLIC,erp_app_runtime;
CREATE POLICY see_flights ON reporting.flight_observations FOR SELECT TO erp_migrator
 USING(session_user='erp_mail_box' AND accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY observe_flights ON reporting.flight_observations FOR INSERT TO erp_migrator
 WITH CHECK(session_user='erp_mail_box' AND accounting.journal_company_scope(tenant_id,company_id)
 AND actor_id=current_setting('app.current_actor_id',true)::uuid);

CREATE FUNCTION reporting.flown_statement(t uuid,c uuid,sub text,d date,branch uuid,confirmation jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off SET enable_nestloop=off AS $$
DECLARE meta jsonb;today date;zone text;actor uuid;result jsonb;ledger text;can_verify boolean;has_cost boolean;affected integer;
BEGIN
 meta:=integration.mail_report(t,c,sub,'access',NULL,d,d);
 zone:=meta->>'zone';today:=(now() AT TIME ZONE zone)::date;actor:=(meta->>'id')::uuid;
 -- Operational branch RLS can omit a later collection recorded at another desk.
 -- Only unrestricted company readers may calculate by issuing branch.
 IF platform.operating_branch() IS NOT NULL OR (meta->>'master')::boolean IS NOT TRUE OR (meta->>'ticket')::boolean IS NOT TRUE OR d>today OR d IS NULL
 THEN RAISE EXCEPTION 'Invalid reporting scope or day' USING ERRCODE='42501'; END IF;
 can_verify:=(meta->>'admin')::boolean AND d=today;
 has_cost:=(meta->>'cost')::boolean AND (meta->>'ledger')::boolean;
 IF branch IS NULL AND (meta->>'ledger')::boolean THEN
   SELECT coalesce(sum(l.base_debit-l.base_credit),0)::text INTO ledger
   FROM accounting.journal_entries j JOIN accounting.journal_lines l
   ON (l.tenant_id,l.company_id,l.journal_id)=(j.tenant_id,j.company_id,j.id)
   WHERE (j.tenant_id,j.company_id)=(t,c) AND j.accounting_date<=d AND l.subledger_type='ticket_customer';
 END IF;

 WITH edits AS MATERIALIZED (
  SELECT e.* FROM travel.receipt_edits e LEFT JOIN accounting.journal_entries j ON
  (j.tenant_id,j.company_id,j.id)=(t,c,e.journal_id) WHERE (e.tenant_id,e.company_id)=(t,c)
  AND coalesce(j.accounting_date,(e.financial_change->>'day')::date,(e.created_at AT TIME ZONE zone)::date)<=d
 ), sales AS MATERIALIZED (
  SELECT w.id,w.document_number,w.accounting_date,w.prepared_by,coalesce(v.draft,r.draft) draft
  FROM travel.ticket_documents w JOIN travel.ticket_revisions r ON
   (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
  LEFT JOIN LATERAL (SELECT draft FROM edits e WHERE e.document_id=w.id AND e.original_revision=w.revision ORDER BY e.version DESC LIMIT 1) v ON true
  WHERE (w.tenant_id,w.company_id,w.kind,w.status)=(t,c,'sale','posted') AND w.accounting_date<=d
    AND (branch IS NULL OR coalesce(v.draft,r.draft)->>'branchId'=branch::text)
 ), items AS MATERIALIZED (
  SELECT i.*,travel.ticket_remaining(t,c,i.id,i.amount,d) balance,
   coalesce((SELECT sum(a.amount) FROM finance.dated_ticket_allocations a
     WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,i.id) AND a.accounting_date<=d),0) paid
  FROM finance.receipt_items_as_of(d) i
  WHERE (i.tenant_id,i.company_id,i.kind)=(t,c,'receivable') AND i.accounting_date<=d
 ), payouts AS (
  SELECT i.document_id,sum(a.amount-coalesce((SELECT sum(x.amount) FROM finance.ticket_supplier_corrections x
   WHERE (x.tenant_id,x.company_id,x.allocation_id)=(t,c,a.id) AND x.accounting_date<=d),0)) paid
  FROM finance.ticket_supplier_allocations a JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,a.item_id)
  WHERE (a.tenant_id,a.company_id)=(t,c) AND a.accounting_date<=d AND has_cost GROUP BY 1
 ), refunds AS (
  SELECT f.sale_id,(x->>'line')::int n,sum((x->>'gross')::numeric) gross
  FROM travel.ticket_refund_revisions f CROSS JOIN LATERAL jsonb_array_elements(f.draft#>'{pricing,lines}') x
  WHERE (f.tenant_id,f.company_id,f.status)=(t,c,'posted') AND (f.draft->>'entryDate')::date<=d
   AND f.draft#>>'{pricing,plan,parentId}' IS NULL GROUP BY 1,2
 ), observations AS (
  SELECT h.sale_id,h.line_no,jsonb_agg(jsonb_build_object('state',h.state,'reason',h.reason,'at',h.recorded_at,
   'by',h.actor_name,'ticket',h.ticket,'travel',h.travel) ORDER BY h.version DESC) events
  FROM reporting.flight_observations h
  WHERE (h.tenant_id,h.company_id)=(t,c) AND (h.recorded_at AT TIME ZONE zone)::date<=d GROUP BY 1,2
 ), tickets AS (
  SELECT s.id,jsonb_agg(jsonb_build_object('line',l.n,'passenger',l.x->>'passenger','ticket',l.x->>'ticketNumber',
    'airline',l.x->>'carrier','travel',coalesce(re.svc->>'travelDate',b.booking->>'travelDate'),
    'pnr',coalesce(re.svc->>'pnr',b.booking->>'pnr'),'source',b.booking->>'purchaseSource','sector',b.booking->>'sector',
    'gross',l.x->>'sell','refunded',coalesce(f.gross,0)::text,'history',coalesce(h.events,'[]')) ORDER BY l.n) lines
  FROM sales s CROSS JOIN LATERAL jsonb_array_elements(s.draft->'lines') WITH ORDINALITY l(x,n)
  CROSS JOIN LATERAL (SELECT CASE WHEN coalesce((l.x->>'bookingIndex')::int,0)=0 THEN s.draft
    ELSE s.draft->'extraBookings'->((l.x->>'bookingIndex')::int-1) END booking) b
  LEFT JOIN LATERAL (SELECT e.ticket_service svc FROM edits e WHERE e.document_id=s.id
   AND e.ticket_service->>'kind'='reissue' AND (e.ticket_service->>'lineIndex')::int=l.n-1
   AND e.ticket_service->>'linkedTicket'=l.x->>'ticketNumber' ORDER BY e.version DESC LIMIT 1) re ON true
  LEFT JOIN refunds f ON f.sale_id=s.id AND f.n=l.n
  LEFT JOIN observations h ON h.sale_id=s.id AND h.line_no=l.n GROUP BY s.id
 )
 SELECT jsonb_build_object('currency',meta->>'currency','ledger',ledger,'canVerify',can_verify,
 'outstanding',coalesce(sum(i.balance),0)::text,'sales',coalesce(jsonb_agg(jsonb_build_object(
  'sale',s.id,'number',s.document_number,'issue',i.accounting_date,'due',i.due_date,'branch',coalesce(br.name,'Unassigned'),
  'staff',coalesce(nullif(s.draft->>'issuedByStaff',''),u.display_name,'Staff '||left(s.prepared_by::text,8)),'kind',p.kind,'party',p.id,'name',p.name,
  'phone',coalesce(p.phone,CASE WHEN i.id=s.id AND p.kind<>'agent' THEN s.draft->>'customerPhone' END,''),
  'booking',coalesce(s.draft->>'bookingType',''),'balance',i.balance::text,'paid',i.paid::text,
  'supplier',CASE WHEN has_cost AND i.id=s.id THEN coalesce(pay.paid,0)::text END,
  'lines',CASE WHEN i.id=s.id THEN v.lines ELSE '[]'::jsonb END) ORDER BY i.accounting_date DESC,s.document_number,i.id),'[]'))
 INTO result FROM items i JOIN sales s ON s.id=i.document_id JOIN tickets v ON v.id=s.id
 JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,i.party_id)
 LEFT JOIN platform.users u ON u.id=s.prepared_by
 LEFT JOIN platform.branches br ON (br.tenant_id,br.company_id,br.id)=(t,c,(s.draft->>'branchId')::uuid)
 LEFT JOIN payouts pay ON pay.document_id=s.id;

 IF confirmation IS NOT NULL THEN
  IF can_verify IS NOT TRUE OR jsonb_array_length(confirmation->'selected') NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'Confirmation unavailable' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT 1 FROM reporting.flight_observations WHERE (tenant_id,company_id,actor_id,operation_id)
     =(t,c,actor,(confirmation->>'operation')::uuid)) THEN RETURN result; END IF;
  INSERT INTO reporting.flight_observations(tenant_id,company_id,sale_id,line_no,version,ticket,travel,state,reason,actor_id,actor_name,operation_id)
   SELECT t,c,(s->>'sale')::uuid,(l->>'line')::int,jsonb_array_length(l->'history')+1,l->>'ticket',(l->>'travel')::date,
     confirmation->>'state',confirmation->>'reason',actor,coalesce(platform.resolve_user_memberships('supabase',sub)#>>'{user,displayName}','Staff '||left(actor::text,8)),(confirmation->>'operation')::uuid
   FROM jsonb_array_elements(result->'sales') s CROSS JOIN LATERAL jsonb_array_elements(s->'lines') l
    JOIN jsonb_array_elements(confirmation->'selected') pick ON pick->>'line'=l->>'line' AND pick->>'ticket'=l->>'ticket'
    AND pick->>'travel'=l->>'travel' AND (pick->>'version')::int=jsonb_array_length(l->'history')
   WHERE pick->>'sale'=s->>'sale' AND (l->>'gross')::numeric>(l->>'refunded')::numeric
    AND (confirmation->>'state' NOT IN ('flown','no-show') OR (l->>'travel')::date<=today);
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>jsonb_array_length(confirmation->'selected') THEN RAISE EXCEPTION 'Refresh flight selection' USING ERRCODE='40001'; END IF;
  RETURN reporting.flown_statement(t,c,sub,d,branch,NULL);
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION reporting.flown_statement(uuid,uuid,text,date,uuid,jsonb) FROM PUBLIC,erp_app_runtime;
DO $$BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='erp_mail_box') THEN
  GRANT USAGE ON SCHEMA reporting TO erp_mail_box;
  GRANT EXECUTE ON FUNCTION reporting.flown_statement(uuid,uuid,text,date,uuid,jsonb) TO erp_mail_box;
 END IF;
END$$;
COMMIT;
