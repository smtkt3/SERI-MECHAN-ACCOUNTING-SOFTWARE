-- Read-only walk-in profile. Ticket exposure and verified travel status come
-- from the existing Flown Statement and credit from the branch credit register.
CREATE FUNCTION travel.customer_centre(subject text,args jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 k uuid:=nullif(args->>'customer','directory')::uuid; d date; zone text;
 contacts jsonb; profile jsonb; costs boolean;
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR a IS NULL OR subject IS NULL OR platform.operating_branch() IS NOT NULL
 OR args->>'customer' IS NULL OR args->>'action' IS DISTINCT FROM 'list' THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF EXISTS(SELECT FROM unnest(ARRAY['travel.master.read','travel.ticketing.read','travel.reporting.read','accounting.account.read','accounting.ledger.read']) AS req(perm)
 WHERE accounting.workflow_actor_has(t,c,a,subject,perm) IS NOT TRUE) THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 SELECT timezone,(now() AT TIME ZONE timezone)::date INTO STRICT zone,d FROM platform.companies WHERE (tenant_id,id)=(t,c) AND status='active';
 SELECT jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'phone',coalesce(p.phone,''),'active',p.active)
 ORDER BY p.name,p.id) INTO contacts FROM travel.ticket_parties p
 WHERE (p.tenant_id,p.company_id,p.kind)=(t,c,'direct') AND (k IS NULL OR k=p.id);
 IF k IS NULL THEN
  RETURN jsonb_build_object('customer','directory','today',d,'contacts',coalesce(contacts,'[]'),'profit',NULL,'payments','[]'::jsonb,
    'changes','[]'::jsonb,'events','[]'::jsonb,'refunds','[]'::jsonb);
 END IF;
 IF contacts IS NULL THEN RAISE EXCEPTION 'CONTROL_DENIED'; END IF;
 costs:=accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.cost');
 WITH docs AS MATERIALIZED (
  SELECT x.* FROM travel.current_tickets() x WHERE (x.tenant_id,x.company_id,x.customer_id)=(t,c,k)
   AND x.kind IN ('sale','receipt') AND travel.ticket_visible(x,subject)
 ), posted AS MATERIALIZED (SELECT * FROM docs WHERE status='posted' AND accounting_date<=d),
 sales AS MATERIALIZED (SELECT * FROM posted WHERE kind='sale'),
 refunds AS MATERIALIZED (
  SELECT DISTINCT ON (f.refund_id) f AS revision_row, f.*,x.document_number AS ref FROM travel.ticket_refund_revisions f JOIN sales x ON x.id=f.sale_id
  WHERE (f.tenant_id,f.company_id)=(t,c) AND (f.draft->>'entryDate')::date<=d ORDER BY f.refund_id,f.revision DESC
 ), journals AS (
  SELECT journal_id FROM sales UNION
  SELECT e.journal_id FROM travel.receipt_edits e JOIN sales x ON x.id=e.document_id WHERE (e.tenant_id,e.company_id)=(t,c)
  UNION SELECT journal_id FROM refunds WHERE status='posted'
 ), allocations AS (
  SELECT v.document_id,x.id,x.document_number,sum(v.amount) amount FROM finance.dated_ticket_allocations v JOIN sales x ON x.id=v.item_id
  WHERE (v.tenant_id,v.company_id)=(t,c) AND v.accounting_date<=d GROUP BY 1,2,3 HAVING sum(v.amount)<>0
 ), payments AS (
  SELECT v.id,v.accounting_date AS day,v.document_number AS ref,v.amount::text,
   coalesce((SELECT jsonb_agg(jsonb_build_object('method',i->>'method','amount',i->>'amount','reference',coalesce(i->>'reference',''),
   'account',coalesce(ac.name,'')) ORDER BY n)
   FROM jsonb_array_elements(r.draft->'payments') WITH ORDINALITY l(i,n)
   LEFT JOIN accounting.accounts ac ON (ac.tenant_id,ac.company_id,ac.id)=(t,c,(i->>'accountId')::uuid)),'[]') AS methods,
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',u.id,'ref',u.document_number,'amount',u.amount::text) ORDER BY u.id)
    FROM allocations u WHERE u.document_id=v.id),'[]') AS allocations
  FROM posted v JOIN travel.current_ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,v.id,v.revision)
  WHERE v.kind='receipt'
 ), changes AS (
  SELECT x.id AS doc,x.document_number AS ref,s.day,initcap(s.kind) AS kind,
   concat_ws(' · ',e.ticket_service->>'service',e.ticket_service->>'details',e.ticket_service->>'linkedTicket',e.ticket_service->>'reference') detail,s.sell::text charge
  FROM travel.receipt_services s JOIN sales x ON x.id=s.document_id LEFT JOIN travel.receipt_edits e ON (e.tenant_id,e.company_id,e.id)=(t,c,s.id)
  WHERE (s.tenant_id,s.company_id)=(t,c) AND s.day<=d
  UNION ALL
  SELECT x.id,x.document_number,x.accounting_date,'Ancillary',concat_ws(' · ',i->>'service',i->>'details'),i->>'sell'
  FROM sales x JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,x.id,x.revision)
  CROSS JOIN LATERAL jsonb_array_elements(r.draft->'lines') l CROSS JOIN LATERAL jsonb_array_elements(l->'ancillaries') i
 ), events AS (
  SELECT v.occurred_at AS stamp,initcap(replace(v.action,'-',' ')) AS kind,v.actor_id,coalesce(v.review->>'reason','') AS reason,
   x.id doc,coalesce(x.document_number,'') AS ref FROM audit.ticketing_events v LEFT JOIN docs x ON v.document_id=x.id
  WHERE (v.tenant_id,v.company_id)=(t,c) AND (x.id IS NOT NULL OR (v.party_id=k AND v.document_id IS NULL))
  UNION ALL
  SELECT h.recorded_at,'Follow-up',h.actor,coalesce(h.command->>'note',''),x.id,x.document_number
  FROM audit.control_events h JOIN docs x ON x.id=h.source WHERE (h.tenant_id,h.company_id,h.area)=(t,c,'collections') AND h.command->>'party'=k::text
  UNION ALL
  SELECT f.created_at,'Refund · '||f.status,f.actor_id,coalesce(f.draft->>'raNumber',''),f.sale_id,f.ref FROM refunds f
 )
 SELECT jsonb_build_object('today',d,'contacts',contacts,'customer',k,'profit',CASE WHEN costs THEN
  (SELECT coalesce(sum(l.base_credit-l.base_debit),0)::text FROM accounting.journal_lines l JOIN journals j ON j.journal_id=l.journal_id
    WHERE (l.tenant_id,l.company_id)=(t,c) AND l.account_classification IN ('income','expense')) END,
 'payments',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.day DESC,v.ref DESC) FROM payments v),'[]'),
 'changes',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.day DESC,s.ref DESC) FROM changes s),'[]'),
 'refunds',coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.refund_id,'doc',f.sale_id,'ref',f.ref,'day',f.draft->>'entryDate',
 'number',coalesce(f.draft->>'raNumber',''),'status',f.status,'credit',coalesce(f.breakdown->>'netCredit','0'),
 'offset',coalesce(f.breakdown->>'dueOffset','0'),'payout',coalesce(f.breakdown->>'paidNow',f.breakdown->>'payout','0'),
 'pending',CASE WHEN f.status='posted' AND f.draft#>>'{pricing,plan,parentId}' IS NULL THEN travel.refund_progress(f.revision_row)->>'customer' END,
 'penalty',coalesce(f.draft#>>'{pricing,airlinePenalty}','0'),'fee',coalesce(f.draft#>>'{pricing,agencyFee}','0')) ORDER BY f.created_at DESC)
 FROM refunds f),'[]'),
 'events',coalesce((SELECT jsonb_agg(jsonb_build_object('day',(v.stamp AT TIME ZONE zone)::date,'kind',v.kind,'actor',coalesce(u.display_name,''),
 'reason',v.reason,'doc',v.doc,'ref',v.ref) ORDER BY v.stamp DESC) FROM events v LEFT JOIN platform.users u ON u.id=v.actor_id),'[]'))
 INTO profile;
 RETURN profile;
END $$;
REVOKE ALL ON FUNCTION travel.customer_centre(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.customer_centre(text,jsonb) TO erp_app_runtime;
