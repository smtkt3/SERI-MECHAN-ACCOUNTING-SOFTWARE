-- ADR-046. Extend the existing permission-checked, company-locked, idempotent gateway.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE business.payroll_runs
 ADD COLUMN referred_by uuid,
 ADD COLUMN referred_to uuid,
 ADD COLUMN referred_at timestamptz(6),
 ADD COLUMN review_note varchar(500),
 ADD COLUMN returned boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT payroll_review_route CHECK (
   (NOT returned OR state='rejected') AND
   ((referred_by IS NULL AND referred_to IS NULL AND referred_at IS NULL AND review_note IS NULL)
    OR (referred_by IS NOT NULL AND referred_to IS NOT NULL AND referred_at IS NOT NULL
        AND review_note IS NOT NULL AND referred_by<>prepared_by AND referred_to<>prepared_by
        AND referred_by<>referred_to AND (approved_by IS NULL OR approved_by=referred_to)))
 );
CREATE OR REPLACE FUNCTION business.payroll_reviewers(t uuid,c uuid,actor uuid,maker uuid)
 RETURNS TABLE(id uuid,name text) LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE previous_tenant text:=current_setting('app.internal_privileged_tenant_id',true);
 branch uuid:=platform.operating_branch(); member uuid; candidate text;
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR actor IS DISTINCT FROM platform.current_actor_id() THEN RETURN; END IF;
 PERFORM set_config('app.internal_privileged_tenant_id',t::text,true);
 FOR member IN
   SELECT cm.user_id FROM platform.company_memberships cm
   WHERE (cm.tenant_id,cm.company_id,cm.status)=(t,c,'active') AND cm.user_id NOT IN(actor,maker)
    AND (NOT EXISTS(SELECT FROM platform.branch_memberships bm
         WHERE (bm.tenant_id,bm.company_id,bm.user_id)=(t,c,cm.user_id))
        OR EXISTS(SELECT FROM platform.branch_memberships bm
         WHERE (bm.tenant_id,bm.company_id,bm.user_id,bm.branch_id,bm.status)=(t,c,cm.user_id,branch,'active')))
 LOOP
   candidate:=business.exception_staff(t,c,member,ARRAY['platform.company.read','payroll.run.approve']);
   IF candidate IS NOT NULL THEN RETURN QUERY SELECT member,candidate; END IF;
 END LOOP;
 PERFORM set_config('app.internal_privileged_tenant_id',coalesce(previous_tenant,''),true);
END $fn$;
REVOKE ALL ON FUNCTION business.payroll_reviewers(uuid,uuid,uuid,uuid) FROM PUBLIC,erp_app_runtime;

DO $migration$
DECLARE d text; a text; b text;
BEGIN
 SELECT pg_get_functiondef('business.payroll_run_view(business.payroll_runs,boolean,boolean,boolean,boolean)'::regprocedure) INTO d;
 FOR a,b IN SELECT * FROM (VALUES
 ($o$'canReview',review AND r.state='pending' AND r.prepared_by<>platform.current_actor_id()$o$,
 $n$'returned',r.returned,'referred',r.referred_to IS NOT NULL,
   'canReview',review AND r.state='pending' AND r.prepared_by<>platform.current_actor_id()
       AND (r.referred_to IS NULL OR r.referred_to=platform.current_actor_id())$n$),
 ($o$'canRelease',release AND r.state='posted'$o$,$n$'canRelease',release AND r.state='posted'
       AND platform.current_actor_id() IS DISTINCT FROM r.referred_by$n$),
 ($o$'digest',r.digest,'slips'$o$,$n$'digest',r.digest,
       'reviewRequestedAt',r.referred_at,'reviewNote',r.review_note,
       'assignedName',CASE WHEN r.referred_to IS NOT NULL THEN business.exception_staff(r.tenant_id,r.company_id,r.referred_to,ARRAY['payroll.run.approve']) END,
       'reviewers',CASE WHEN review AND r.state='pending' AND r.referred_to IS NULL AND r.prepared_by<>platform.current_actor_id()
       THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name) ORDER BY x.name,x.id)
              FROM business.payroll_reviewers(r.tenant_id,r.company_id,platform.current_actor_id(),r.prepared_by) x),'[]') ELSE '[]'::jsonb END,
       'slips'$n$)
 ) patches(old_sql,new_sql) LOOP
   IF cardinality(string_to_array(d,a))<>2 THEN RAISE EXCEPTION 'Unexpected payroll view definition %',left(a,44); END IF;
   d:=replace(d,a,b);
 END LOOP;
 EXECUTE d;
 SELECT pg_get_functiondef('business.payroll_access(text,text,text,text,uuid,jsonb)'::regprocedure) INTO d;
 FOR a,b IN SELECT * FROM (VALUES
 ($o$CASE WHEN private_slips THEN jsonb_build_object('people'$o$,$n$CASE WHEN private_slips AND batch.state='posted' THEN jsonb_build_object('people'$n$),
 ($o$IF country IS NULL THEN RETURN result; END IF;$o$,
 $n$IF country IS NULL THEN RETURN result; END IF;
 IF tab='tasks' THEN
   RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(item ORDER BY priority,ts DESC) FROM (
     SELECT 1 priority,NULL::timestamptz ts,jsonb_build_object('kind','policy') item
       FROM business.payroll_policies pol WHERE (pol.tenant_id,pol.company_id)=(t,c) AND review AND pol.status='draft'
       AND pol.prepared_by<>actor AND pol.version=(SELECT max(z.version) FROM business.payroll_policies z WHERE (z.tenant_id,z.company_id)=(t,c))
     UNION ALL
     SELECT 2,x.submitted_at,jsonb_build_object('kind',CASE WHEN x.state='posted' THEN 'payment' WHEN x.returned THEN 'returned'
        WHEN x.referred_to IS NULL THEN 'review' ELSE 'additional' END,'id',x.id,'period',to_char(x.period_start,'YYYY-MM'))
       FROM business.payroll_runs x
       WHERE (x.tenant_id,x.company_id)=(t,c) AND x.operating_branch_id IS NOT DISTINCT FROM platform.operating_branch()
       AND ((review AND x.state='pending' AND x.prepared_by<>actor AND (x.referred_to IS NULL OR x.referred_to=actor))
         OR (prep AND x.returned AND x.prepared_by=actor AND NOT EXISTS(SELECT FROM business.payroll_runs newer
          WHERE (newer.tenant_id,newer.company_id,newer.period_start)=(t,c,x.period_start)
          AND newer.operating_branch_id IS NOT DISTINCT FROM x.operating_branch_id AND newer.submitted_at>x.submitted_at))
         OR (release AND x.state='posted' AND actor NOT IN(x.prepared_by,x.approved_by) AND actor IS DISTINCT FROM x.referred_by
           AND EXISTS(SELECT FROM jsonb_array_elements(x.snapshot->'dues') due WHERE NOT EXISTS(SELECT FROM business.payroll_settlements paid
            WHERE (paid.tenant_id,paid.company_id,paid.run_id,paid.code)=(t,c,x.id,due->>'code') AND paid.journal_id IS NOT NULL))))
     UNION ALL
     SELECT 3,av.prepared_at,jsonb_build_object('kind',CASE WHEN av.state='pending' THEN 'advance' ELSE 'disburse' END,'id',av.id)
       FROM business.payroll_advances av WHERE (av.tenant_id,av.company_id)=(t,c)
        AND (platform.operating_branch() IS NULL OR av.branch_id=platform.operating_branch())
        AND ((review AND av.state='pending' AND av.prepared_by<>actor)
        OR (release AND av.state='approved' AND actor NOT IN(av.prepared_by,av.approved_by)))
   ) queue),'[]'::jsonb));
 END IF;$n$),
 ($o$IF input->>'decision'='reject' THEN
     UPDATE business.payroll_runs SET state='rejected',reason=input->>'reason'$o$,
 $n$IF coalesce(input->>'decision','') NOT IN ('approve','reject','return','refer','confirm')
      OR (r.referred_to IS NOT NULL AND (actor<>r.referred_to OR input->>'decision' IN ('refer','approve')))
      OR (r.referred_to IS NULL AND input->>'decision'='confirm')
      OR (input->>'decision' IN ('return','reject','refer') AND length(trim(coalesce(input->>'reason',''))) NOT BETWEEN 10 AND 500)
   THEN RAISE EXCEPTION 'PAYROLL_REVIEW_ROUTE' USING ERRCODE='23514'; END IF;
   IF input->>'decision'='refer' THEN
     IF NOT EXISTS(SELECT FROM business.payroll_reviewers(t,c,actor,r.prepared_by) x WHERE x.id=(input->>'reviewerId')::uuid)
     THEN RAISE EXCEPTION 'PAYROLL_REVIEW_ROUTE' USING ERRCODE='23514'; END IF;
     UPDATE business.payroll_runs SET referred_by=actor,referred_to=(input->>'reviewerId')::uuid,referred_at=clock_timestamp(),review_note=input->>'reason'
       WHERE (tenant_id,company_id,id)=(t,c,r.id) RETURNING * INTO r;
   ELSIF input->>'decision' IN ('reject','return') THEN
     UPDATE business.payroll_runs SET state='rejected',returned=(input->>'decision'='return'),reason=input->>'reason'$n$),
 ($o$result:=jsonb_build_object('id',r.id,'state',r.state,'journalId',r.journal_id);$o$,
 $n$result:=jsonb_build_object('id',r.id,'state',r.state,'journalId',r.journal_id,'decision',input->>'decision');$n$),
 ($o$IF r.state<>'posted' OR actor IN (r.prepared_by,r.approved_by) THEN$o$,
 $n$IF r.state<>'posted' OR actor=r.referred_by OR actor IN (r.prepared_by,r.approved_by) THEN$n$)
 ) patches(old_sql,new_sql) LOOP
   IF cardinality(string_to_array(d,a))<>2 THEN RAISE EXCEPTION 'Unexpected payroll gateway definition %',left(a,44); END IF;
   d:=replace(d,a,b);
 END LOOP;
 EXECUTE d;
END $migration$;
COMMIT;
