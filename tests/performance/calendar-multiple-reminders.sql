-- Run with psql -X as postgres on an isolated synthetic restore with no worker.
-- Supply tenant, company, actor and subject for its synthetic administrator.
-- Every fixture and simulated acknowledgement rolls back. This script sends no email.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '3s';
SET LOCAL app.current_scope_level = 'company';
SET LOCAL app.current_tenant_id = :'tenant';
SET LOCAL app.current_company_id = :'company';
SET LOCAL app.current_actor_id = :'actor';
SET LOCAL app.smoke_subject = :'subject';

DO $smoke$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  subject text := current_setting('app.smoke_subject');
  today date := (statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  opening timestamptz := (today + time '09:00') AT TIME ZONE 'Asia/Kuala_Lumpur';
  cutoff timestamptz := ((today + 1) + time '00:00') AT TIME ZONE 'Asia/Kuala_Lumpur';
  range_args jsonb := jsonb_build_object('from', today - 2, 'to', today + 10);
  args jsonb;
  base_args jsonb;
  edit_args jsonb;
  invalid jsonb;
  saved jsonb;
  entries jsonb;
  entry jsonb;
  reminder jsonb;
  claim jsonb;
  ack jsonb;
  selected_delivery jsonb;
  assignee uuid;
  assigned_email text;
  future_id uuid;
  first_id uuid;
  second_id uuid;
  legacy_id uuid;
  legacy_mail_id uuid := gen_random_uuid();
  first_activation jsonb;
  first_slot_claim uuid;
  retry_lease jsonb;
  seen integer[] := '{}';
  offset_days integer;
BEGIN
  IF session_user <> 'postgres'
    OR current_database() !~ '^erp_sm_calendar_rehearsal_[0-9]{8}$'
    OR NOT EXISTS (
      SELECT 1 FROM platform.companies
      WHERE (tenant_id, id) = (t, c) AND legal_name LIKE '%(Synthetic)%'
    )
  THEN RAISE EXCEPTION 'An isolated synthetic calendar rehearsal is required'; END IF;

  SELECT s.id, s.email INTO assignee, assigned_email
  FROM business.calendar_staff(t, c, actor) s
  WHERE s.email LIKE '%.invalid'
  ORDER BY (s.id = actor), s.id
  LIMIT 1;
  IF assignee IS NULL THEN RAISE EXCEPTION 'Missing an eligible synthetic assignee'; END IF;

  -- Stop fixture reminders from competing with these claims. Rollback restores all states.
  UPDATE business.calendar_entries SET state = 'done'
  WHERE (tenant_id, company_id, state) = (t, c, 'open');

  SET LOCAL ROLE erp_app_runtime;
  base_args := jsonb_build_object(
    'operationId', gen_random_uuid(), 'kind', 'task', 'title', 'Reminder rehearsal',
    'notes', '', 'dueDate', today + 9, 'assigneeId', assignee, 'state', 'open', 'remind', true,
    'reminderDays', jsonb_build_array(1, 2, 3, 7)
  );

  FOR invalid IN SELECT value FROM jsonb_array_elements(
    '[{"reminderDays":[0]},{"reminderDays":[4]},{"reminderDays":[1,1]},{"reminderDays":[]},{"remind":false}]'
  ) LOOP
    IF business.calendar_access(subject, 'save', base_args || invalid)
      IS DISTINCT FROM '{"error":"CALENDAR_REMINDER_DAYS"}'::jsonb
    THEN RAISE EXCEPTION 'Invalid reminder selection was accepted'; END IF;
  END LOOP;

  IF business.calendar_access(subject, 'save', base_args || jsonb_build_object('assigneeId', gen_random_uuid()))
    IS DISTINCT FROM '{"error":"CALENDAR_ASSIGNEE"}'::jsonb
  THEN RAISE EXCEPTION 'Calendar accepted an unavailable assignee'; END IF;
  IF business.calendar_access(subject, 'save', base_args || jsonb_build_object(
    'kind', 'bill', 'billId', gen_random_uuid()
  )) IS DISTINCT FROM '{"error":"CALENDAR_BILL"}'::jsonb
  THEN RAISE EXCEPTION 'Calendar accepted an unavailable linked bill'; END IF;

  saved := business.calendar_access(subject, 'save', base_args);
  future_id := (saved ->> 'id')::uuid;
  IF future_id IS NULL THEN RAISE EXCEPTION 'Saving all four reminder intervals failed'; END IF;
  IF business.calendar_access(subject, 'save', base_args) IS DISTINCT FROM saved
    THEN RAISE EXCEPTION 'Calendar save did not replay its original result'; END IF;

  entries := business.calendar_access(subject, 'list', range_args);
  IF strpos(entries::text, assigned_email) > 0
    THEN RAISE EXCEPTION 'Calendar list disclosed the recipient address'; END IF;
  SELECT value INTO entry FROM jsonb_array_elements(entries -> 'items')
  WHERE value ->> 'id' = future_id::text;
  IF jsonb_array_length(entry -> 'reminders') IS DISTINCT FROM 4
    THEN RAISE EXCEPTION 'Calendar did not keep all four choices'; END IF;

  FOREACH offset_days IN ARRAY ARRAY[1, 2, 3, 7] LOOP
    SELECT value INTO reminder FROM jsonb_array_elements(entry -> 'reminders')
    WHERE (value ->> 'daysBefore')::integer = offset_days;
    IF (reminder ->> 'scheduledAt')::timestamptz
      IS DISTINCT FROM (((today + 9 - offset_days) + time '01:00') AT TIME ZONE 'UTC')
      OR reminder ->> 'status' IS DISTINCT FROM 'pending'
    THEN RAISE EXCEPTION 'Wrong projected 9 AM Malaysia slot for offset %', offset_days; END IF;
  END LOOP;

  -- Legacy requests used only the remind flag. Their delivery rows default to one day.
  args := (base_args - 'reminderDays') || jsonb_build_object(
    'operationId', gen_random_uuid(), 'kind', 'note', 'title', 'Legacy reminder rehearsal',
    'dueDate', today - 1
  );
  saved := business.calendar_access(subject, 'save', args);
  legacy_id := (saved ->> 'id')::uuid;
  IF legacy_id IS NULL THEN RAISE EXCEPTION 'Legacy reminder save failed'; END IF;

  args := base_args || jsonb_build_object(
    'operationId', gen_random_uuid(), 'dueDate', today + 3, 'reminderDays', jsonb_build_array(3, 7)
  );
  saved := business.calendar_access(subject, 'save', args);
  first_id := (saved ->> 'id')::uuid;
  saved := business.calendar_access(subject, 'save', base_args || jsonb_build_object(
    'operationId', gen_random_uuid(), 'kind', 'note', 'dueDate', today + 2,
    'reminderDays', jsonb_build_array(1, 2, 7)
  ));
  second_id := (saved ->> 'id')::uuid;
  IF first_id IS NULL OR second_id IS NULL
    THEN RAISE EXCEPTION 'Failed to prepare two reminders due to send today'; END IF;

  -- Neither a completed item nor a disabled schedule may be claimed.
  saved := business.calendar_access(subject, 'save', base_args || jsonb_build_object(
    'operationId', gen_random_uuid(), 'dueDate', today + 7, 'state', 'done',
    'reminderDays', jsonb_build_array(7)
  ));
  IF saved ->> 'id' IS NULL THEN RAISE EXCEPTION 'Completed fixture could not be saved'; END IF;
  saved := business.calendar_access(subject, 'save', base_args || jsonb_build_object(
    'operationId', gen_random_uuid(), 'dueDate', today + 7, 'remind', false, 'reminderDays', '[]'::jsonb
  ));
  IF saved ->> 'id' IS NULL THEN RAISE EXCEPTION 'Disabled fixture could not be saved'; END IF;

  RESET ROLE;
  INSERT INTO business.calendar_email_deliveries
    (id, tenant_id, company_id, entry_id, assignee_id, due_date, recipient,
      state, attempts, retry_at, finished_at)
  VALUES
    (legacy_mail_id, t, c, legacy_id, assignee, today - 1, assigned_email,
      'captured', 1, opening - interval '2 days', opening - interval '2 days');
  UPDATE business.calendar_entries
  SET reminder_offsets = jsonb_set(reminder_offsets, '{7}', to_jsonb(opening - interval '8 days'))
  WHERE (tenant_id, company_id, id) = (t, c, first_id)
  RETURNING reminder_offsets -> '3' INTO first_activation;
  IF first_activation IS NULL THEN RAISE EXCEPTION 'Reminder settings were not persisted'; END IF;

  SET LOCAL ROLE erp_app_runtime;
  entries := business.calendar_access(subject, 'list', range_args) -> 'items';
  IF (entries @> jsonb_build_array(
    jsonb_build_object('id', first_id, 'reminders', jsonb_build_array(
      jsonb_build_object('daysBefore', 7, 'status', 'missed')
    )),
    jsonb_build_object('id', legacy_id, 'reminders', jsonb_build_array(
      jsonb_build_object('daysBefore', 1, 'status', 'captured')
    )),
    jsonb_build_object('id', second_id, 'reminders', jsonb_build_array(
      jsonb_build_object('daysBefore', 7, 'status', 'suppressed')
    ))
  )) IS NOT TRUE THEN RAISE EXCEPTION 'Missed, skipped or legacy captured status was incorrect'; END IF;

  edit_args := args || jsonb_build_object(
    'id', first_id, 'version', 1, 'operationId', gen_random_uuid(), 'reminderDays', jsonb_build_array(3)
  );
  IF business.calendar_access(subject, 'save', edit_args) IS DISTINCT FROM jsonb_build_object('id', first_id)
    THEN RAISE EXCEPTION 'Removing an offset failed'; END IF;
  entries := business.calendar_access(subject, 'list', range_args) -> 'items';
  SELECT value INTO entry FROM jsonb_array_elements(entries) WHERE value ->> 'id' = first_id::text;
  IF jsonb_array_length(entry -> 'reminders') IS DISTINCT FROM 1
    OR (entry -> 'reminders' -> 0 ->> 'daysBefore')::integer IS DISTINCT FROM 3
    THEN RAISE EXCEPTION 'Removed reminder was still active'; END IF;

  edit_args := args || jsonb_build_object('id', first_id, 'version', 2, 'operationId', gen_random_uuid());
  IF business.calendar_access(subject, 'save', edit_args) IS DISTINCT FROM jsonb_build_object('id', first_id)
    THEN RAISE EXCEPTION 'Re-enabling an offset failed'; END IF;
  entries := business.calendar_access(subject, 'list', range_args) -> 'items';
  IF (entries @> jsonb_build_array(jsonb_build_object(
    'id', first_id, 'reminders', jsonb_build_array(jsonb_build_object(
      'daysBefore', 7, 'status', 'suppressed'
    ))
  ))) IS NOT TRUE THEN RAISE EXCEPTION 'Re-enabled past reminder was not skipped'; END IF;

  RESET ROLE;
  IF (SELECT reminder_offsets -> '3' FROM business.calendar_entries
    WHERE (tenant_id, company_id, id) = (t, c, first_id)) IS DISTINCT FROM first_activation
  THEN RAISE EXCEPTION 'Keeping offset 3 changed its activation time'; END IF;

  -- Seed an earlier capture for the same item, due date and assignee. The new offset
  -- must get its own delivery and lease rather than overwrite that capture.
  INSERT INTO business.calendar_email_deliveries
    (id, tenant_id, company_id, entry_id, assignee_id, due_date, recipient,
      state, attempts, retry_at, finished_at, days_before)
  VALUES
    (gen_random_uuid(), t, c, first_id, assignee, today + 3, assigned_email,
      'captured', 1, opening - interval '4 days', opening - interval '4 days', 7);

  SET LOCAL ROLE erp_app_runtime;
  PERFORM set_config('app.current_scope_level', 'tenant', true);
  IF business.calendar_access(subject, 'list', range_args) IS DISTINCT FROM '{"error":"CALENDAR_SCOPE"}'::jsonb
    THEN RAISE EXCEPTION 'Tenant-wide scope could read Calendar entries'; END IF;
  PERFORM set_config('app.current_scope_level', 'company', true);

  IF statement_timestamp() < opening THEN
    IF business.calendar_access(subject, 'claim', '{}') IS DISTINCT FROM 'null'::jsonb
      THEN RAISE EXCEPTION 'Reminder was claimed before 9 AM Malaysia time'; END IF;
    RAISE NOTICE 'Scheduling, offset changes, legacy access and cutoff passed. Run after 9 AM MYT for claim and capture checks.';
    RETURN;
  END IF;

  FOR n IN 1..2 LOOP
    claim := business.calendar_access(subject, 'claim', '{}');
    offset_days := (claim ->> 'daysBefore')::integer;
    IF (offset_days IN (2, 3)
      AND NOT (offset_days = ANY(seen))
      AND ((claim ->> 'entryId')::uuid, (claim ->> 'dueDate')::date)
        = (CASE offset_days WHEN 2 THEN second_id ELSE first_id END, today + offset_days)
      AND (claim ->> 'attempt')::integer = 1
      AND (claim ->> 'leaseUntil')::timestamptz > clock_timestamp()
      AND (claim ->> 'leaseUntil')::timestamptz <= cutoff
    ) IS NOT TRUE OR claim ->> 'recipient' IS DISTINCT FROM assigned_email
    THEN RAISE EXCEPTION 'Expected a unique current claim for the assigned staff account'; END IF;

    IF first_slot_claim IS NULL THEN
      first_slot_claim := (claim ->> 'id')::uuid;
    ELSIF first_slot_claim = (claim ->> 'id')::uuid THEN
      RAISE EXCEPTION 'Different offsets shared one delivery identity';
    END IF;
    seen := array_append(seen, offset_days);

    ack := jsonb_build_object('id', claim ->> 'id', 'lease', claim ->> 'lease', 'outcome', 'captured');
    IF business.calendar_access(subject, 'finish', ack || jsonb_build_object('lease', gen_random_uuid()))
      IS DISTINCT FROM '{"updated":false}'::jsonb THEN RAISE EXCEPTION 'Calendar accepted a wrong lease'; END IF;
    IF n = 1 THEN
      retry_lease := claim;
      IF business.calendar_access(subject, 'finish', ack || '{"outcome":"retry"}'::jsonb)
        IS DISTINCT FROM '{"updated":true}'::jsonb
      THEN RAISE EXCEPTION 'Calendar rejected a retry acknowledgement'; END IF;
    ELSE
      IF business.calendar_access(subject, 'finish', ack) IS DISTINCT FROM '{"updated":true}'::jsonb
        THEN RAISE EXCEPTION 'Capture acknowledgement failed'; END IF;
    END IF;
    IF business.calendar_access(subject, 'finish', ack) IS DISTINCT FROM '{"updated":false}'::jsonb
      THEN RAISE EXCEPTION 'Calendar accepted a duplicate acknowledgement'; END IF;
  END LOOP;

  IF business.calendar_access(subject, 'claim', '{}') IS DISTINCT FROM 'null'::jsonb
    THEN RAISE EXCEPTION 'A retry was offered for delivery during backoff'; END IF;

  RESET ROLE;
  UPDATE business.calendar_email_deliveries
  SET retry_at = clock_timestamp() - interval '1 second'
  WHERE (tenant_id, company_id, id, state) = (t, c, first_slot_claim, 'pending');
  IF NOT FOUND THEN RAISE EXCEPTION 'Calendar did not retain the pending retry'; END IF;

  SET LOCAL ROLE erp_app_runtime;
  claim := business.calendar_access(subject, 'claim', '{}');
  IF claim ->> 'id' IS DISTINCT FROM retry_lease ->> 'id'
    OR claim ->> 'entryId' IS DISTINCT FROM retry_lease ->> 'entryId'
    OR claim -> 'daysBefore' IS DISTINCT FROM retry_lease -> 'daysBefore'
    OR claim ->> 'lease' IS NULL OR claim ->> 'lease' = retry_lease ->> 'lease'
    OR (claim ->> 'attempt')::integer IS DISTINCT FROM 2
    OR claim ->> 'recipient' IS DISTINCT FROM assigned_email
  THEN RAISE EXCEPTION 'Retry did not retain its delivery identity with a fresh lease'; END IF;
  IF business.calendar_access(subject, 'finish', jsonb_build_object(
    'id', claim ->> 'id', 'lease', claim ->> 'lease', 'outcome', 'captured'
  )) IS DISTINCT FROM '{"updated":true}'::jsonb
  THEN RAISE EXCEPTION 'Capture acknowledgement after retry failed'; END IF;

  IF business.calendar_access(subject, 'claim', '{}') IS DISTINCT FROM 'null'::jsonb
    THEN RAISE EXCEPTION 'A sent or ineligible schedule was offered for delivery'; END IF;
  entries := business.calendar_access(subject, 'list', range_args) -> 'items';
  IF (entries @> jsonb_build_array(
    jsonb_build_object('id', first_id, 'reminders', jsonb_build_array(
      jsonb_build_object('daysBefore', 3, 'status', 'captured'),
      jsonb_build_object('daysBefore', 7, 'status', 'captured')
    )),
    jsonb_build_object('id', second_id, 'reminders', jsonb_build_array(
      jsonb_build_object('daysBefore', 2, 'status', 'captured'),
      jsonb_build_object('daysBefore', 1, 'status', 'pending')
    ))
  )) IS NOT TRUE THEN RAISE EXCEPTION 'Calendar did not show separate terminal and pending statuses'; END IF;

  RESET ROLE;
  SELECT to_jsonb(m) - 'recipient' INTO selected_delivery
  FROM business.calendar_email_deliveries m WHERE id = legacy_mail_id;
  IF (selected_delivery @> '{"state":"captured","days_before":1,"attempts":1}'::jsonb) IS NOT TRUE
    THEN RAISE EXCEPTION 'A legacy captured reminder was changed'; END IF;

  RAISE NOTICE 'All four Malaysia reminder times, edits, scoped access, claims, assigned email, retries, deduplication and status history passed.';
END
$smoke$;
ROLLBACK;
