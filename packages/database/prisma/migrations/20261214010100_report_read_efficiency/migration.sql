BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- The pre-branch implementation computes the identical debtCoverage object. Branch
-- balances and sales charts are appended by the two dashboard wrappers only.
-- Keep the authorization, version and cursor checks in the existing read path.
DO $report$
DECLARE
  definition text := pg_get_functiondef('travel.ticketing_read_before_branch(text,text,text,uuid,jsonb)'::regprocedure);
  original text := 'dashboard:=travel.ticket_dashboard(t,c,as_of,first_day,last_day,disclose_cash);';
  revised text := $body$IF view_name='dashboard' THEN
    dashboard:=travel.ticket_dashboard(t,c,as_of,first_day,last_day,disclose_cash);
  ELSE
    dashboard:=travel.ticket_dashboard_before_branch(t,c,as_of,first_day,last_day,disclose_cash);
  END IF;$body$;
BEGIN
  IF strpos(definition,original)=0 OR
     strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 OR
     to_regprocedure('travel.ticket_dashboard_before_branch(uuid,uuid,date,date,date,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Unexpected ticket report implementation';
  END IF;
  EXECUTE replace(definition,original,revised);
END $report$;

-- Browsing never consumes the ordered full-result hash. The API default and
-- every print page retain the original snapshot algorithm, including draft
-- revisions, finance versions, actor, company and disclosure permissions.
DO $register$
DECLARE
  definition text := pg_get_functiondef('travel.sale_receipt_register(text,jsonb)'::regprocedure);
  original text := $old$jsonb_build_object('snapshot',md5(jsonb_build_array(tenant,company,actor,can_cost,can_contact,(SELECT version FROM finance.ticketing_report_versions WHERE tenant_id=tenant AND company_id=company),(SELECT array_agg(md5(id::text||':'||version::text) ORDER BY id) FROM matched))::text),'total',total$old$;
  revised text := $body$CASE WHEN filters->'includeSnapshot' = 'false'::jsonb THEN '{}'::jsonb
      ELSE jsonb_build_object('snapshot',md5(jsonb_build_array(
        tenant,company,actor,can_cost,can_contact,
        (SELECT version FROM finance.ticketing_report_versions WHERE tenant_id=tenant AND company_id=company),
        (SELECT array_agg(md5(id::text||':'||version::text) ORDER BY id) FROM matched)
      )::text)) END || jsonb_build_object('total',total$body$;
BEGIN
  IF strpos(definition,original)=0 OR
     strpos(substr(definition,strpos(definition,original)+length(original)),original)>0 THEN
    RAISE EXCEPTION 'Unexpected receipt register implementation';
  END IF;
  EXECUTE replace(definition,original,revised);
END $register$;

COMMIT;
