-- Keep the existing all-company register and its history separate from branch counts.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='90s';
ALTER TABLE audit.control_events
  ADD COLUMN branch_id uuid,
  ADD CONSTRAINT daily_cash_branch_only CHECK (branch_id IS NULL OR area='daily-cash'),
  ADD CONSTRAINT daily_cash_branch_owner FOREIGN KEY (tenant_id,company_id,branch_id)
    REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT;
DO $unique$
DECLARE previous_name text;
BEGIN
 SELECT conname INTO STRICT previous_name FROM pg_constraint
 WHERE conrelid='audit.control_events'::regclass AND contype='u'
 AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, company_id, area, source, key_day, version)';
 EXECUTE format('ALTER TABLE audit.control_events DROP CONSTRAINT %I',previous_name);
END $unique$;
ALTER TABLE audit.control_events ADD CONSTRAINT cash_scope_version
 UNIQUE NULLS NOT DISTINCT (tenant_id,company_id,area,source,key_day,branch_id,version);
CREATE POLICY cash_branch ON audit.control_events AS RESTRICTIVE
 FOR ALL TO erp_migrator,erp_app_runtime
 USING (area<>'daily-cash' OR branch_id IS NOT DISTINCT FROM (SELECT platform.operating_branch()))
 WITH CHECK (area<>'daily-cash' OR branch_id IS NOT DISTINCT FROM (SELECT platform.operating_branch()));

-- The ledger's restrictive journal policies filter rows before aggregation.
-- Preserve existing company stamps verbatim. Even zero-movement registers
-- receive distinct branch, date and account bound stamps.
DO $change$
DECLARE
 body text:=pg_get_functiondef('business.cash_position(uuid,uuid,uuid,date)'::regprocedure);
 marker text:=$m$md5(concat(count(*),'/',sum(base_debit),'/',sum(base_credit),'/',max(posted_at)))$m$;
 patch record;
BEGIN
 IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected cash position definition'; END IF;
 EXECUTE replace(body,marker,'CASE WHEN (SELECT platform.operating_branch()) IS NULL THEN '||marker||
    $m$ ELSE md5(concat(t,'/',c,'/',(SELECT platform.operating_branch()),'/',k,'/',d-date '2000-01-01','/',count(*),
     '/',sum(base_debit),'/',sum(base_credit),'/',extract(epoch FROM max(posted_at)))) END$m$);

 body:=pg_get_functiondef('business.control_access(text,text,jsonb)'::regprocedure);
 FOR patch IN SELECT * FROM (VALUES
  ($m$ act text:=args->>'action';$m$,
   $n$ cash_branch_id uuid:=platform.operating_branch();
 act text:=args->>'action';$n$),
  ($m$OR platform.operating_branch() IS NOT NULL OR section IS NULL$m$,
   $n$OR (cash_branch_id IS NOT NULL AND (
    section IS DISTINCT FROM 'daily-cash' OR act IS NULL OR act NOT IN ('list','count','approve','return')
    OR cash_branch_id IS DISTINCT FROM nullif(current_setting('app.operating_branch',true),'')::uuid
    OR NOT EXISTS (SELECT FROM platform.branches br WHERE (br.tenant_id,br.company_id,br.id)=(t,c,cash_branch_id)
      AND br.status='active')
 )) OR section IS NULL$n$),
  ($m$WHERE (h.tenant_id,h.company_id,h.area)=(t,c,section)$m$,
   $n$WHERE (h.tenant_id,h.company_id,h.area)=(t,c,section)
 AND h.branch_id IS NOT DISTINCT FROM cash_branch_id$n$),
  ($m$(tenant_id,company_id,area,source,key_day)=(t,c,section,b.id,d) ORDER BY$m$,
   $n$(tenant_id,company_id,area,source,key_day)=(t,c,section,b.id,d)
 AND branch_id IS NOT DISTINCT FROM cash_branch_id ORDER BY$n$),
  ($m$IF replay.area<>section OR replay.command<>args THEN$m$,
   $n$IF replay.branch_id IS DISTINCT FROM cash_branch_id OR replay.area<>section OR replay.command<>args THEN$n$),
  ($m$(h.tenant_id,h.company_id,h.area,h.source,h.key_day)=(t,c,section,k,d) ORDER BY$m$,
   $n$(h.tenant_id,h.company_id,h.area,h.source,h.key_day)=(t,c,section,k,d)
 AND h.branch_id IS NOT DISTINCT FROM cash_branch_id ORDER BY$n$),
  ($m$IF old.command->>'action' IS DISTINCT FROM 'count' OR pos.stamp IS DISTINCT FROM old.snapshot->>'stamp' THEN$m$,
   $n$IF old.command->>'action' IS DISTINCT FROM 'count' OR pos.stamp IS DISTINCT FROM old.snapshot->>'stamp'
 OR ((cash_branch_id IS NOT NULL OR args ? 'stamp') AND pos.stamp IS DISTINCT FROM args->>'stamp') THEN$n$),
  ($m$actor,op,command,snapshot,task)$m$,$n$actor,op,command,snapshot,task,branch_id)$n$),
  ($m$a,op,args,snap,task_id);$m$,$n$a,op,args,snap,task_id,cash_branch_id);$n$)
 ) AS changes(anchor,replacement)
 LOOP
   IF cardinality(string_to_array(body,patch.anchor))<>2 THEN RAISE EXCEPTION 'Unexpected control gateway at %',patch.anchor; END IF;
   body:=replace(body,patch.anchor,patch.replacement);
 END LOOP;
 EXECUTE body;
END $change$;
COMMIT;

