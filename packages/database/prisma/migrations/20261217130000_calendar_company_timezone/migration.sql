BEGIN;
SET LOCAL lock_timeout='8s';

-- Change only the business-day and scheduling expressions. Keep the private
-- function's signature, caller checks, grants and existing reminder leases.
DO $migration$
DECLARE
  definition text;
  original text;
  replacement text;
BEGIN
  SELECT pg_get_functiondef('business.calendar_access_scoped(text,text,jsonb)'::regprocedure)
    INTO STRICT definition;
  FOR original,replacement IN SELECT x.old,x.new FROM (VALUES
    ($from$today date:=(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;$from$,
     $to$company_zone text;
  today date;$to$),
    ($from$PERFORM set_config('app.journal_gateway','on',true);$from$,
     $to$SELECT cp.timezone INTO STRICT company_zone FROM platform.companies cp
    WHERE cp.tenant_id=t AND cp.id=c AND cp.status='active';
  today := (clock_timestamp() AT TIME ZONE company_zone)::date;
  PERFORM set_config('app.journal_gateway','on',true);$to$),
    ($from$business.calendar_reminder_time(today+1)$from$,
     $to$((today+time '09:00') AT TIME ZONE company_zone)$to$),
    ($from$AT TIME ZONE 'Asia/Kuala_Lumpur'$from$,
     $to$AT TIME ZONE company_zone$to$)
  ) AS x(old,new)
  LOOP
    IF strpos(definition,original)=0 THEN
      RAISE EXCEPTION 'Unexpected calendar function revision';
    END IF;
    definition:=replace(definition,original,replacement);
  END LOOP;
  IF strpos(definition,'Asia/Kuala_Lumpur')>0 OR strpos(definition,'calendar_reminder_time(')>0 THEN
    RAISE EXCEPTION 'Unexpected fixed timezone in scoped calendar';
  END IF;
  EXECUTE definition;
END
$migration$;
COMMIT;
