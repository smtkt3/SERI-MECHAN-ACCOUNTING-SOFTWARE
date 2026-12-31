-- Extend the existing private mailbox reader in place, retaining its ACL, caller
-- checks, membership resolution, company scope and all other reporting paths.
BEGIN;
DO $upgrade$
DECLARE
  definition text := pg_get_functiondef('integration.mail_report'::regproc);
  anchor text := $a$ ELSIF mode IN ('receipt','voucher') AND (meta->>'ticket')::boolean THEN$a$;
BEGIN
  IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Unexpected mail reader'; END IF;
  EXECUTE replace(definition,anchor,$branch$
 ELSIF mode='group-receipt' AND (meta->>'ticket')::boolean THEN
   SELECT jsonb_build_object(
     'document',travel.ticket_document_view(w,false),
     'preparedBy',coalesce(u.display_name,CASE WHEN w.prepared_by=actor THEN platform.resolve_user_memberships('supabase',sub)#>>'{user,displayName}' END,'Ticketing'),'registrationNumber',co.registration_number,
     'draft',jsonb_build_object(
        'bookingType','GROUP','groupName',r.draft->>'groupName',
        'travelDate',r.draft->>'travelDate','pnr',r.draft->>'pnr',
        'customerPhone',CASE WHEN (meta->>'master')::boolean THEN r.draft->>'customerPhone' END,
        'secondaryPhone',CASE WHEN (meta->>'master')::boolean THEN r.draft->>'secondaryPhone' END,
        'extraBookings',(SELECT jsonb_agg(jsonb_build_object('travelDate',b->>'travelDate','pnr',b->>'pnr') ORDER BY n)
          FROM jsonb_array_elements(r.draft->'extraBookings') WITH ORDINALITY x(b,n)),
        'lines',(SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'passenger',l->>'passenger','passengerKey',l->>'passengerKey','category',l->>'category',
          'carrier',l->>'carrier','ticketNumber',l->>'ticketNumber','bookingIndex',l->'bookingIndex',
          'sell',l->>'sell','ancillaries',(SELECT jsonb_agg(jsonb_build_object(
             'service',a->>'service','details',a->>'details','sell',a->>'sell','agencyFee',a->>'agencyFee') ORDER BY pos)
             FROM jsonb_array_elements(l->'ancillaries') WITH ORDINALITY ax(a,pos)))) ORDER BY n)
          FROM jsonb_array_elements(r.draft->'lines') WITH ORDINALITY lx(l,n))),
     'receiptEdit',jsonb_build_object(
       'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('service',jsonb_strip_nulls(jsonb_build_object(
         'lineIndex',s->'lineIndex','kind',s->>'kind','changeDate',s->>'changeDate','sellDelta',s->>'sellDelta',
         'service',s->>'service','pnr',s->>'pnr','travelDate',s->>'travelDate'))) ORDER BY e.version DESC)
         FROM travel.receipt_edits e CROSS JOIN LATERAL (SELECT travel.current_service(e) s) sx
         WHERE (e.tenant_id,e.company_id,e.document_id)=(t,c,w.id) AND e.ticket_service IS NOT NULL),'[]'),
       'collected',(SELECT coalesce(sum(a.amount),0)::text FROM finance.current_ticket_allocations a
         WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id))),
     'paymentHistory',coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'reference',v.document_number,
        'date',a.accounting_date,'amount',a.amount::text) ORDER BY a.accounting_date,v.id,a.id)
        FROM finance.current_ticket_allocations a JOIN travel.current_tickets() v
        ON (v.tenant_id,v.company_id,v.id)=(t,c,a.document_id)
        WHERE (a.tenant_id,a.company_id,a.item_id)=(t,c,w.id) AND travel.ticket_visible(v,sub)),'[]'),
     'refunds',coalesce((SELECT jsonb_agg(jsonb_build_object('status','posted','draft','{}'::jsonb,
        'breakdown',jsonb_build_object('netCredit',f.breakdown->>'netCredit','dueOffset',f.breakdown->>'dueOffset'))
        ORDER BY f.refund_id) FROM travel.ticket_refund_revisions f
        WHERE (f.tenant_id,f.company_id,f.sale_id,f.status)=(t,c,w.id,'posted')
          AND f.draft#>>'{pricing,plan,parentId}' IS NULL),'[]'))
   INTO STRICT result
   FROM travel.current_tickets() w JOIN travel.current_ticket_revisions r
     ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,w.id,w.revision)
   LEFT JOIN platform.users u ON u.id=w.prepared_by
   JOIN platform.companies co ON (co.tenant_id,co.id)=(t,c)
   WHERE (w.tenant_id,w.company_id,w.id,w.kind,w.status)=(t,c,ref,'sale','posted')
      AND r.draft->>'bookingType'='GROUP' AND travel.ticket_visible(w,sub);
   meta:=jsonb_set(meta,'{brand}',coalesce((SELECT p.profile FROM integration.company_print_profiles p
     JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,(result#>>'{document,journalId}')::uuid)
     WHERE (p.tenant_id,p.company_id)=(t,c)
     ORDER BY CASE WHEN p.created_at<=j.posted_at THEN p.version ELSE -p.version END DESC LIMIT 1),'null'::jsonb));
$branch$||anchor);
END
$upgrade$;
COMMIT;
