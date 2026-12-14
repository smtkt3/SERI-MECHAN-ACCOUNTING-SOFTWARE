BEGIN;
ALTER TABLE business.calendar_entries
  ADD COLUMN account_id uuid,
  DROP CONSTRAINT calendar_entries_kind_check,
  ADD CONSTRAINT calendar_entries_kind_check CHECK (kind IN ('note','task','bill','payable')),
  ADD CONSTRAINT calendar_entries_account_kind CHECK ((kind='payable')=(account_id IS NOT NULL)),
  ADD CONSTRAINT calendar_entries_payable_account_fk FOREIGN KEY (tenant_id,company_id,account_id)
    REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE OR REPLACE FUNCTION business.calendar_bill(t uuid,c uuid,key uuid,as_of date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',i.id,'documentId',d.id,'number',d.document_number,'supplier',p.name,
    'dueDate',to_char(i.due_date,'YYYY-MM-DD'),'currency',co.base_currency,'originalAmount',i.amount::text,
    'outstanding',due.amount::text,'settled',due.amount<=0)
  FROM finance.ticket_open_items i
  JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.document_id)
  JOIN travel.ticket_parties p ON (p.tenant_id,p.company_id,p.id)=(i.tenant_id,i.company_id,i.party_id)
  JOIN platform.companies co ON (co.tenant_id,co.id)=(i.tenant_id,i.company_id)
  CROSS JOIN LATERAL (
    SELECT CASE WHEN d.status='posted' THEN greatest(0.0000,travel.ticket_remaining(t,c,i.id,i.amount,as_of))
                ELSE 0.0000 END AS amount
  ) due
  WHERE (i.tenant_id,i.company_id,i.id,i.kind)=(t,c,key,'payable') AND d.document_number IS NOT NULL
$$;

CREATE FUNCTION business.calendar_payable(t uuid,c uuid,key uuid,as_of date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'currency',co.base_currency,
    'balance',coalesce(ledger.amount,0.0000)::text,'outstanding',items.amount::text)
  FROM accounting.accounts a
  JOIN platform.companies co ON (co.tenant_id,co.id)=(a.tenant_id,a.company_id)
  CROSS JOIN LATERAL (
    SELECT sum(l.base_credit-l.base_debit) AS amount
    FROM accounting.journal_lines l
    JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
    WHERE (l.tenant_id,l.company_id,l.account_id)=(t,c,a.id) AND j.accounting_date<=as_of
  ) ledger
  CROSS JOIN LATERAL (
    SELECT sum(greatest(0.0000,travel.ticket_remaining(t,c,i.id,i.amount,as_of))) AS amount
    FROM finance.ticket_open_items i
    JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(i.tenant_id,i.company_id,i.document_id)
    WHERE (i.tenant_id,i.company_id,i.control_account_id,i.kind)=(t,c,a.id,'payable')
      AND d.status='posted' AND i.accounting_date<=as_of
  ) items
  WHERE (a.tenant_id,a.company_id,a.id)=(t,c,key)
$$;

CREATE FUNCTION business.calendar_financial_version(t uuid,c uuid,as_of date)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT concat_ws('/',to_char(as_of,'YYYY-MM-DD'),
    coalesce((SELECT version FROM accounting.company_ledger_versions WHERE (tenant_id,company_id)=(t,c)),0),
    coalesce((SELECT version FROM finance.ticketing_report_versions WHERE (tenant_id,company_id)=(t,c)),0))
$$;
REVOKE ALL ON FUNCTION business.calendar_payable(uuid,uuid,uuid,date),business.calendar_financial_version(uuid,uuid,date)
  FROM PUBLIC,erp_app_runtime;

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
      WITH entries AS (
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
        SELECT e.*, (SELECT s.name FROM business.calendar_staff(t,c,actor) s WHERE s.id=e.assignee_id) AS assignee,
          business.calendar_bill(t,c,e.bill_id,today) AS linked_bill,s.summary AS linked_payable,d.state AS delivery
        FROM (SELECT * FROM entries LIMIT 300) e
        LEFT JOIN payable_summaries s ON s.account_id=e.account_id
        LEFT JOIN business.calendar_email_deliveries d
          ON (d.tenant_id,d.company_id,d.entry_id,d.due_date,d.assignee_id)=(t,c,e.id,e.effective_due,e.assignee_id)
      )
      SELECT jsonb_build_object(
        'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',e.id,'version',e.version,'kind',e.kind,'title',e.title,'notes',e.notes,
          'dueDate',to_char(e.effective_due,'YYYY-MM-DD'),'dueTime',left(e.due_time::text,5),
          'assigneeId',e.assignee_id,
          'assignee',coalesce(e.assignee,'Former staff member'),'state',e.state,'remind',e.remind,
          'bill',e.linked_bill,'payable',e.linked_payable,'delivery',e.delivery,'reminderAt',
          CASE WHEN e.remind THEN business.calendar_reminder_time(e.effective_due) END
        ) ORDER BY e.effective_due,e.due_time NULLS FIRST,e.id) FROM expanded e),'[]'::jsonb),
        'assignees',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) ORDER BY lower(s.name),s.id)
          FROM business.calendar_staff(t,c,actor) s),'[]'::jsonb),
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
    IF target IS NULL THEN
      target := accounting.journal_uuid_v7();
      INSERT INTO business.calendar_entries(id,tenant_id,company_id,kind,title,notes,due_date,due_time,assignee_id,
        creator_id,bill_id,account_id,state,remind,last_operation_id,last_fingerprint)
      VALUES(target,t,c,args->>'kind',args->>'title',args->>'notes',
        coalesce((selected_bill->>'dueDate')::date,(args->>'dueDate')::date),
        (args->>'dueTime')::time,(args->>'assigneeId')::uuid,actor,bill,payable_account,args->>'state',(args->>'remind')::boolean,operation,fingerprint);
    ELSE
      UPDATE business.calendar_entries e SET kind=args->>'kind',title=args->>'title',notes=args->>'notes',
        due_date=coalesce((selected_bill->>'dueDate')::date,(args->>'dueDate')::date),
        due_time=CASE WHEN args ? 'dueTime' THEN (args->>'dueTime')::time ELSE e.due_time END,
        assignee_id=(args->>'assigneeId')::uuid,bill_id=bill,account_id=payable_account,state=args->>'state',remind=(args->>'remind')::boolean,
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
    UPDATE business.calendar_email_deliveries e
    SET state='failed',finished_at=clock_timestamp(),lease_id=NULL,lease_until=NULL
    WHERE (e.tenant_id,e.company_id)=(t,c) AND e.state IN ('pending','sending')
      AND (e.lease_until IS NULL OR e.lease_until<=clock_timestamp())
      AND (e.attempts>=5 OR e.due_date<=today);
    WITH due AS (
      SELECT e.id,s.email,e.assignee_id,coalesce(i.due_date,e.due_date) AS day
      FROM business.calendar_entries e
      JOIN business.calendar_staff(t,c,actor) s ON s.id=e.assignee_id
      LEFT JOIN finance.ticket_open_items i ON (i.tenant_id,i.company_id,i.id)=(t,c,e.bill_id)
      LEFT JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id)=(t,c,i.document_id)
      LEFT JOIN business.calendar_email_deliveries prev ON (prev.tenant_id,prev.company_id,prev.entry_id,prev.due_date,prev.assignee_id)
        =(t,c,e.id,coalesce(i.due_date,e.due_date),e.assignee_id)
      WHERE (e.tenant_id,e.company_id,e.state)=(t,c,'open') AND e.remind
        AND s.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        AND coalesce(i.due_date,e.due_date)>today
        AND business.calendar_reminder_time(coalesce(i.due_date,e.due_date))<=clock_timestamp()
        AND (e.bill_id IS NULL OR (d.status='posted' AND travel.ticket_remaining(t,c,i.id,i.amount,today)>0))
        AND (prev.id IS NULL OR (prev.attempts<5 AND prev.recipient=s.email
          AND (prev.state='pending' AND prev.retry_at<=clock_timestamp()
            OR prev.state='sending' AND prev.lease_until<=clock_timestamp())))
      ORDER BY coalesce(i.due_date,e.due_date),e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED
    )
    INSERT INTO business.calendar_email_deliveries AS mail
      (id,tenant_id,company_id,entry_id,assignee_id,due_date,recipient,state,attempts,retry_at,lease_id,lease_until)
    SELECT accounting.journal_uuid_v7(),t,c,due.id,due.assignee_id,due.day,due.email,
      'sending',1,clock_timestamp(),accounting.journal_uuid_v7(),clock_timestamp()+interval '1 minute' FROM due
    ON CONFLICT (tenant_id,company_id,entry_id,due_date,assignee_id)
    DO UPDATE SET state='sending',attempts=mail.attempts+1,lease_id=EXCLUDED.lease_id,lease_until=EXCLUDED.lease_until
    RETURNING * INTO claimed;
    IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
    RETURN jsonb_build_object('id',claimed.id,'lease',claimed.lease_id,
      'entryId',claimed.entry_id,'recipient',claimed.recipient,'dueDate',to_char(claimed.due_date,'YYYY-MM-DD'));
  END IF;
  IF action='finish' THEN
    UPDATE business.calendar_email_deliveries e SET
      state=CASE WHEN args->>'outcome'='retry' THEN CASE WHEN e.attempts>=5 THEN 'failed' ELSE 'pending' END
        ELSE args->>'outcome' END,
      retry_at=clock_timestamp()+interval '1 minute'*e.attempts,
      provider_id=args->>'providerId',lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp()
    WHERE (e.tenant_id,e.company_id,e.id,e.lease_id,e.state)=(t,c,(args->>'id')::uuid,(args->>'lease')::uuid,'sending');
    RETURN jsonb_build_object('updated',FOUND);
  END IF;
  RETURN jsonb_build_object('error','CALENDAR_SCOPE');
END $$;
COMMIT;
