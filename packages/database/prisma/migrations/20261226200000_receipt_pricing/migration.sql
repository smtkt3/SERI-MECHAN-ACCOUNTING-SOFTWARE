BEGIN;
SET LOCAL lock_timeout='5s';
-- Pricing is an entry preference. No chart, journal or tax policy is changed.
CREATE TABLE config.receipt_pricing_versions (
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,version integer NOT NULL CHECK(version>0),
 operation_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES platform.users(id) ON DELETE RESTRICT,
 recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 settings jsonb NOT NULL, PRIMARY KEY(tenant_id,company_id,version),
 UNIQUE(tenant_id,company_id,actor_id,operation_id),
 FOREIGN KEY(tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE config.receipt_pricing_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE config.receipt_pricing_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON config.receipt_pricing_versions FROM PUBLIC,erp_app_runtime;
CREATE POLICY pricing_read ON config.receipt_pricing_versions FOR SELECT TO erp_migrator
 USING(accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY pricing_append ON config.receipt_pricing_versions FOR INSERT TO erp_migrator
 WITH CHECK(accounting.journal_company_scope(tenant_id,company_id) AND actor_id=platform.current_actor_id());

-- Report current values of the posted sales cohort, including later linked changes.
-- Expose the base ticket separately from additional services and posted refund requests.
CREATE FUNCTION reporting.ticket_commission_rows(t uuid,c uuid,start_day date,end_day date,branch uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
WITH sales AS MATERIALIZED (
 SELECT d.id,d.document_number,d.accounting_date,d.journal_id,r.draft,d.prepared_by
 FROM travel.ticket_documents d JOIN travel.current_ticket_revisions r
 ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,d.id,d.revision)
 WHERE (d.tenant_id,d.company_id,d.kind,d.status)=(t,c,'sale','posted')
 AND d.accounting_date BETWEEN start_day AND end_day
 AND (branch IS NULL OR r.draft->>'branchId'=branch::text)
), refunds AS (
 SELECT f.sale_id,(x->>'line')::integer n,sum((x->>'gross')::numeric) gross
 FROM travel.ticket_refund_revisions f JOIN sales s ON s.id=f.sale_id
 CROSS JOIN LATERAL jsonb_array_elements(f.draft#>'{pricing,lines}') x
 WHERE (f.tenant_id,f.company_id,f.status)=(t,c,'posted') AND f.draft#>>'{pricing,plan,parentId}' IS NULL GROUP BY 1,2
), services AS (
 SELECT e.document_id,(e.ticket_service->>'lineIndex')::int+1 n,
 sum((travel.current_service(e)->>'sellDelta')::numeric) sell,
 sum((travel.current_service(e)->>'costDelta')::numeric) cost
 FROM travel.receipt_edits e JOIN sales s ON s.id=e.document_id
 WHERE (e.tenant_id,e.company_id)=(t,c) AND e.ticket_service IS NOT NULL GROUP BY 1,2
)
SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
 'id',s.id,'receipt',s.document_number,'day',s.accounting_date,'journal',s.journal_id,
 'branch',coalesce(br.name,'Unassigned'),'staff',coalesce(nullif(s.draft->>'issuedByStaff',''),u.display_name,'Unassigned'),
 'source',coalesce(b.booking->>'purchaseSource','Unassigned'),'carrier',coalesce(l.x->>'carrier','—'),
 'ticket',l.x->>'ticketNumber','pricing',l.x->'pricing','sell',l.x->>'sell','cost',l.x->>'cost',
 'ticketTax',l.x->>'supplierTax','refund',coalesce(f.gross,0)::text,
 'services',(a.sell+coalesce(extra.sell,0))::text,'serviceCost',(a.cost+coalesce(extra.cost,0))::text
 ) ORDER BY s.accounting_date DESC,s.document_number,l.n),'[]'::jsonb))
 FROM sales s CROSS JOIN LATERAL jsonb_array_elements(s.draft->'lines') WITH ORDINALITY l(x,n)
 CROSS JOIN LATERAL (SELECT CASE WHEN coalesce((l.x->>'bookingIndex')::int,0)=0 THEN s.draft
 ELSE s.draft->'extraBookings'->((l.x->>'bookingIndex')::int-1) END booking) b
 CROSS JOIN LATERAL (SELECT coalesce(sum((v.item->>'sell')::numeric+(v.item->>'agencyFee')::numeric),0) sell,
 coalesce(sum((v.item->>'cost')::numeric),0) cost FROM jsonb_array_elements(l.x->'ancillaries') v(item)) a
 LEFT JOIN services extra ON extra.document_id=s.id AND extra.n=l.n
 LEFT JOIN refunds f ON f.sale_id=s.id AND f.n=l.n
 LEFT JOIN platform.users u ON u.id=s.prepared_by
 LEFT JOIN platform.branches br ON (br.tenant_id,br.company_id,br.id)=(t,c,(s.draft->>'branchId')::uuid);
$$;
REVOKE ALL ON FUNCTION reporting.ticket_commission_rows(uuid,uuid,date,date,uuid) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.receipt_pricing(subject text,aal text,op text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); a uuid:=platform.current_actor_id();
 cur jsonb; replay jsonb; result jsonb; currency text;
BEGIN
 IF accounting.journal_company_scope(t,c) IS NOT TRUE OR a IS NULL OR subject IS NULL
 THEN RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.journal_gateway','on',true);
 IF op='statement' THEN
   IF accounting.workflow_actor_has(t,c,a,subject,'travel.reporting.read') IS NOT TRUE OR
    accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.read') IS NOT TRUE OR
    accounting.workflow_actor_has(t,c,a,subject,'travel.ticketing.cost') IS NOT TRUE
    OR platform.operating_branch() IS NOT NULL
    OR ((input->>'to')::date-(input->>'from')::date BETWEEN 0 AND 365) IS NOT TRUE
   THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
   RETURN reporting.ticket_commission_rows(t,c,(input->>'from')::date,(input->>'to')::date,(input->>'branch')::uuid);
 END IF;
 IF op NOT IN ('options','read','save') OR op IS NULL OR accounting.workflow_actor_has(t,c,a,subject,
   CASE WHEN op='options' THEN 'travel.master.read' ELSE 'platform.company.update' END) IS NOT TRUE
 THEN RAISE EXCEPTION 'INSUFFICIENT_PERMISSIONS' USING ERRCODE='42501'; END IF;
 IF op='save' THEN
   IF platform.local_transaction_assured(aal) IS NOT TRUE THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
   SELECT base_currency INTO STRICT currency FROM platform.companies WHERE tenant_id=t AND id=c FOR UPDATE;
   IF (input->>'mode' IN ('calculator','manual') AND input->>'aitBasis' IN ('off','commission','eligible')
     AND (currency='BDT' OR input->>'aitBasis'='off') AND (input->>'aitRate')::numeric BETWEEN 0 AND 100
     AND (input->>'aitBasis'<>'off' OR (input->>'aitRate')::numeric=0)) IS NOT TRUE
     THEN RAISE EXCEPTION 'PRICING_INVALID' USING ERRCODE='23514'; END IF;
   result:=(input-'operationId')||jsonb_build_object('version',(input->>'version')::int+1);
   SELECT settings INTO replay FROM config.receipt_pricing_versions WHERE
     (tenant_id,company_id,actor_id,operation_id)=(t,c,a,(input->>'operationId')::uuid);
   IF FOUND THEN
    IF replay<>result THEN RAISE EXCEPTION 'PRICING_STALE' USING ERRCODE='23514'; END IF;
    RETURN replay;
   END IF;
 END IF;
 SELECT settings INTO cur FROM config.receipt_pricing_versions WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
 cur:=coalesce(cur,'{"version":0,"mode":"manual","aitBasis":"off","aitRate":"0"}'::jsonb);
 IF op<>'save' THEN RETURN cur; END IF;
 IF cur->>'version' IS DISTINCT FROM input->>'version' THEN RAISE EXCEPTION 'PRICING_STALE' USING ERRCODE='23514'; END IF;
 INSERT INTO config.receipt_pricing_versions(tenant_id,company_id,version,operation_id,actor_id,settings)
 VALUES(t,c,(result->>'version')::int,(input->>'operationId')::uuid,a,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION travel.receipt_pricing(text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION travel.receipt_pricing(text,text,text,jsonb) TO erp_app_runtime;
-- Use the application precision of four places at the persisted amount boundary.
CREATE FUNCTION travel.validate_ticket_price(p jsonb,base_cost numeric,base_tax numeric,policy jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE fare numeric:=(p->>'fare')::numeric; tax numeric:=(p->>'tax')::numeric;
 rate numeric:=(p->>'commissionRate')::numeric; earned numeric:=round((fare-tax)*rate/100,4);
 ait_base numeric:=(p->>'aitBase')::numeric; ait_rate numeric:=(p->>'aitRate')::numeric;
BEGIN
 IF (p->>'mode'='calculator' AND policy->>'mode'='calculator' AND p->>'version'=policy->>'version'
 AND tax=base_tax AND tax BETWEEN 0 AND fare AND rate BETWEEN 0 AND 100 AND earned=(p->>'commission')::numeric
 AND base_cost=fare-earned AND base_cost>0 AND p->>'aitBasis'=policy->>'aitBasis'
 AND ait_rate BETWEEN 0 AND 100 AND (p->>'ait')::numeric=round(ait_base*ait_rate/100,4)
 AND CASE policy->>'aitBasis' WHEN 'off' THEN ait_rate=0 AND ait_base=0 WHEN 'commission' THEN ait_base=earned
 WHEN 'eligible' THEN ait_base BETWEEN 0 AND fare ELSE false END) IS NOT TRUE
 THEN RAISE EXCEPTION 'PRICING_INVALID' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION travel.validate_ticket_price(jsonb,numeric,numeric,jsonb) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION travel.validate_sale_pricing() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE policy jsonb; l jsonb; extra numeric; old_price jsonb;
BEGIN
 IF NEW.draft->>'kind' IS DISTINCT FROM 'sale' THEN RETURN NEW; END IF;
 IF accounting.journal_company_scope(NEW.tenant_id,NEW.company_id) IS NOT TRUE THEN RAISE EXCEPTION 'INSUFFICIENT_SCOPE' USING ERRCODE='42501'; END IF;
 IF NEW.revision=1 THEN
   SELECT settings INTO policy FROM config.receipt_pricing_versions WHERE (tenant_id,company_id)=(NEW.tenant_id,NEW.company_id) ORDER BY version DESC LIMIT 1;
 ELSE
   SELECT draft#>'{lines,0,pricing}' INTO old_price FROM travel.ticket_revisions
    WHERE (tenant_id,company_id,document_id,revision)=(NEW.tenant_id,NEW.company_id,NEW.document_id,NEW.revision-1);
   policy:=old_price;
 END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(NEW.draft->'lines') LOOP
   IF ((l ? 'pricing') IS DISTINCT FROM (coalesce(policy->>'mode','manual')='calculator'))
     OR (l ? 'pricing' AND (l#>>'{pricing,version}') IS DISTINCT FROM policy->>'version')
    THEN RAISE EXCEPTION 'PRICING_STALE' USING ERRCODE='23514'; END IF;
   IF l ? 'pricing' THEN
    SELECT coalesce(sum((x->>'cost')::numeric),0) INTO extra FROM jsonb_array_elements(l->'ancillaries') x;
    PERFORM travel.validate_ticket_price(l->'pricing',(l->>'cost')::numeric-extra,(l->>'supplierTax')::numeric,policy);
   END IF;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION travel.validate_sale_pricing() FROM PUBLIC,erp_app_runtime;
CREATE TRIGGER ticket_price_check BEFORE INSERT ON travel.ticket_revisions FOR EACH ROW EXECUTE FUNCTION travel.validate_sale_pricing();

-- Extend the existing guarded master command, privacy projection and correction gateway.
DO $change$
DECLARE def text;
BEGIN
 def:=pg_get_functiondef('travel.ticket_master(text,text,text,text,jsonb)'::regprocedure);
 IF strpos(def,$a$'costPrice','sellPrice','taxAmount'$a$)=0 THEN RAISE EXCEPTION 'Unknown route fields'; END IF;
 def:=replace(def,$a$'costPrice','sellPrice','taxAmount'$a$,$b$'costPrice','sellPrice','taxAmount','referenceFare','commissionRate','sourceCommissions'$b$);
 def:=replace(def,$a$m.details - 'costPrice'$a$,$b$m.details - ARRAY['costPrice','referenceFare','commissionRate','sourceCommissions']$b$);
 def:=replace(def,$a$IF entry_details ? 'costPrice' THEN$a$,$b$IF entry_details ?| ARRAY['costPrice','referenceFare','commissionRate','sourceCommissions'] THEN$b$);
 def:=replace(def,$a$IF entry.details ? 'costPrice' THEN$a$,$b$entry_details:=entry_details||jsonb_strip_nulls(jsonb_build_object('referenceFare',entry.details->'referenceFare','commissionRate',entry.details->'commissionRate','sourceCommissions',entry.details->'sourceCommissions'));
    IF entry.details ? 'costPrice' THEN$b$);
 EXECUTE def;
 def:=pg_get_functiondef('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)'::regprocedure);
 IF strpos(def,$a$x.item-ARRAY['cost','supplierTax','ancillaries']$a$)=0 THEN RAISE EXCEPTION 'Unknown ticket projection'; END IF;
 EXECUTE replace(def,$a$x.item-ARRAY['cost','supplierTax','ancillaries']$a$,$b$x.item-ARRAY['cost','supplierTax','ancillaries','pricing']$b$);
 def:=pg_get_functiondef('travel.receipt_control(text,text,text,jsonb,text)'::regprocedure);
 IF strpos(def,$a$sale_delta:=travel.ticket_amount(change->>'sell')+prior_price$a$)=0 THEN RAISE EXCEPTION 'Unknown receipt pricing path'; END IF;
 def:=replace(def,$a$sale_delta:=travel.ticket_amount(change->>'sell')+prior_price$a$,$b$
     IF (line ? 'pricing') IS DISTINCT FROM (change ? 'pricing') THEN RAISE EXCEPTION 'PRICING_INVALID' USING ERRCODE='23514'; END IF;
     IF line ? 'pricing' THEN
       PERFORM travel.validate_ticket_price(change->'pricing',travel.ticket_amount(change->>'cost'),(change#>>'{pricing,tax}')::numeric,line->'pricing');
       tax:=(change#>>'{pricing,tax}')::numeric-(line#>>'{pricing,tax}')::numeric;
       line:=jsonb_set(line,'{pricing}',change->'pricing');
     END IF;
     sale_delta:=travel.ticket_amount(change->>'sell')+prior_price$b$);
 EXECUTE def;
END $change$;
COMMIT;
