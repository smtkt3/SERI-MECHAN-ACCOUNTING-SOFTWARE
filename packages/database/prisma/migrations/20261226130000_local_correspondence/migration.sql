-- Local notification spool. Payload, audience, party, PDF and settings are sealed
-- before crossing the bridge. There are no grants to app, anon or authenticated.
CREATE TABLE integration.mail_spool (
 id uuid PRIMARY KEY, lane text NOT NULL CHECK(lane IN ('input','reply','company','copy')),
 envelope text NOT NULL CHECK(octet_length(envelope)<=16000000),
 touched timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE integration.mail_spool ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.mail_spool FORCE ROW LEVEL SECURITY;
CREATE POLICY restricted_spool ON integration.mail_spool FOR ALL TO erp_migrator
 USING(session_user IN ('erp_mail_relay','erp_mail_box')) WITH CHECK(session_user IN ('erp_mail_relay','erp_mail_box'));
REVOKE ALL ON integration.mail_spool FROM PUBLIC,erp_app_runtime;
CREATE INDEX mail_lane ON integration.mail_spool(lane,touched);
CREATE FUNCTION integration.mail_bus(op text,k uuid,p text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='3s' AS $$
DECLARE a jsonb;
BEGIN
 IF session_user='erp_mail_relay' THEN
   IF op='send' AND octet_length(p)<125000 THEN
     INSERT INTO integration.mail_spool(id,lane,envelope) VALUES(k,'input',p);
     PERFORM pg_notify('local_mail_ready','');
     RETURN 'true';
   ELSIF op='poll' THEN
     SELECT to_jsonb(envelope) INTO a FROM integration.mail_spool WHERE id=k AND lane='reply';
     RETURN a;
   END IF;
 ELSIF session_user='erp_mail_box' THEN
   IF op='pending' THEN
     SELECT jsonb_build_object('id',id,'data',envelope) INTO a FROM integration.mail_spool
     WHERE lane='input' ORDER BY touched,id LIMIT 1;
     RETURN a;
   ELSIF op='companies' THEN
     DELETE FROM integration.mail_spool WHERE lane IN ('reply','input') AND touched<now()-interval '10 min';
     RETURN (SELECT coalesce(jsonb_agg(id),'[]') FROM integration.mail_spool WHERE lane='company');
   ELSIF op='reply' THEN
     UPDATE integration.mail_spool SET envelope=p,lane='reply',touched=clock_timestamp() WHERE id=k AND lane='input';
     RETURN to_jsonb(FOUND);
   ELSIF op IN ('company','copy') THEN
     IF p IS NULL THEN
       SELECT to_jsonb(envelope) INTO a FROM integration.mail_spool WHERE id=k AND lane=op;
       RETURN a;
     END IF;
     INSERT INTO integration.mail_spool(id,lane,envelope) VALUES(k,op,p)
      ON CONFLICT(id) DO UPDATE SET envelope=p,touched=clock_timestamp()
       WHERE integration.mail_spool.lane=op;
     IF NOT FOUND THEN RAISE EXCEPTION 'mail scope conflict'; END IF;
     RETURN 'true';
   END IF;
 END IF;
 RAISE EXCEPTION 'mail access denied' USING ERRCODE='42501';
END $$;
REVOKE ALL ON FUNCTION integration.mail_bus(text,uuid,text) FROM PUBLIC,erp_app_runtime;

-- No generic query interface or ledger writes. The owner must still satisfy FORCE RLS.
CREATE POLICY mail_brand ON integration.company_print_profiles FOR SELECT TO erp_migrator
 USING(session_user='erp_mail_box' AND accounting.journal_company_scope(tenant_id,company_id));
CREATE FUNCTION integration.mail_report(t uuid,c uuid,sub text,mode text,ref uuid,d1 date,d2 date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off SET enable_nestloop=off AS $$
DECLARE
 actor uuid; meta jsonb; page jsonb; lines jsonb:='[]'; anchor jsonb; result jsonb;
BEGIN
 IF session_user<>'erp_mail_box' OR t IS NULL OR c IS NULL OR sub IS NULL OR d1>d2 OR d2 IS NULL OR d1 IS NULL
 THEN RAISE EXCEPTION 'mail scope required'; END IF;
 actor:=(platform.resolve_user_memberships('supabase',sub)->'user'->>'id')::uuid;
 PERFORM set_config('app.current_tenant_id',t::text,true),set_config('app.current_scope_level','company',true),
 set_config('app.current_company_id',c::text,true),set_config('app.current_actor_id',actor::text,true),
 set_config('app.journal_gateway','on',true);
 IF actor IS NULL OR NOT accounting.workflow_actor_has(t,c,actor,sub,'travel.reporting.read') THEN
   RAISE EXCEPTION 'access expired' USING ERRCODE='42501';
 END IF;
 SELECT jsonb_build_object('id',actor,'company',legal_name,'currency',base_currency,'zone',timezone,
   'admin',accounting.workflow_actor_has(t,c,actor,sub,'platform.company.update'),
   'ledger',accounting.workflow_actor_has(t,c,actor,sub,'accounting.ledger.read'),
   'cost',accounting.workflow_actor_has(t,c,actor,sub,'travel.ticketing.cost'),
   'payroll',accounting.workflow_actor_has(t,c,actor,sub,'payroll.run.prepare'),
   'master',accounting.workflow_actor_has(t,c,actor,sub,'travel.master.read'),
   'ticket',accounting.workflow_actor_has(t,c,actor,sub,'travel.ticketing.read'))
 INTO STRICT meta FROM platform.companies WHERE (tenant_id,id)=(t,c);
 IF mode='access' THEN RETURN meta; END IF;
 IF mode='parties' AND (meta->>'master')::boolean THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'kind',p.kind,'name',p.name,'due',v->>'outstanding','overdue',v->>'overdue') ORDER BY p.name,p.id),'[]')
   INTO result FROM travel.ticket_parties p CROSS JOIN LATERAL (SELECT travel.ticket_party_view(p,d2) v) b
     WHERE (p.tenant_id,p.company_id)=(t,c) AND p.active;
   RETURN result;
 END IF;
 IF mode='alerts' AND (meta->>'master')::boolean THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'party',i.party_id,'days',d2-i.due_date,'paid',r.balance=0,'open',r.balance>0,
    'number',w.document_number,'amount',r.balance::text,'date',i.due_date)),'[]') INTO result
   FROM finance.current_ticket_open_items i JOIN travel.current_tickets() w ON (w.tenant_id,w.company_id,w.id)=(t,c,i.document_id)
   CROSS JOIN LATERAL (SELECT travel.ticket_remaining(t,c,i.id,i.amount,d2) balance) r
   WHERE (i.tenant_id,i.company_id,i.kind)=(t,c,'receivable') AND i.accounting_date<=d2;
   RETURN result;
 END IF;
 SELECT profile INTO result FROM integration.company_print_profiles WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
 meta:=meta||jsonb_build_object('brand',result);
 IF mode IN ('statement','reminder') THEN
   LOOP
     page:=travel.ticket_statement(t,c,ref,d2,d1,d2,anchor);
     IF page->'party'->>'id' IS DISTINCT FROM ref::text OR ref IS NULL THEN RAISE EXCEPTION 'party missing'; END IF;
     lines:=lines||(page->'entries');
     anchor:=page->'next';
     IF jsonb_array_length(lines)>5000 THEN RAISE EXCEPTION 'narrow statement period'; END IF;
     EXIT WHEN anchor IS NULL OR anchor='null';
   END LOOP;
   result:=page||jsonb_build_object('entries',lines,'supplier',EXISTS(SELECT 1 FROM travel.ticket_parties WHERE (tenant_id,company_id,id,kind)=(t,c,ref,'supplier')));
 ELSIF mode IN ('cash','sales','receivables','payables') THEN
   IF mode='cash' AND NOT ((meta->>'ledger')::boolean AND (meta->>'cost')::boolean) THEN RAISE EXCEPTION 'forbidden'; END IF;
   result:=travel.ticket_dashboard(t,c,d2,d1,d2,mode='cash');
   IF mode IN ('receivables','payables') THEN
    LOOP
     page:=travel.ticket_rank_page(t,c,d2,CASE WHEN mode='receivables' THEN 'receivable' ELSE 'payable' END,anchor);
     lines:=lines||(page->'items'); anchor:=page->'next';
     IF jsonb_array_length(lines)>5000 THEN RAISE EXCEPTION 'report too large'; END IF;
     EXIT WHEN anchor IS NULL OR anchor='null';
    END LOOP;
    result:=result||jsonb_build_object('items',lines);
   END IF;
 ELSIF mode IN ('receipt','voucher') AND (meta->>'ticket')::boolean THEN
   SELECT jsonb_build_object('number',w.document_number,'date',w.accounting_date,'customer',p.name,
    'amount',w.amount::text,'kind',w.kind,'count',w.ticket_count,
    'remaining',CASE WHEN w.kind='sale' THEN travel.ticket_remaining(t,c,w.id,w.amount,d2)::text END)
   INTO STRICT result FROM travel.current_tickets() w JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(t,c,coalesce(w.customer_id,w.supplier_id))
   WHERE (w.tenant_id,w.company_id,w.id,w.status)=(t,c,ref,'posted') AND (w.kind='sale')=(mode='receipt');
 ELSIF mode='payslip' AND (meta->>'payroll')::boolean THEN
   SELECT jsonb_build_object('period',r.period_start,'slips',r.snapshot->'slips') INTO STRICT result
   FROM business.payroll_runs r WHERE (r.tenant_id,r.company_id,r.id,r.state)=(t,c,ref,'posted');
 ELSIF mode='refund' AND (meta->>'ticket')::boolean THEN
   SELECT jsonb_build_object('number',w.document_number,'date',r.created_at::date,
    'amount',r.draft->'customer'->>'amount','payout',r.breakdown->>'payout','paid',r.breakdown->>'paidNow')
   INTO STRICT result FROM travel.ticket_refund_revisions r JOIN travel.current_tickets() w
    ON (w.tenant_id,w.company_id,w.id)=(t,c,r.sale_id)
    WHERE (r.tenant_id,r.company_id,r.refund_id,r.status)=(t,c,ref,'posted');
 ELSIF mode='staff' AND (meta->>'ticket')::boolean THEN
   SELECT jsonb_build_object('rows',coalesce(jsonb_agg(x),'[]')) INTO result FROM (
    SELECT prepared_by AS staff,count(*)::text AS receipts,sum(ticket_count)::text AS tickets,sum(amount)::text AS amount
    FROM travel.current_tickets() WHERE (tenant_id,company_id,kind,status)=(t,c,'sale','posted')
    AND accounting_date BETWEEN d1 AND d2 GROUP BY prepared_by) x;
 ELSIF mode IN ('profit','balance','trial') AND (meta->>'ledger')::boolean AND (meta->>'cost')::boolean THEN
   SELECT jsonb_build_object('rows',coalesce(jsonb_agg(x ORDER BY x.code),'[]')) INTO result FROM (
    SELECT a.code,a.name,a.classification,sum(l.base_debit)::text AS debit,sum(l.base_credit)::text AS credit
    FROM accounting.journal_entries e JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id,l.journal_id)=(t,c,e.id)
    JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(t,c,l.account_id)
    WHERE (e.tenant_id,e.company_id)=(t,c) AND e.accounting_date<=d2 AND
      (mode<>'profit' OR (e.accounting_date>=d1 AND a.classification IN ('income','expense')))
    GROUP BY a.code,a.name,a.classification) x;
 ELSE RAISE EXCEPTION 'unsupported report'; END IF;
 RETURN meta||jsonb_build_object('data',result);
END $$;
REVOKE ALL ON FUNCTION integration.mail_report(uuid,uuid,text,text,uuid,date,date) FROM PUBLIC,erp_app_runtime;
