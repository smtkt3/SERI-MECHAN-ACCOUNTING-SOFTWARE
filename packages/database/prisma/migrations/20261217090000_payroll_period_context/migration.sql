
BEGIN;
SET LOCAL lock_timeout='8s';

-- Keep the existing authorization and accounting paths. The optional month
-- changes only the policy and employee revisions returned to the preparer.
DO $migration$
DECLARE
  definition text;
  original text;
  replacement text;
BEGIN
  SELECT pg_get_functiondef('business.payroll_access(text,text,text,text,uuid,jsonb)'::regprocedure) INTO STRICT definition;
  FOR original,replacement IN SELECT x.old,x.new FROM (VALUES
    ($from$profile_version int; employee_id uuid;$from$,
     $to$profile_version int; target_employee_id uuid;$to$),
    ($from$employee_id:=(input->>'id')::uuid$from$,
     $to$target_employee_id:=(input->>'id')::uuid$to$),
    ($from$IF employee_id IS NULL THEN$from$,
     $to$IF target_employee_id IS NULL THEN$to$),
    ($from$employee_id:=accounting.journal_uuid_v7(); current_version:=0;
     INSERT INTO business.payroll_employees VALUES(employee_id,t,c,code_value);$from$,
     $to$target_employee_id:=accounting.journal_uuid_v7(); current_version:=0;
     INSERT INTO business.payroll_employees VALUES(target_employee_id,t,c,code_value);$to$),
    ($from$(t,c,employee_id,code_value)$from$,
     $to$(t,c,target_employee_id,code_value)$to$),
    ($from$VALUES(t,c,employee_id,current_version+1$from$,
     $to$VALUES(t,c,target_employee_id,current_version+1$to$),
    ($from$jsonb_build_object('id',employee_id,'version',current_version+1)$from$,
     $to$jsonb_build_object('id',target_employee_id,'version',current_version+1)$to$),
    ($from$   IF NOT private_slips THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;$from$,
     $to$   IF NOT private_slips THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
   IF tab='batch' AND input ? 'period' THEN
     first_day:=((input->>'period')||'-01')::date;
     date_value:=(first_day+interval '1 month - 1 day')::date;
   END IF;$to$),
    ($from$AND status='approved' AND effective_from<=company_day$from$,
     $to$AND status='approved' AND effective_from<=coalesce(first_day,company_day)$to$),
    ($from$         SELECT * FROM business.payroll_employee_versions v WHERE (v.tenant_id,v.company_id,v.employee_id)=(t,c,e.id)
         ORDER BY v.version DESC LIMIT 1
       ) rev WHERE (e.tenant_id,e.company_id)=(t,c)$from$,
     $to$         SELECT * FROM business.payroll_employee_versions v WHERE (v.tenant_id,v.company_id,v.employee_id)=(t,c,e.id)
         AND (date_value IS NULL OR v.effective_from<=date_value)
         ORDER BY CASE WHEN date_value IS NOT NULL THEN v.effective_from END DESC,v.version DESC LIMIT 1
       ) rev WHERE (e.tenant_id,e.company_id)=(t,c)
       AND (date_value IS NULL OR (rev.start_date<=date_value AND coalesce(rev.end_date,date_value)>=first_day))$to$)
  ) x(old,new)
  LOOP
    IF cardinality(string_to_array(definition,original)) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected payroll workspace function for the period context migration';
    END IF;
    definition:=replace(definition,original,replacement);
  END LOOP;
  EXECUTE definition;

  SELECT pg_get_functiondef('business.payroll_run_view(business.payroll_runs,boolean,boolean,boolean,boolean)'::regprocedure) INTO STRICT definition;
  original:=$from$'journalId',r.journal_id,'reason',r.reason)$from$;
  replacement:=$to$'journalId',r.journal_id,'reason',r.reason,
   'settled',r.state='posted' AND jsonb_array_length(r.snapshot->'dues')>0 AND NOT EXISTS (
     SELECT FROM jsonb_array_elements(r.snapshot->'dues') due WHERE NOT EXISTS (
       SELECT FROM business.payroll_settlements s
       WHERE (s.tenant_id,s.company_id,s.run_id,s.code)=(r.tenant_id,r.company_id,r.id,due->>'code')
         AND s.journal_id IS NOT NULL
     )
   ))$to$;
  IF cardinality(string_to_array(definition,original)) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected payroll run view for the settlement summary migration';
  END IF;
  EXECUTE replace(definition,original,replacement);
END $migration$;

COMMIT;

