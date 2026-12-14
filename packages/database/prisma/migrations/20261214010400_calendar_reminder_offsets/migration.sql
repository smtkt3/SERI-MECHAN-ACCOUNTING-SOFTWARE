BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='120s';

-- NULL keeps the original one-day reminder and its activation time. Explicit
-- schedules store when each offset was enabled without backfilling entries.
ALTER TABLE business.calendar_entries
  ADD COLUMN reminder_offsets jsonb,
  ADD CONSTRAINT calendar_reminder_offsets_valid CHECK (
    reminder_offsets IS NULL OR (
      remind AND jsonb_typeof(reminder_offsets)='object'
      AND reminder_offsets<>'{}'::jsonb
      AND reminder_offsets-ARRAY['1','2','3','7']='{}'::jsonb
      AND NOT jsonb_path_exists(reminder_offsets,'$.* ? (@.type() != "string")')
    )
  );

-- Existing delivery IDs and provider references remain the one-day deliveries.
ALTER TABLE business.calendar_email_deliveries
  ADD COLUMN days_before smallint NOT NULL DEFAULT 1
    CHECK (days_before IN (1,2,3,7)),
  DROP CONSTRAINT calendar_email_schedule_key,
  ADD CONSTRAINT calendar_email_schedule_key
    UNIQUE(tenant_id,company_id,entry_id,due_date,assignee_id,days_before);

CREATE INDEX calendar_email_open_window
  ON business.calendar_email_deliveries(tenant_id,company_id,(due_date-days_before),id)
  WHERE state IN ('pending','sending');

-- Keep the existing company-scoped entry point, grants and delivery lease trigger.
CREATE OR REPLACE FUNCTION business.calendar_access_scoped(subject text, action text, args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  t uuid:=platform.current_tenant_id();
  c uuid:=platform.current_company_id();
  actor uuid:=platform.current_actor_id();
  today date:=(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  can_bill boolean;
  can_account boolean;
  payable_account uuid;
  target uuid;
  bill uuid;
  selected_bill jsonb;
  current_entry business.calendar_entries%ROWTYPE;
  claimed business.calendar_email_deliveries%ROWTYPE;
  operation uuid;
  fingerprint text;
  recipient text;
  selected_days smallint[];
  original_offsets jsonb;
  new_offsets jsonb;
  enabled_at timestamptz;
  target_due date;
  send_until timestamptz;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR
    NOT accounting.workflow_actor_has(t,c,actor,subject,'platform.company.read') THEN
    RETURN jsonb_build_object('error','CALENDAR_SCOPE');
  END IF;
  PERFORM set_config('app.journal_gateway','on',true);
  can_bill := accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.cost');

  can_account := can_bill AND accounting.workflow_actor_has(t,c,actor,subject,'accounting.ledger.read');

  IF action='version' THEN
    RETURN jsonb_build_object('version',CASE WHEN can_bill THEN business.calendar_financial_version(t,c,today) END);
  END IF;

  IF action='accounts' THEN
    IF NOT can_account THEN RETURN jsonb_build_object('error','CALENDAR_SCOPE'); END IF;
    RETURN jsonb_build_object(
      'items',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name) ORDER BY a.code,a.id)
        FROM (
          SELECT a.id,a.code,a.name FROM accounting.accounts a
          WHERE (a.tenant_id,a.company_id)=(t,c) AND a.status='active'
            AND a.classification='liability' AND a.is_posting_account
            AND (a.effective_from IS NULL OR a.effective_from<=today)
            AND (a.effective_to IS NULL OR a.effective_to>=today)
            AND strpos(lower(a.code||' '||a.name),lower(coalesce(args->>'search','')))>0
          ORDER BY a.code,a.id LIMIT 40
        ) a
      ),'[]'::jsonb),
      'selected',business.calendar_payable(t,c,(args->>'selected')::uuid,today),
      'version',business.calendar_financial_version(t,c,today)
    );
  END IF;

  IF action='list' THEN
    RETURN (
      WITH staff AS MATERIALIZED (
        SELECT s.id,s.name,s.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' AS has_email
        FROM business.calendar_staff(t,c,actor) s
      ), entries AS (
        SELECT e.*, coalesce(i.due_date,e.due_date) AS effective_due
        FROM business.calendar_entries e
        LEFT JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.bill_id)
        WHERE (e.tenant_id,e.company_id)=(t,c) AND e.state<>'cancelled'
          AND (e.bill_id IS NULL OR can_bill) AND (e.account_id IS NULL OR can_account)
          AND (coalesce(i.due_date,e.due_date) BETWEEN (args->>'from')::date AND (args->>'to')::date
            OR e.id=(args->>'focus')::uuid)
        ORDER BY (e.id=(args->>'focus')::uuid) DESC NULLS LAST,
          coalesce(i.due_date,e.due_date),e.due_time NULLS FIRST,e.id LIMIT 301
      ), payable_summaries AS MATERIALIZED (
        SELECT ids.account_id,business.calendar_payable(t,c,ids.account_id,today) AS summary
        FROM (SELECT DISTINCT account_id FROM entries WHERE account_id IS NOT NULL) ids
      ), expanded AS (
        SELECT e.*,staff.name AS assignee,coalesce(staff.has_email,false) AS has_email,
          business.calendar_bill(t,c,e.bill_id,today) AS linked_bill,s.summary AS linked_payable
        FROM (SELECT * FROM entries LIMIT 300) e
        LEFT JOIN staff ON staff.id=e.assignee_id
        LEFT JOIN payable_summaries s ON s.account_id=e.account_id
      ), reminder_rows AS (
        SELECT e.id,slot.days_before,slot.scheduled_at,d.attempts,
          CASE
            WHEN d.state IN ('sent','captured','failed','suppressed') THEN d.state
            WHEN d.state='sending' AND d.lease_until>statement_timestamp() THEN 'sending'
            WHEN e.state<>'open' OR NOT e.has_email OR
              (e.bill_id IS NOT NULL AND coalesce((e.linked_bill->>'settled')::boolean,true))
              THEN 'suppressed'
            WHEN d.state IS NOT NULL THEN
              CASE WHEN slot.scheduled_on<today OR d.attempts>=5 THEN 'failed' ELSE 'pending' END
            WHEN slot.scheduled_on<today THEN
              CASE WHEN (slot.enabled_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date<=slot.scheduled_on
                THEN 'missed' ELSE 'suppressed' END
            ELSE 'pending'
          END AS status
        FROM expanded e
        CROSS JOIN LATERAL (
          SELECT r.key::smallint AS days_before,(r.value)::timestamptz AS enabled_at,
            e.effective_due-r.key::integer AS scheduled_on,
            ((e.effective_due-r.key::integer)+time '09:00') AT TIME ZONE 'Asia/Kuala_Lumpur' AS scheduled_at
          FROM jsonb_each_text(CASE WHEN e.remind THEN coalesce(
            e.reminder_offsets,jsonb_build_object('1',coalesce(e.reminder_enabled_at,e.updated_at))
          ) ELSE '{}'::jsonb END) r
        ) slot
        LEFT JOIN business.calendar_email_deliveries d
          ON (d.tenant_id,d.company_id,d.entry_id,d.due_date,d.assignee_id,d.days_before)
            =(t,c,e.id,e.effective_due,e.assignee_id,slot.days_before)
      ), schedules AS (
        SELECT id,jsonb_agg(jsonb_build_object('daysBefore',days_before,'scheduledAt',scheduled_at,'status',status)
          ORDER BY days_before DESC) AS reminders,
          (array_agg(CASE WHEN status='pending' AND attempts IS NULL THEN NULL ELSE status END
            ORDER BY priority,CASE WHEN priority=0 THEN scheduled_at END,scheduled_at DESC))[1] AS delivery,
          (array_agg(scheduled_at ORDER BY priority,CASE WHEN priority=0 THEN scheduled_at END,scheduled_at DESC))[1] AS reminder_at
        FROM (
          SELECT r.*,CASE WHEN status IN ('pending','sending') THEN 0 ELSE 1 END AS priority
          FROM reminder_rows r
        ) sorted
        GROUP BY id
      )
      SELECT jsonb_build_object(
        'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',e.id,'version',e.version,'kind',e.kind,'title',e.title,'notes',e.notes,
          'dueDate',to_char(e.effective_due,'YYYY-MM-DD'),'dueTime',left(e.due_time::text,5),
          'assigneeId',e.assignee_id,
          'assignee',coalesce(e.assignee,'Former staff member'),'state',e.state,'remind',e.remind,
          'bill',e.linked_bill,'payable',e.linked_payable,
          'delivery',s.delivery,'reminderAt',s.reminder_at,'reminders',coalesce(s.reminders,'[]'::jsonb)
        ) ORDER BY e.effective_due,e.due_time NULLS FIRST,e.id) FROM expanded e
          LEFT JOIN schedules s ON s.id=e.id),'[]'::jsonb),
        'assignees',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',s.id,'name',s.name,'hasEmail',coalesce(s.has_email,false)
        ) ORDER BY lower(s.name),s.id) FROM staff s),'[]'::jsonb),
        'bills',CASE WHEN can_bill THEN coalesce((SELECT jsonb_agg(b.item ORDER BY b.day,b.id) FROM (
           SELECT i.id,i.due_date AS day,business.calendar_bill(t,c,i.id,today) AS item
           FROM finance.ticket_open_items i
           JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.document_id)
           JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(i.tenant_id,i.company_id,i.party_id)
           WHERE (i.tenant_id,i.company_id,i.kind)=(t,c,'payable') AND d.status='posted'
             AND strpos(lower(concat_ws(' ',d.document_number,p.name,p.code)),lower(coalesce(args->>'billSearch','')))>0
             AND d.document_number IS NOT NULL AND travel.ticket_remaining(t,c,i.id,i.amount,today)>0
           ORDER BY i.due_date,i.id LIMIT 150
        ) b),'[]'::jsonb) ELSE '[]'::jsonb END,
        'selectedBill',CASE WHEN can_bill THEN business.calendar_bill(t,c,(args->>'billFocus')::uuid,today) END,
        'canLinkBill',can_bill,'canLinkAccount',can_account,
        'financialVersion',CASE WHEN can_bill THEN business.calendar_financial_version(t,c,today) END,
        'hasMore',(SELECT count(*)>300 FROM entries)
      )
    );
  END IF;

  IF action='save' THEN
    target := (args->>'id')::uuid;
    operation := (args->>'operationId')::uuid;
    fingerprint := encode(sha256(convert_to(args::text,'UTF8')),'hex');
    payable_account := (args->>'accountId')::uuid;
    IF payable_account IS NOT NULL THEN
      IF NOT can_account THEN RETURN jsonb_build_object('error','CALENDAR_ACCOUNT'); END IF;
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('accounting_coa:'||t||':'||c,0));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('calendar/'||t||'/'||c||'/'||operation,0));
    SELECT * INTO current_entry FROM business.calendar_entries
      WHERE (tenant_id,company_id,last_operation_id)=(t,c,operation);
    IF FOUND THEN
      IF current_entry.last_fingerprint<>fingerprint THEN RETURN jsonb_build_object('error','CALENDAR_CHANGED'); END IF;
      RETURN jsonb_build_object('id',current_entry.id);
    END IF;
    IF target IS NOT NULL THEN
      SELECT * INTO current_entry FROM business.calendar_entries
        WHERE (tenant_id,company_id,id)=(t,c,target) FOR UPDATE;
      IF NOT FOUND OR current_entry.version IS DISTINCT FROM (args->>'version')::integer
        OR (current_entry.bill_id IS NOT NULL AND NOT can_bill)
        OR (current_entry.account_id IS NOT NULL AND NOT can_account)
        OR EXISTS (SELECT 1 FROM business.calendar_email_deliveries e
          WHERE (e.tenant_id,e.company_id,e.entry_id,e.state)=(t,c,target,'sending') AND e.lease_until>clock_timestamp())
      THEN RETURN jsonb_build_object('error','CALENDAR_CHANGED'); END IF;
    END IF;
    IF args ? 'reminderDays' THEN
      IF jsonb_typeof(args->'reminderDays') IS DISTINCT FROM 'array' THEN
        RETURN jsonb_build_object('error','CALENDAR_REMINDER_DAYS');
      END IF;
      IF jsonb_array_length(args->'reminderDays')>4 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(args->'reminderDays') d(value)
        WHERE d.value NOT IN ('1'::jsonb,'2'::jsonb,'3'::jsonb,'7'::jsonb)
      ) THEN RETURN jsonb_build_object('error','CALENDAR_REMINDER_DAYS'); END IF;
      SELECT coalesce(array_agg((d.value#>>'{}')::numeric::smallint),ARRAY[]::smallint[])
      INTO selected_days FROM jsonb_array_elements(args->'reminderDays') d(value);
      IF ((args->>'remind')::boolean IS DISTINCT FROM (cardinality(selected_days)>0))
        OR cardinality(selected_days)<>(SELECT count(DISTINCT day) FROM unnest(selected_days) day)
      THEN RETURN jsonb_build_object('error','CALENDAR_REMINDER_DAYS'); END IF;
    ELSIF (args->>'remind')::boolean AND current_entry.reminder_offsets IS NOT NULL THEN
      SELECT array_agg(k::smallint) INTO selected_days FROM jsonb_object_keys(current_entry.reminder_offsets) k;
    END IF;
    SELECT s.email INTO recipient FROM business.calendar_staff(t,c,actor) s WHERE s.id=(args->>'assigneeId')::uuid;
    IF NOT FOUND OR ((args->>'remind')::boolean AND (recipient IS NULL OR recipient !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')) THEN
      RETURN jsonb_build_object('error','CALENDAR_ASSIGNEE');
    END IF;
    IF payable_account IS NOT NULL AND current_entry.account_id IS DISTINCT FROM payable_account
      AND NOT EXISTS (
        SELECT 1 FROM accounting.accounts a
        WHERE (a.tenant_id,a.company_id,a.id)=(t,c,payable_account)
          AND a.classification='liability' AND a.is_posting_account AND a.status='active'
          AND (a.effective_from IS NULL OR a.effective_from<=today)
          AND (a.effective_to IS NULL OR a.effective_to>=today)
      ) THEN RETURN jsonb_build_object('error','CALENDAR_ACCOUNT'); END IF;
    bill := (args->>'billId')::uuid;
    IF bill IS NOT NULL THEN
      IF NOT can_bill THEN RETURN jsonb_build_object('error','CALENDAR_BILL'); END IF;
      selected_bill := business.calendar_bill(t,c,bill,today);
      IF selected_bill IS NULL OR (selected_bill->>'settled')::boolean AND current_entry.bill_id IS DISTINCT FROM bill THEN
        RETURN jsonb_build_object('error','CALENDAR_BILL');
      END IF;
    END IF;
    target_due := coalesce((selected_bill->>'dueDate')::date,(args->>'dueDate')::date);
    enabled_at := clock_timestamp();
    IF cardinality(selected_days)>0 THEN
      -- A date, recipient or bill change starts a different schedule. Editing
      -- the title or selecting another offset keeps unrelated activation times.
      IF current_entry.remind AND current_entry.state='open' AND args->>'state'='open'
        AND current_entry.assignee_id=(args->>'assigneeId')::uuid
        AND current_entry.bill_id IS NOT DISTINCT FROM bill AND current_entry.due_date=target_due
      THEN
        original_offsets := coalesce(current_entry.reminder_offsets,jsonb_build_object(
          '1',coalesce(current_entry.reminder_enabled_at,current_entry.updated_at)
        ));
      END IF;
      SELECT jsonb_object_agg(day::text,coalesce(original_offsets->(day::text),to_jsonb(enabled_at)))
      INTO new_offsets FROM unnest(selected_days) day;
    END IF;
    IF target IS NULL THEN
      target := accounting.journal_uuid_v7();
      INSERT INTO business.calendar_entries(id,tenant_id,company_id,kind,title,notes,due_date,due_time,assignee_id,
        creator_id,bill_id,account_id,state,remind,last_operation_id,last_fingerprint,reminder_enabled_at,reminder_offsets)
      VALUES(target,t,c,args->>'kind',args->>'title',args->>'notes',
        target_due,
        (args->>'dueTime')::time,(args->>'assigneeId')::uuid,actor,bill,payable_account,args->>'state',(args->>'remind')::boolean,operation,fingerprint,
        CASE WHEN (args->>'remind')::boolean AND args->>'state'='open' THEN enabled_at END,new_offsets);
    ELSE
      UPDATE business.calendar_entries e SET kind=args->>'kind',title=args->>'title',notes=args->>'notes',
        due_date=target_due,
        due_time=CASE WHEN args ? 'dueTime' THEN (args->>'dueTime')::time ELSE e.due_time END,
        assignee_id=(args->>'assigneeId')::uuid,bill_id=bill,account_id=payable_account,state=args->>'state',remind=(args->>'remind')::boolean,
        reminder_enabled_at=CASE
          WHEN NOT (args->>'remind')::boolean OR args->>'state'<>'open' THEN NULL
          WHEN NOT e.remind OR e.state<>'open' OR e.assignee_id<>(args->>'assigneeId')::uuid
            OR e.bill_id IS DISTINCT FROM bill
            OR e.due_date<>target_due
            THEN enabled_at
          ELSE coalesce(e.reminder_enabled_at,e.updated_at) END,
        reminder_offsets=new_offsets,
        version=version+1,last_operation_id=operation,last_fingerprint=fingerprint,updated_at=clock_timestamp()
      WHERE (e.tenant_id,e.company_id,e.id)=(t,c,target);
    END IF;
    RETURN jsonb_build_object('id',target);
  END IF;

  -- Only the authenticated scheduler endpoint can invoke these branches.
  IF NOT accounting.workflow_actor_has(t,c,actor,subject,'travel.ticketing.draft') THEN
    RETURN jsonb_build_object('error','CALENDAR_SCOPE');
  END IF;
  IF action='claim' THEN
    -- Keep outage cleanup bounded and avoid competing with a live finish.
    WITH expired AS (
      SELECT m.id FROM business.calendar_email_deliveries m
      WHERE (m.tenant_id,m.company_id)=(t,c) AND m.state IN ('pending','sending')
        AND (m.lease_until IS NULL OR m.lease_until<=statement_timestamp())
        AND (m.attempts>=5 OR m.due_date-m.days_before<today)
      ORDER BY m.due_date-m.days_before,m.id LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE business.calendar_email_deliveries e
    SET state='failed',finished_at=clock_timestamp(),lease_id=NULL,lease_until=NULL
    FROM expired WHERE (e.tenant_id,e.company_id,e.id)=(t,c,expired.id);

    -- One scheduled Malaysia day per offset. Catch up that day until midnight.
    IF statement_timestamp()<business.calendar_reminder_time(today+1) THEN RETURN 'null'::jsonb; END IF;
    send_until := ((today+1)+time '00:00') AT TIME ZONE 'Asia/Kuala_Lumpur';
    WITH offsets(days_before) AS (VALUES (1::smallint),(2::smallint),(3::smallint),(7::smallint)),
    due AS (
      SELECT e.id,s.email,e.assignee_id,coalesce(i.due_date,e.due_date) AS day,o.days_before
      FROM offsets o
      JOIN business.calendar_entries e ON (e.tenant_id,e.company_id,e.state)=(t,c,'open')
        AND e.remind AND (e.bill_id IS NOT NULL OR e.due_date=today+o.days_before)
        AND (CASE WHEN e.reminder_offsets IS NULL THEN o.days_before=1
            ELSE e.reminder_offsets ? o.days_before::text END)
      JOIN business.calendar_staff(t,c,actor) s ON s.id=e.assignee_id
      LEFT JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.bill_id)
      LEFT JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,i.document_id)
      LEFT JOIN business.calendar_email_deliveries prev
        ON (prev.tenant_id,prev.company_id,prev.entry_id,prev.due_date,prev.assignee_id,prev.days_before)
          =(t,c,e.id,coalesce(i.due_date,e.due_date),e.assignee_id,o.days_before)
      WHERE s.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        AND coalesce(i.due_date,e.due_date)=today+o.days_before
        AND (e.bill_id IS NULL OR (d.status='posted' AND travel.ticket_remaining(t,c,i.id,i.amount,today)>0))
        AND (prev.id IS NULL OR (prev.attempts<5 AND prev.recipient=s.email
          AND (prev.state='pending' AND prev.retry_at<=clock_timestamp()
            OR prev.state='sending' AND prev.lease_until<=clock_timestamp())))
      ORDER BY coalesce(i.due_date,e.due_date),e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
    )
    INSERT INTO business.calendar_email_deliveries AS mail
      (id,tenant_id,company_id,entry_id,assignee_id,due_date,days_before,recipient,state,attempts,retry_at,lease_id,lease_until)
    SELECT accounting.journal_uuid_v7(),t,c,due.id,due.assignee_id,due.day,due.days_before,due.email,
      'sending',1,clock_timestamp(),accounting.journal_uuid_v7(),
      least(clock_timestamp()+interval '1 minute',send_until) FROM due
    WHERE clock_timestamp()<send_until
    ON CONFLICT (tenant_id,company_id,entry_id,due_date,assignee_id,days_before)
    DO UPDATE SET state='sending',attempts=mail.attempts+1,lease_id=EXCLUDED.lease_id,lease_until=EXCLUDED.lease_until
    WHERE mail.recipient=EXCLUDED.recipient AND mail.attempts<5
      AND ((mail.state='pending' AND mail.retry_at<=clock_timestamp())
        OR (mail.state='sending' AND mail.lease_until<=clock_timestamp()))
    RETURNING * INTO claimed;
    IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
    RETURN jsonb_build_object('id',claimed.id,'lease',claimed.lease_id,
      'leaseUntil',claimed.lease_until,'attempt',claimed.attempts,
      'entryId',claimed.entry_id,'recipient',claimed.recipient,
      'dueDate',to_char(claimed.due_date,'YYYY-MM-DD'),'daysBefore',claimed.days_before);
  END IF;
  IF action='finish' THEN
    UPDATE business.calendar_email_deliveries e SET
      state=CASE WHEN args->>'outcome'='retry'
        THEN CASE WHEN e.attempts>=5 OR e.due_date-e.days_before<today THEN 'failed' ELSE 'pending' END
        ELSE args->>'outcome' END,
      retry_at=clock_timestamp()+interval '1 minute'*e.attempts,
      provider_id=args->>'providerId',lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp()
    WHERE (e.tenant_id,e.company_id,e.id,e.lease_id,e.state)=(t,c,(args->>'id')::uuid,(args->>'lease')::uuid,'sending');
    RETURN jsonb_build_object('updated',FOUND);
  END IF;
  RETURN jsonb_build_object('error','CALENDAR_SCOPE');
END $$;
COMMIT;
