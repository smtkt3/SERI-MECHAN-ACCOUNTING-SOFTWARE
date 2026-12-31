-- ADR-063. Source evidence only. Never rewrite an advance, receipt or journal.
-- Replay availability in booking order. A reservation consumes availability
-- once. Only a rejected or withdrawn request releases it again.
CREATE FUNCTION finance.credit_sources(p uuid,b uuid,l uuid)
RETURNS TABLE(event_id uuid, funding jsonb, unresolved boolean, rest jsonb)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
 t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 funds jsonb:='{}'; requests jsonb:='{}'; e record; a jsonb; src text;
 n int; total numeric; recovered jsonb:='{}';
BEGIN
 FOR e IN SELECT x.id,x.kind,x.amount,x.routing,x.request_id
    FROM finance.party_credits x WHERE (x.tenant_id,x.company_id,x.party_id,x.branch_id,x.liability)=(t,c,p,b,l)
    ORDER BY x.recorded_at,x.id LOOP
   event_id:=e.id; funding:='[]'; unresolved:=false; rest:=NULL;
   IF e.kind='advance' THEN
     -- A confirmed recovery restores the exact original lots, when known.
     IF e.routing?'restorePayoutId' THEN
       funding:=coalesce(recovered->(e.routing->>'restorePayoutId'),'[]');
       unresolved:=funding='[]'::jsonb;
     ELSE
       funds:=funds||jsonb_build_object(e.id::text,e.amount);
     END IF;
   ELSIF e.kind IN ('apply','request') THEN
     IF e.routing?'funding' THEN
       funding:=e.routing->'funding';
     ELSE
       SELECT count(*),sum(value::numeric) INTO n,total FROM jsonb_each_text(funds);
       IF NOT funds?'?' AND (n=1 OR total=e.amount) THEN
         SELECT jsonb_agg(jsonb_build_object('advanceId',key,'amount',least(value::numeric,e.amount)::text)) INTO funding
          FROM jsonb_each_text(funds);
       ELSE
         -- Legacy pooled debit. Keep the uncertain remainder unassigned
         -- until exhausted. Subsequent advances retain their own identities.
         unresolved:=true;
         funds:=CASE WHEN total=e.amount THEN '{}'::jsonb ELSE jsonb_build_object('?',total-e.amount) END;
       END IF;
     END IF;
     FOR a IN SELECT value FROM jsonb_array_elements(funding) LOOP
       src:=a->>'advanceId';
       total:=(funds->>src)::numeric-(a->>'amount')::numeric;
       IF total IS NULL OR total<0 THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
       funds:=CASE WHEN total=0 THEN funds-src ELSE funds||jsonb_build_object(src,total) END;
     END LOOP;
     IF e.kind='request' THEN requests:=requests||jsonb_build_object(e.id::text,funding);END IF;
   ELSE
     funding:=coalesce(requests->e.request_id::text,'[]');
     unresolved:=funding='[]'::jsonb;
     IF e.kind='pay' THEN recovered:=recovered||jsonb_build_object(e.id::text,funding);END IF;
     IF e.kind<>'approve' THEN requests:=requests-e.request_id::text;END IF;
   END IF;
   IF e.kind IN ('withdraw','reject') OR (e.kind='advance' AND e.routing?'restorePayoutId') THEN
     IF unresolved THEN funds:=funds||jsonb_build_object('?',coalesce((funds->>'?')::numeric,0)+e.amount); END IF;
     FOR a IN SELECT value FROM jsonb_array_elements(funding) LOOP
       src:=a->>'advanceId';
       funds:=funds||jsonb_build_object(src,coalesce((funds->>src)::numeric,0)+(a->>'amount')::numeric);
     END LOOP;
   END IF;
   RETURN NEXT;
 END LOOP;
 event_id:=NULL; funding:='[]'; unresolved:=false; rest:=funds; RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION finance.credit_sources(uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

-- Validate provenance inside the ticket command transaction, including the
-- source-specific balance after previous applications and pending requests.
CREATE FUNCTION finance.credit_evidence(sub text,k uuid,b uuid,acct uuid,d date,amt numeric,legs jsonb,args jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id();c uuid:=platform.current_company_id();
 funds jsonb; a jsonb; src text; v numeric; total numeric:=0; original finance.party_credits;
BEGIN
 IF args?'funding' AND args->>'action' IN ('apply','request') THEN
   SELECT x.rest INTO STRICT funds FROM finance.credit_sources(k,b,acct) x WHERE x.event_id IS NULL;
   FOR a IN SELECT value FROM jsonb_array_elements(args->'funding') LOOP
     src:=a->>'advanceId'; v:=travel.ticket_amount(a->>'amount');
     IF v IS NULL OR v<=0 OR v<>round(v,2) OR v>coalesce((funds->>src)::numeric,0) THEN
       RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
     funds:=funds-src; total:=total+v;
   END LOOP;
   IF total<>amt THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514';END IF;
   RETURN jsonb_build_object('funding',args->'funding');
 ELSIF args?'restorePayoutId' AND args->>'action'='advance' THEN
   -- The append-only policy hides all party_credit rows from UPDATE/SHARE.
   -- Serialize on the owning company already locked by ticketing_write, then
   -- exclusively lock this payout until commit. The unique index is the final
   -- concurrency constraint even for retries with a different operation ID.
   PERFORM pg_advisory_xact_lock(hashtextextended('credit_recovery:'||t||':'||c||':'||(args->>'restorePayoutId')::uuid,0));
   SELECT x.* INTO original FROM finance.party_credits x
    JOIN platform.companies owner_row ON (owner_row.tenant_id,owner_row.id)=(x.tenant_id,x.company_id)
    WHERE (x.tenant_id,x.company_id,x.party_id,x.branch_id,x.liability,x.id,x.kind)=
    (t,c,k,b,acct,(args->>'restorePayoutId')::uuid,'pay') FOR UPDATE OF owner_row;
   IF original.id IS NULL OR finance.credit_owner(sub,d,true) IS NULL OR original.amount<>amt
     OR EXISTS(SELECT FROM finance.party_credits x WHERE (x.tenant_id,x.company_id)=(t,c) AND x.routing->>'restorePayoutId'=original.id::text)
     OR EXISTS(SELECT FROM jsonb_array_elements(legs) r WHERE nullif(btrim(r->>'reference'),'') IS NULL)
     OR (SELECT jsonb_agg(jsonb_build_array(r->>'method',r->>'accountId',(r->>'amount')::numeric) ORDER BY i) FROM jsonb_array_elements(legs) WITH ORDINALITY q(r,i))
     IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_array(r->>'method',r->>'accountId',(r->>'amount')::numeric) ORDER BY i) FROM jsonb_array_elements(original.legs) WITH ORDINALITY q(r,i))
   THEN RAISE EXCEPTION 'CREDIT_CHANGED' USING ERRCODE='23514'; END IF;
   RETURN jsonb_build_object('restorePayoutId',original.id);
 END IF;
 RETURN '{}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION finance.credit_evidence(text,uuid,uuid,uuid,date,numeric,jsonb,jsonb) FROM PUBLIC,erp_app_runtime;
CREATE UNIQUE INDEX party_credit_one_recovery ON finance.party_credits(tenant_id,company_id,(routing->>'restorePayoutId')) WHERE routing?'restorePayoutId';

CREATE FUNCTION pg_temp.replace_credit_sql(proc regprocedure, anchor text, replacement text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE body text:=pg_get_functiondef(proc);
BEGIN
 IF array_length(string_to_array(body,anchor),1) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected credit function: %',proc; END IF;
 EXECUTE replace(body,anchor,replacement);
END $$;
SELECT pg_temp.replace_credit_sql('finance.credit_event(text,text,text,jsonb)',
$a$INSERT INTO finance.party_credits(id,$a$,
$b$rule:=rule||finance.credit_evidence(sub,k,b,account,d,amt,legs,args);
 INSERT INTO finance.party_credits(id,$b$);

-- When a single receipt both creates and uses credit, carry the precise ID
-- from the new advance even when the party already has several other lots.
SELECT pg_temp.replace_credit_sql('finance.credit_command(text,text,text,jsonb)',
$a$'action','apply','itemId',args->>'extraItem'$a$,
$b$'action','apply','funding',jsonb_build_array(jsonb_build_object('advanceId',fx#>>'{0,id}','amount',args->>'extraAmount')),'itemId',args->>'extraItem'$b$);
SELECT pg_temp.replace_credit_sql('finance.credit_command(text,text,text,jsonb)',
$a$'action','request'));$a$,
$b$'action','request','funding',jsonb_build_array(jsonb_build_object('advanceId',fx#>>'{0,id}','amount',
 (SELECT sum(travel.ticket_amount(x->>'amount'))::text FROM jsonb_array_elements(args#>'{payout,rows}') x)))));$b$);

SELECT pg_temp.replace_credit_sql('finance.credit_register(text)',
$a$), ready AS ($a$,
$b$), traced AS MATERIALIZED (
 SELECT keyset.*,s.* FROM (SELECT DISTINCT party_id,branch_id,liability FROM visible WHERE manage) keyset
 CROSS JOIN LATERAL finance.credit_sources(keyset.party_id,keyset.branch_id,keyset.liability) s
 ), ready AS ($b$);
SELECT pg_temp.replace_credit_sql('finance.credit_register(text)',
$a$'source',e.item_id,'voucherId',e.receipt_id,$a$,
$b$'source',e.item_id,'voucherId',e.receipt_id,'voucherNumber',v.document_number,
    'journalId',e.journal_id,'recordedAt',e.recorded_at,
    'funding',coalesce(tr.funding,'[]'::jsonb),'unlinked',coalesce(tr.unresolved,false),
    'remaining',CASE WHEN e.kind='advance' THEN coalesce(free.rest->>e.id::text,'0') END,
    'restorePayoutId',e.routing->>'restorePayoutId',$b$);
SELECT pg_temp.replace_credit_sql('finance.credit_register(text)',
$a$FROM visible e LEFT JOIN business.calendar_staff$a$,
$b$FROM visible e LEFT JOIN traced tr ON tr.event_id=e.id
   LEFT JOIN traced free ON (free.party_id,free.branch_id,free.liability)=(e.party_id,e.branch_id,e.liability) AND free.event_id IS NULL
   LEFT JOIN travel.ticket_documents v ON manage AND (v.tenant_id,v.company_id,v.id)=(t,c,e.receipt_id)
   LEFT JOIN business.calendar_staff$b$);
