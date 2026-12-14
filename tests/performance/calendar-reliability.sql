-- Run with psql -X as postgres on a disposable synthetic clone with no worker.
-- Supply tenant, company, actor and subject for its synthetic administrator.
-- No messages leave PostgreSQL. The simulated acknowledgements roll back with the fixtures.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='3s';
SET LOCAL app.current_scope_level='company';
SET LOCAL app.current_tenant_id=:'tenant';
SET LOCAL app.current_company_id=:'company';
SET LOCAL app.current_actor_id=:'actor';
SET LOCAL app.smoke_subject=:'subject';

DO $smoke$
DECLARE
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  subject text:=current_setting('app.smoke_subject');
  today date:=(statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  opening timestamptz:=business.calendar_reminder_time(today+1);
  ids uuid[]:='{}';
  saved jsonb;
  items jsonb;
  lease jsonb;
  previous_id uuid;
  payload jsonb;
BEGIN
  IF session_user<>'postgres' OR NOT EXISTS (
    SELECT 1 FROM platform.companies
    WHERE (tenant_id,id)=(t,c) AND legal_name LIKE '%(Synthetic)%'
  ) THEN RAISE EXCEPTION 'Requires postgres on the isolated synthetic fixture'; END IF;
  IF opening IS DISTINCT FROM ((today+time '09:00') AT TIME ZONE 'Asia/Kuala_Lumpur')
    OR opening IS DISTINCT FROM ((today+time '01:00') AT TIME ZONE 'UTC')
    THEN RAISE EXCEPTION 'Unexpected reminder cutoff'; END IF;

  -- Two due today, two due tomorrow. Only the first was enabled yesterday.
  FOR n IN 1..4 LOOP
    saved:=business.calendar_access(subject,'save',jsonb_build_object(
      'operationId',gen_random_uuid(),'kind','task','title','Synthetic reminder '||n,
      'notes','','dueDate',today+CASE WHEN n>2 THEN 1 ELSE 0 END,
      'assigneeId',actor,'state','open','remind',true));
    IF saved->>'id' IS NULL THEN RAISE EXCEPTION 'Fixture save failed: %',saved->>'error'; END IF;
    ids:=array_append(ids,(saved->>'id')::uuid);
  END LOOP;
  UPDATE business.calendar_entries SET reminder_enabled_at=opening-interval '1 day'
    WHERE (tenant_id,company_id,id)=(t,c,ids[1]);

  SET LOCAL ROLE erp_app_runtime;
  items:=business.calendar_access(subject,'list',jsonb_build_object('from',today,'to',today+1))->'items';
  IF (items @> jsonb_build_array(
    jsonb_build_object('id',ids[1],'delivery','missed'),
    jsonb_build_object('id',ids[2],'delivery','suppressed')
  )) IS NOT TRUE THEN RAISE EXCEPTION 'Expected one missed and one suppressed reminder'; END IF;

  IF statement_timestamp()<opening THEN
    IF business.calendar_access(subject,'claim','{}') IS DISTINCT FROM 'null'::jsonb
      THEN RAISE EXCEPTION 'Claim before 09:00 MYT'; END IF;
    RAISE NOTICE 'Cutoff and closed windows passed. Repeat after 09:00 MYT for capture checks.';
    RETURN;
  END IF;

  FOR n IN 1..2 LOOP
    lease:=business.calendar_access(subject,'claim','{}');
    IF (((lease->>'entryId')::uuid IN (ids[3],ids[4]))
      AND (lease->>'entryId')::uuid IS DISTINCT FROM previous_id
      AND (lease->>'dueDate')::date=today+1 AND (lease->>'attempt')::int=1
      AND (lease->>'leaseUntil')::timestamptz>clock_timestamp()) IS NOT TRUE
      THEN RAISE EXCEPTION 'Expected a distinct current lease for each synthetic reminder'; END IF;
    previous_id:=(lease->>'entryId')::uuid;
    payload:=jsonb_build_object('id',lease->>'id','lease',lease->>'lease','outcome','captured');
    IF business.calendar_access(subject,'finish',payload||jsonb_build_object('lease',gen_random_uuid()))
      IS DISTINCT FROM '{"updated":false}'::jsonb THEN RAISE EXCEPTION 'Accepted wrong lease'; END IF;
    IF business.calendar_access(subject,'finish',payload) IS DISTINCT FROM '{"updated":true}'::jsonb
      THEN RAISE EXCEPTION 'Capture acknowledgement failed'; END IF;
    IF business.calendar_access(subject,'finish',payload) IS DISTINCT FROM '{"updated":false}'::jsonb
      THEN RAISE EXCEPTION 'Accepted duplicate acknowledgement'; END IF;
  END LOOP;
  IF business.calendar_access(subject,'claim','{}') IS DISTINCT FROM 'null'::jsonb
    THEN RAISE EXCEPTION 'Unexpected additional claim, check for other eligible fixture entries'; END IF;
  items:=business.calendar_access(subject,'list',jsonb_build_object('from',today+1,'to',today+1))->'items';
  IF (items @> jsonb_build_array(
    jsonb_build_object('id',ids[3],'delivery','captured'),
    jsonb_build_object('id',ids[4],'delivery','captured')
  )) IS NOT TRUE THEN RAISE EXCEPTION 'Expected both captures in Calendar'; END IF;
  RAISE NOTICE 'Cutoff, closed windows, distinct leases, duplicate prevention and capture passed.';
END
$smoke$;
ROLLBACK;
