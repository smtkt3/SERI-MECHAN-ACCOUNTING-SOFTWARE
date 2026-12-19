BEGIN;
SET LOCAL lock_timeout='6s';
SET LOCAL statement_timeout='90s';

-- A claim is internal to the posting gateway. It prevents overlapping employee
-- coverage between a branch run and an all-branches run, including concurrent submissions.
CREATE TABLE business.payroll_claims(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,employee_id uuid NOT NULL,period_start date NOT NULL,
 run_id uuid NOT NULL,state text NOT NULL CHECK(state IN ('pending','posted','rejected')),
 PRIMARY KEY(tenant_id,company_id,run_id,employee_id),
 FOREIGN KEY(tenant_id,company_id,employee_id) REFERENCES business.payroll_employees(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,run_id) REFERENCES business.payroll_runs(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX payroll_employee_month ON business.payroll_claims(tenant_id,company_id,employee_id,period_start) WHERE state<>'rejected';
ALTER TABLE business.payroll_runs ADD COLUMN operating_branch_id uuid;
ALTER TABLE business.payroll_runs ADD CONSTRAINT payroll_run_branch FOREIGN KEY(tenant_id,company_id,operating_branch_id)
 REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT;
-- Read old run snapshots without updating them. This policy exists for the migration only.
CREATE POLICY payroll_claim_backfill ON business.payroll_runs FOR SELECT TO erp_migrator USING(true);

INSERT INTO business.payroll_claims SELECT tenant_id,company_id,(slip->>'id')::uuid,period_start,id,state
 FROM business.payroll_runs CROSS JOIN LATERAL jsonb_array_elements(snapshot->'slips') slip;

DROP POLICY payroll_claim_backfill ON business.payroll_runs;
DROP INDEX business.payroll_month_live;
CREATE UNIQUE INDEX payroll_scope_month ON business.payroll_runs(tenant_id,company_id,period_start,operating_branch_id)
 NULLS NOT DISTINCT WHERE state IN ('pending','posted');

CREATE TABLE business.payroll_attendance(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,employee_id uuid NOT NULL,period_start date NOT NULL,
 version int NOT NULL CHECK(version>0),unpaid_days int NOT NULL CHECK(unpaid_days BETWEEN 0 AND 31),
 paid_leave int NOT NULL CHECK(paid_leave BETWEEN 0 AND 31),overtime numeric(20,4) NOT NULL CHECK(overtime>=0),
 reference varchar(240) NOT NULL,actor_id uuid NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,employee_id,period_start,version),
 FOREIGN KEY(tenant_id,company_id,employee_id) REFERENCES business.payroll_employees(tenant_id,company_id,id) ON DELETE RESTRICT
);

CREATE TABLE business.payroll_advances(
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, employee_id uuid NOT NULL,
 branch_id uuid,advance_id uuid,kind text NOT NULL CHECK(kind IN ('issue','repay','reschedule')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','posted','rejected')),
 amount numeric(20,4) NOT NULL CHECK(amount>0 AND amount=round(amount,2)),movement_date date NOT NULL,
 first_month date,instalments int CHECK(instalments BETWEEN 1 AND 120),account_id uuid,asset_id uuid NOT NULL,
 reference varchar(150) NOT NULL, note varchar(300),digest varchar(64) NOT NULL,
 prepared_by uuid NOT NULL,approved_by uuid,released_by uuid,journal_id uuid,
 prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),posted_at timestamptz,decision_reason varchar(500),
 UNIQUE(tenant_id,company_id,id),
 FOREIGN KEY(tenant_id,company_id,employee_id) REFERENCES business.payroll_employees(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,advance_id) REFERENCES business.payroll_advances(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,account_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,asset_id) REFERENCES accounting.accounts(tenant_id,company_id,id) ON DELETE RESTRICT,
 CHECK((kind='issue')=(advance_id IS NULL) AND (kind='reschedule')=(account_id IS NULL)),
 CHECK((kind='repay')=(first_month IS NULL) AND (kind='repay')=(instalments IS NULL)),
 CHECK(approved_by<>prepared_by AND released_by<>approved_by AND released_by<>prepared_by),
 CHECK(state<>'posted' OR (posted_at IS NOT NULL AND approved_by IS NOT NULL AND (kind='reschedule' OR (journal_id IS NOT NULL AND released_by IS NOT NULL))))
);
CREATE UNIQUE INDEX payroll_movement_reference ON business.payroll_advances(tenant_id,company_id,reference) WHERE state<>'rejected';
CREATE INDEX payroll_advance_employee ON business.payroll_advances(tenant_id,company_id,employee_id,advance_id,state);
CREATE TABLE business.payroll_recoveries(
 tenant_id uuid NOT NULL,company_id uuid NOT NULL,employee_id uuid NOT NULL,advance_id uuid NOT NULL,
 run_id uuid NOT NULL,period_start date NOT NULL,amount numeric(20,4) NOT NULL CHECK(amount>0),
 PRIMARY KEY(tenant_id,company_id,advance_id,period_start),
 FOREIGN KEY(tenant_id,company_id,advance_id) REFERENCES business.payroll_advances(tenant_id,company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,company_id,run_id,employee_id) REFERENCES business.payroll_claims(tenant_id,company_id,run_id,employee_id) ON DELETE RESTRICT
);
DO $scope$
DECLARE rel regclass;
BEGIN
 FOREACH rel IN ARRAY ARRAY['business.payroll_claims'::regclass,'business.payroll_attendance'::regclass,
 'business.payroll_advances'::regclass,'business.payroll_recoveries'::regclass] LOOP
 EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
 EXECUTE format('CREATE POLICY payroll_company ON %s TO erp_migrator USING (
 accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id() IS NOT NULL
 AND EXISTS (SELECT FROM business.payroll_employees emp WHERE emp.id=employee_id))',rel);
 END LOOP;
END $scope$;

-- Compute the next instalment from actual posted recoveries, never from elapsed
-- months. Missed months do not double the next deduction. Settle cents on the last one.
CREATE FUNCTION business.payroll_plan(a business.payroll_advances)
RETURNS TABLE(balance numeric,next_amount numeric,next_month date) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH plan AS (
 SELECT x.first_month,x.instalments,x.posted_at FROM business.payroll_advances x
 WHERE (x.tenant_id,x.company_id)=(a.tenant_id,a.company_id) AND x.state='posted'
 AND (x.id=a.id OR (x.advance_id=a.id AND x.kind='reschedule'))
 ORDER BY x.posted_at DESC,x.id DESC LIMIT 1
 ), remaining AS (
 SELECT a.amount - coalesce((SELECT sum(x.amount) FROM business.payroll_advances x
 WHERE (x.tenant_id,x.company_id,x.advance_id)=(a.tenant_id,a.company_id,a.id) AND x.kind='repay' AND x.state='posted'),0)
 - coalesce(sum(r.amount),0) AS due,
 greatest(1,p.instalments-count(r.run_id) FILTER (WHERE r.period_start>=p.first_month)) AS n,
 greatest(p.first_month,(max(r.period_start)+interval '1 month')::date) AS prospective
 FROM plan p LEFT JOIN business.payroll_recoveries r ON (r.tenant_id,r.company_id,r.advance_id)=(a.tenant_id,a.company_id,a.id)
 GROUP BY p.first_month,p.instalments
 )
 SELECT due,least(due,greatest(0.01,round(due/n,2))),CASE WHEN due>0 THEN prospective END FROM remaining
$$;

CREATE FUNCTION business.payroll_schedule(t uuid,c uuid,employee uuid,period date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'amount',p.next_amount::numeric(20,4)::text,
 'asset',a.asset_id,'reference',a.reference,'remaining',(p.balance-p.next_amount)::numeric(20,4)::text)
 ORDER BY a.movement_date,a.id),'[]')
 FROM business.payroll_advances a CROSS JOIN LATERAL business.payroll_plan(a) p
 WHERE (a.tenant_id,a.company_id,a.employee_id)=(t,c,employee) AND a.kind='issue' AND a.state='posted'
 AND p.next_month<=period AND p.next_amount>0
$$;

CREATE FUNCTION business.payroll_attendance_row(t uuid,c uuid,employee uuid,period date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('version',version,'unpaidDays',unpaid_days,'paidLeave',paid_leave,'overtime',overtime::text,'reference',reference)
 FROM business.payroll_attendance WHERE (tenant_id,company_id,employee_id,period_start)=(t,c,employee,period)
 ORDER BY version DESC LIMIT 1
$$;

CREATE FUNCTION business.payroll_record_run() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO business.payroll_claims SELECT NEW.tenant_id,NEW.company_id,(s->>'id')::uuid,NEW.period_start,NEW.id,NEW.state
   FROM jsonb_array_elements(NEW.snapshot->'slips') s;
 ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
   UPDATE business.payroll_claims SET state=NEW.state WHERE (tenant_id,company_id,run_id)=(NEW.tenant_id,NEW.company_id,NEW.id);
   IF NEW.state='posted' THEN
     INSERT INTO business.payroll_recoveries
      SELECT NEW.tenant_id,NEW.company_id,(s->>'id')::uuid,(item->>'id')::uuid,NEW.id,NEW.period_start,(item->>'amount')::numeric
      FROM jsonb_array_elements(NEW.snapshot->'slips') s CROSS JOIN LATERAL jsonb_array_elements(s->'recoveries') item;
   END IF;
 END IF;
 RETURN NEW;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PAYROLL_MONTH_TAKEN' USING ERRCODE='23505';
END $$;
CREATE TRIGGER payroll_record_run AFTER INSERT OR UPDATE OF state ON business.payroll_runs FOR EACH ROW EXECUTE FUNCTION business.payroll_record_run();

-- The same snapshot powers preview, submission and the independent review.
DO $patch$
DECLARE d text;old_sql text;new_sql text;
BEGIN
 SELECT pg_get_functiondef('business.payroll_snapshot(uuid,uuid,date,int,jsonb)'::regprocedure) INTO d;
 FOR old_sql,new_sql IN SELECT * FROM (VALUES
 ($o$wages jsonb; slips$o$,$n$recoveries jsonb; attendance jsonb; wages jsonb; slips$n$),
 ($o$days:=coalesce((staff_adjustment->>'payableDays')::int,eligible);
   overtime:=coalesce((staff_adjustment->>'overtime')::numeric,0);$o$,
 $n$attendance:=business.payroll_attendance_row(t,c,e.id,first_day);
   IF attendance IS NOT NULL AND (staff_adjustment ? 'payableDays' OR coalesce((staff_adjustment->>'overtime')::numeric,0)<>0)
    THEN RAISE EXCEPTION 'PAYROLL_ATTENDANCE' USING ERRCODE='23514'; END IF;
   days:=coalesce((staff_adjustment->>'payableDays')::int,eligible-coalesce((attendance->>'unpaidDays')::int,0));
   overtime:=coalesce((attendance->>'overtime')::numeric,(staff_adjustment->>'overtime')::numeric,0);
   IF coalesce((attendance->>'paidLeave')::int,0)>days THEN RAISE EXCEPTION 'PAYROLL_ATTENDANCE' USING ERRCODE='23514'; END IF;$n$),
 ($o$IF days<0 OR days>eligible OR ((days<>eligible OR overtime+bonus+advances>0)$o$,
 $n$IF advances<>0 THEN RAISE EXCEPTION 'PAYROLL_ADVANCE_MANUAL' USING ERRCODE='23514'; END IF;
   recoveries:=business.payroll_schedule(t,c,e.id,first_day);
   SELECT coalesce(sum((item_row->>'amount')::numeric),0) INTO advances FROM jsonb_array_elements(recoveries) item_row;
   IF days<0 OR days>eligible OR ((bonus>0 OR (attendance IS NULL AND (days<>eligible OR overtime>0)))$n$),
 ($o$IF advances>0 AND p.accounts->>'advances' IS NULL$o$,
 $n$IF EXISTS(SELECT FROM jsonb_array_elements(recoveries) rec WHERE rec->>'asset' IS DISTINCT FROM p.accounts->>'advances')$n$),
 ($o$'advances',advances::numeric(20,4)::text$o$,$n$'recoveries',recoveries,'attendance',attendance,'paidLeave',coalesce((attendance->>'paidLeave')::int,0),
       'unpaidDays',eligible-days,'advances',advances::numeric(20,4)::text$n$)
 ) edits(a,b) LOOP
 IF cardinality(string_to_array(d,old_sql))<>2 THEN RAISE EXCEPTION 'Unexpected payroll snapshot %',left(old_sql,22); END IF;
 d:=replace(d,old_sql,new_sql);
 END LOOP;
 EXECUTE d;
END $patch$;

-- Standalone advance and repayment journals also use the controlled payroll gateway.
CREATE FUNCTION business.payroll_movement_command(a business.payroll_advances,reason text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('kind','post','sourceModule','payroll',
 'branchId',a.branch_id,'sourceDocumentType','payroll_advance','sourceDocumentId',a.id,'sourceEventId',a.id,'sourceEventVersion',1,
 'idempotencyKey','payroll:'||a.id,'businessDate',a.movement_date,'accountingDate',a.movement_date,
 'backdateReason',reason,'description',CASE WHEN a.kind='issue' THEN 'Staff advance' ELSE 'Staff advance repayment' END,
 'lines',jsonb_build_array(
  travel.ticket_line('debit',cp.base_currency,a.amount,'asset',jsonb_build_object('kind','account','accountId',
    CASE WHEN a.kind='issue' THEN a.asset_id ELSE a.account_id END))||jsonb_build_object('branchId',a.branch_id),
  travel.ticket_line('credit',cp.base_currency,a.amount,'asset',jsonb_build_object('kind','account','accountId',
    CASE WHEN a.kind='issue' THEN a.account_id ELSE a.asset_id END))||jsonb_build_object('branchId',a.branch_id)
  ))) FROM platform.companies cp WHERE (cp.tenant_id,cp.id)=(a.tenant_id,a.company_id)
$$;
DO $patch$
DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('business.payroll_assert_actor(uuid,uuid,uuid,text,jsonb)'::regprocedure) INTO d;
 IF strpos(d,$o$('payroll_run','payroll_settlement')$o$)=0 THEN RAISE EXCEPTION 'Unexpected payroll posting rule'; END IF;
 EXECUTE replace(d,$o$('payroll_run','payroll_settlement')$o$,$n$('payroll_run','payroll_settlement','payroll_advance')$n$);
 SELECT pg_get_functiondef('business.payroll_assert_receipt(jsonb,accounting.posting_authorizations)'::regprocedure) INTO d;
 IF strpos(d,$o$IF cmd->>'sourceDocumentType'='payroll_run' THEN$o$)=0 THEN RAISE EXCEPTION 'Unexpected payroll evidence rule'; END IF;
 EXECUTE replace(d,$o$IF cmd->>'sourceDocumentType'='payroll_run' THEN$o$,$n$
 IF cmd->>'sourceDocumentType'='payroll_advance' THEN
   IF NOT EXISTS(SELECT FROM business.payroll_advances a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,document_id)
     AND a.kind IN ('issue','repay') AND a.state='approved' AND a.journal_id IS NULL
     AND a.released_by=executing AND a.approved_by=p.approved_by_id AND a.prepared_by=p.prepared_by_id AND p.executor_id=executing
     AND p.evidence_ref='payroll:'||a.id||':'||a.digest
     AND cmd-'approvalId'=business.payroll_movement_command(a,cmd->>'backdateReason'))
    THEN RAISE EXCEPTION 'PAYROLL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
   RETURN;
 END IF;
 IF cmd->>'sourceDocumentType'='payroll_run' THEN$n$);
END $patch$;
CREATE FUNCTION business.payroll_post_movement(a business.payroll_advances,subject text,correlation text,reason text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE cmd jsonb:=business.payroll_movement_command(a,reason); auth uuid:=accounting.journal_uuid_v7();
 result jsonb; effect record;
BEGIN
 SELECT * INTO STRICT effect FROM accounting.review_journal_effect(cmd);
 IF effect.issue IS NOT NULL THEN RAISE EXCEPTION '%',effect.issue USING ERRCODE='23514'; END IF;
 INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
 evidence_ref,request_hash,effect_hash,approved_at,expires_at)
 VALUES(auth,a.tenant_id,a.company_id,a.prepared_by,a.approved_by,platform.current_actor_id(),
 'payroll:'||a.id||':'||a.digest,accounting.journal_request_hash(cmd),effect.effect_hash,
 clock_timestamp(),clock_timestamp()+interval '1 minute');
 result:=accounting.post_journal(subject,correlation,cmd||jsonb_build_object('approvalId',auth));
 SET CONSTRAINTS accounting.check_committed_journal IMMEDIATE;
 RETURN (result->>'journalId')::uuid;
END $$;

CREATE FUNCTION business.payroll_request(t uuid,c uuid,actor uuid,subject text,correlation text,action text,target uuid,input jsonb,today date)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE a business.payroll_advances%ROWTYPE; src business.payroll_advances%ROWTYPE; person business.payroll_employee_versions%ROWTYPE;
 avail numeric; journal uuid; n int; period date; employee uuid:=(input->>'employeeId')::uuid; branch uuid:=platform.operating_branch();
BEGIN
 IF action='attendance' THEN
  period:=((input->>'period')||'-01')::date;
  SELECT * INTO person FROM business.payroll_employee_versions v WHERE (v.tenant_id,v.company_id,v.employee_id)=(t,c,employee)
   AND v.effective_from<period+interval '1 month' ORDER BY v.effective_from DESC,v.version DESC LIMIT 1;
  IF person.employee_id IS NULL OR (input->>'unpaidDays')::int+(input->>'paidLeave')::int>
    least(coalesce(person.end_date,'infinity'),(period+interval '1 month - 1 day')::date)-greatest(person.start_date,period)+1
    THEN RAISE EXCEPTION 'PAYROLL_ATTENDANCE' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT FROM business.payroll_claims k WHERE (k.tenant_id,k.company_id,k.employee_id,k.period_start)=(t,c,employee,period) AND k.state<>'rejected')
   THEN RAISE EXCEPTION 'PAYROLL_MONTH_TAKEN' USING ERRCODE='23505'; END IF;
  n:=coalesce((business.payroll_attendance_row(t,c,employee,period)->>'version')::int,0);
  IF n IS DISTINCT FROM (input->>'expectedVersion')::int THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
  INSERT INTO business.payroll_attendance VALUES(t,c,employee,period,n+1,(input->>'unpaidDays')::int,(input->>'paidLeave')::int,
    (input->>'overtime')::numeric,input->>'reference',actor,clock_timestamp());
  RETURN jsonb_build_object('id',employee,'version',n+1);
 END IF;
 IF action='advance' THEN
  a.id:=accounting.journal_uuid_v7(); a.tenant_id:=t; a.company_id:=c; a.employee_id:=employee;
  a.kind:=input->>'kind'; a.advance_id:=(input->>'advanceId')::uuid; a.account_id:=(input->>'accountId')::uuid;
  a.reference:=upper(coalesce(input->>'reference','PLAN-'||a.id)); a.note:=input->>'note';
  a.movement_date:=coalesce((input->>'date')::date,today); a.amount:=(input->>'amount')::numeric;
  a.first_month:=((input->>'firstMonth')||'-01')::date; a.instalments:=(input->>'instalments')::int;
  a.prepared_by:=actor; a.prepared_at:=clock_timestamp(); a.state:='pending';
  SELECT (p.accounts->>'advances')::uuid INTO a.asset_id FROM business.payroll_policies p
   WHERE (p.tenant_id,p.company_id)=(t,c) AND p.status='approved' AND p.effective_from<=a.movement_date
   ORDER BY p.effective_from DESC,p.version DESC LIMIT 1;
 ELSE
  SELECT * INTO a FROM business.payroll_advances x WHERE (x.tenant_id,x.company_id,x.id)=(t,c,target) FOR UPDATE;
  IF a.id IS NULL OR a.digest IS DISTINCT FROM input->>'digest' OR
   (action='advance-review' AND a.state<>'pending') OR (action='advance-release' AND a.state<>'approved')
   THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
  IF actor=a.prepared_by OR actor=a.approved_by THEN RAISE EXCEPTION 'PAYROLL_SEPARATION_REQUIRED' USING ERRCODE='42501'; END IF;
  IF action='advance-review' AND input->>'decision'='reject' THEN
   UPDATE business.payroll_advances SET state='rejected',decision_reason=input->>'reason',approved_by=actor WHERE id=a.id;
   RETURN jsonb_build_object('id',a.id,'state','rejected');
  END IF;
 END IF;
 SELECT * INTO person FROM business.payroll_employee_versions v WHERE (v.tenant_id,v.company_id,v.employee_id)=(t,c,a.employee_id)
  AND v.effective_from<=a.movement_date ORDER BY v.effective_from DESC,v.version DESC LIMIT 1;
 IF person.employee_id IS NULL OR a.movement_date>today OR a.movement_date<person.start_date OR
  (a.kind='issue' AND a.movement_date>person.end_date) OR (branch IS NOT NULL AND person.branch_id IS DISTINCT FROM branch)
  THEN RAISE EXCEPTION 'PAYROLL_STAFF_SCOPE' USING ERRCODE='23514'; END IF;
 IF action='advance' THEN a.branch_id:=person.branch_id;
 ELSIF a.branch_id IS DISTINCT FROM person.branch_id THEN RAISE EXCEPTION 'PAYROLL_EMPLOYEE_BRANCH' USING ERRCODE='23514'; END IF;
 IF a.kind<>'issue' THEN
   SELECT * INTO src FROM business.payroll_advances x WHERE (x.tenant_id,x.company_id,x.employee_id,x.id)=(t,c,a.employee_id,a.advance_id)
    AND x.kind='issue' AND x.state='posted' FOR UPDATE;
   SELECT balance INTO avail FROM business.payroll_plan(src);
   IF src.id IS NULL OR avail IS NULL OR avail<=0 OR a.movement_date<src.movement_date OR a.amount>avail
    OR (action<>'advance' AND a.kind='reschedule' AND a.amount IS DISTINCT FROM avail)
    THEN RAISE EXCEPTION 'PAYROLL_ADVANCE_BALANCE' USING ERRCODE='23514'; END IF;
   a.asset_id:=src.asset_id;
   IF a.kind='reschedule' THEN a.amount:=avail; END IF;
 END IF;
 IF a.kind<>'repay' AND (a.first_month<date_trunc('month',a.movement_date)::date OR a.instalments>a.amount*100 OR EXISTS(
    SELECT FROM business.payroll_claims k WHERE (k.tenant_id,k.company_id,k.employee_id)=(t,c,a.employee_id)
    AND k.state<>'rejected' AND k.period_start>=a.first_month))
  THEN RAISE EXCEPTION 'PAYROLL_ADVANCE_SCHEDULE' USING ERRCODE='23514'; END IF;
 IF a.asset_id IS NULL OR a.account_id=a.asset_id OR NOT EXISTS(
     SELECT FROM accounting.accounts v WHERE (v.tenant_id,v.company_id,v.id)=(t,c,a.asset_id)
     AND v.classification='asset' AND v.is_posting_account AND NOT v.is_control_account AND v.status='active'
     AND coalesce(v.account_subtype::text,'') NOT IN ('cash_in_hand','bank_account'))
   OR (a.kind<>'reschedule' AND NOT EXISTS(SELECT FROM accounting.accounts v WHERE (v.tenant_id,v.company_id,v.id)=(t,c,a.account_id)
    AND v.classification='asset' AND v.is_posting_account AND NOT v.is_control_account AND v.status='active'
    AND v.account_subtype IN ('cash_in_hand','bank_account')))
  THEN RAISE EXCEPTION 'PAYROLL_ADVANCE_ACCOUNT' USING ERRCODE='23514'; END IF;
 IF action='advance' THEN
   a.digest:=accounting.journal_effect_digest(to_jsonb(a));
   INSERT INTO business.payroll_advances SELECT a.*;
 ELSIF action='advance-review' THEN
   UPDATE business.payroll_advances SET approved_by=actor,state=CASE WHEN kind='reschedule' THEN 'posted' ELSE 'approved' END,
    posted_at=CASE WHEN kind='reschedule' THEN clock_timestamp() END WHERE id=a.id RETURNING * INTO a;
 ELSE
   UPDATE business.payroll_advances SET released_by=actor WHERE id=a.id RETURNING * INTO a;
   journal:=business.payroll_post_movement(a,subject,correlation,input->>'backdateReason');
   UPDATE business.payroll_advances SET journal_id=journal,state='posted',posted_at=clock_timestamp() WHERE id=a.id RETURNING * INTO a;
 END IF;
 RETURN jsonb_build_object('id',a.id,'state',a.state,'journalId',a.journal_id);
END $$;

CREATE FUNCTION business.payroll_advance_register(t uuid,c uuid,actor uuid,private_access boolean,review boolean,release boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
 'id',a.id,'employeeId',a.employee_id,'employee',e.code||CASE WHEN private_access THEN ' · '||v.name ELSE '' END,
 'branch',b.code,'kind',a.kind,'state',a.state,'amount',a.amount::text,'date',a.movement_date,
 'reference',a.reference,'note',CASE WHEN private_access THEN a.note END,'account',coalesce(ac.code||' · '||ac.name,''),
 'advanceId',a.advance_id,'instalments',a.instalments,'firstMonth',to_char(a.first_month,'YYYY-MM'),
 'balance',coalesce(plan.balance,0)::numeric(20,4)::text,
 'recovered',coalesce(a.amount-plan.balance,0)::numeric(20,4)::text,
 'nextAmount',coalesce(plan.next_amount,0)::numeric(20,4)::text,'nextMonth',to_char(plan.next_month,'YYYY-MM'),
 'digest',a.digest,'journalId',a.journal_id,
 'canReview',review AND a.state='pending' AND a.prepared_by<>actor,
 'canRelease',release AND a.state='approved' AND actor NOT IN (a.prepared_by,a.approved_by),
 'history',coalesce((SELECT jsonb_agg(jsonb_build_object('period',to_char(rec.period_start,'YYYY-MM'),
 'amount',rec.amount::text,'runId',rec.run_id) ORDER BY rec.period_start)
 FROM business.payroll_recoveries rec WHERE rec.advance_id=a.id),'[]'))
 ORDER BY a.prepared_at DESC),'[]')
 FROM business.payroll_advances a JOIN business.payroll_employees e ON e.id=a.employee_id
 JOIN LATERAL (SELECT name FROM business.payroll_employee_versions x WHERE x.employee_id=e.id ORDER BY x.version DESC LIMIT 1) v ON true
 LEFT JOIN platform.branches b ON b.id=a.branch_id LEFT JOIN accounting.accounts ac ON ac.id=a.account_id
 LEFT JOIN LATERAL business.payroll_plan(a) plan ON a.kind='issue' AND a.state='posted'
 WHERE (a.tenant_id,a.company_id)=(t,c) AND (private_access OR (a.kind<>'reschedule' AND a.state IN ('approved','posted')))
$$;

-- Extend the existing service boundary and keep its checked identities, lock order,
-- scoped idempotency, independent reviewer and treasury controls.
DO $patch$
DECLARE d text;old_sql text;new_sql text;
BEGIN
 SELECT pg_get_functiondef('business.payroll_run_view(business.payroll_runs,boolean,boolean,boolean,boolean)'::regprocedure) INTO d;
 EXECUTE replace(replace(d,$o$'state',r.state,$o$,$n$'branch',(SELECT code FROM platform.branches WHERE id=r.operating_branch_id),'state',r.state,$n$),
  $o$r.state='posted' AND jsonb_array_length(r.snapshot->'dues')>0 AND NOT EXISTS$o$,$n$r.state='posted' AND NOT EXISTS$n$);
 SELECT pg_get_functiondef('business.payroll_access(text,text,text,text,uuid,jsonb)'::regprocedure) INTO d;
 FOR old_sql,new_sql IN SELECT * FROM (VALUES
 ($o$IF action IN ('policy','employee','submit') AND NOT prep$o$,$n$
 IF action IN ('advance','attendance','preview') AND NOT prep OR action='advance-review' AND NOT review
 OR action='advance-release' AND NOT release OR action IN ('policy','employee','submit') AND NOT prep$n$),
 ($o$OR action NOT IN ('read','detail','policy'$o$,$n$OR action NOT IN ('advance','advance-review','advance-release','attendance','preview','read','detail','policy'$n$),
 ($o$CASE action
     WHEN 'policy-approve'$o$,$n$CASE action
     WHEN 'advance-review' THEN 'approve' WHEN 'advance-release' THEN 'release' WHEN 'policy-approve'$n$),
 ($o$'companyDay',company_day,'canPrepare',prep$o$,$n$'companyDay',company_day,'canPrepare',prep,'branchId',platform.operating_branch(),'canRelease',release,'canReview',review$n$),
 ($o$IF tab='overview' THEN$o$,$n$
   IF tab='advances' THEN
    result:=result||jsonb_build_object('advanceRows',business.payroll_advance_register(t,c,actor,private_slips,review,release));
    IF NOT private_slips THEN RETURN result; END IF;
    result:=result||jsonb_build_object('branches',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name))
     FROM platform.branches b WHERE (b.tenant_id,b.company_id)=(t,c) AND (platform.operating_branch() IS NULL OR b.id=platform.operating_branch())),'[]'),
     'advanceAccount',(SELECT accounts->>'advances' FROM business.payroll_policies
     WHERE (tenant_id,company_id)=(t,c) AND status='approved' AND effective_from<=company_day ORDER BY effective_from DESC,version DESC LIMIT 1),
     'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'code',x.code,'name',x.name,'classification',x.classification,
     'subtype',x.account_subtype) ORDER BY x.code) FROM accounting.accounts x WHERE (x.tenant_id,x.company_id)=(t,c)
      AND x.status='active' AND x.is_posting_account AND NOT x.is_control_account AND x.classification='asset'
      AND x.account_subtype IN ('cash_in_hand','bank_account')),'[]'));
   END IF;
   IF tab='reports' THEN
     first_day:=coalesce(((input->>'period')||'-01')::date,company_day);
     RETURN result||jsonb_build_object('runs',coalesce((SELECT jsonb_agg(business.payroll_run_view(batch,private_slips,false,review,release)
        || CASE WHEN private_slips THEN jsonb_build_object('people',(SELECT jsonb_agg(jsonb_build_object(
        'name',sl->>'name','code',sl->>'code','gross',sl->>'gross','net',sl->>'net','advances',sl->>'advances','commission',sl->>'commission'))
        FROM jsonb_array_elements(batch.snapshot->'slips') sl)) ELSE '{}'::jsonb END
        ORDER BY batch.period_start DESC,batch.submitted_at DESC) FROM business.payroll_runs batch WHERE (batch.tenant_id,batch.company_id)=(t,c)
       AND batch.period_start>=date_trunc('year',first_day)::date AND batch.period_start<(date_trunc('year',first_day)+interval '1 year')::date),'[]'));
   END IF;
   IF tab='overview' THEN
    result:=result||jsonb_build_object('summary',(SELECT jsonb_build_object(
        'salary',coalesce(sum((due->>'amount')::numeric) FILTER(WHERE due->>'code'='SALARY'),0)::numeric(24,4)::text,
        'statutory',coalesce(sum((due->>'amount')::numeric) FILTER(WHERE due->>'code'<>'SALARY'),0)::numeric(24,4)::text,
        'advances',(SELECT coalesce(sum(pl.balance),0)::numeric(24,4)::text FROM business.payroll_advances a
         CROSS JOIN LATERAL business.payroll_plan(a) pl WHERE (a.tenant_id,a.company_id)=(t,c) AND a.kind='issue' AND a.state='posted'))
       FROM business.payroll_runs rr CROSS JOIN LATERAL jsonb_array_elements(rr.snapshot->'dues') due
       WHERE (rr.tenant_id,rr.company_id)=(t,c) AND rr.state='posted' AND NOT EXISTS(
        SELECT FROM business.payroll_settlements ss WHERE ss.run_id=rr.id AND ss.code=due->>'code' AND ss.journal_id IS NOT NULL)));
    IF private_slips THEN
     SELECT * INTO p FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) AND status='approved'
       AND effective_from<=company_day ORDER BY effective_from DESC,version DESC LIMIT 1;
     result:=result||jsonb_build_object('setup',jsonb_build_object('employees',(SELECT count(*) FROM business.payroll_employees
      WHERE (tenant_id,company_id)=(t,c)),'approved',p.version IS NOT NULL,'advanceAccount',p.accounts->>'advances' IS NOT NULL,
      'draft',EXISTS(SELECT FROM business.payroll_policies pol WHERE (pol.tenant_id,pol.company_id)=(t,c)
       AND pol.version=(SELECT max(version) FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c)) AND pol.status='draft')));
    END IF;$n$),
 ($o$ELSIF tab IN ('employees','batch') THEN$o$,$n$ELSIF tab IN ('employees','batch','advances') THEN$n$),
 ($o$'commissionRate',rev.commission_rate::text$o$,$n$'commissionRate',rev.commission_rate::text,
          'revisions',CASE WHEN tab='employees' THEN (SELECT jsonb_agg(jsonb_build_object('version',v.version,'effectiveFrom',v.effective_from,
           'basic',v.basic::text,'allowance',v.allowance::text) ORDER BY v.version DESC)
           FROM business.payroll_employee_versions v WHERE v.employee_id=e.id) END,
          'attendance',CASE WHEN first_day IS NOT NULL THEN business.payroll_attendance_row(t,c,e.id,first_day) END,
          'eligibleDays',CASE WHEN date_value IS NOT NULL THEN least(coalesce(rev.end_date,date_value),date_value)-greatest(rev.start_date,first_day)+1 END,
          'scheduled',CASE WHEN first_day IS NOT NULL THEN (SELECT coalesce(sum((part->>'amount')::numeric),0)::numeric(20,4)::text
            FROM jsonb_array_elements(business.payroll_schedule(t,c,e.id,first_day)) part) END$n$),
 ($o$AND b.status='active'
$o$,$n$AND b.status='active' AND (platform.operating_branch() IS NULL OR platform.operating_branch()=b.id)
$n$),
 ($o$IF action='employee' THEN
   branch:=(input->>'branchId')::uuid;$o$,$n$
 IF action IN ('advance','advance-review','advance-release','attendance') THEN
   result:=business.payroll_request(t,c,actor,subject,correlation,action,target,input,company_day);
 ELSIF action='employee' THEN
   branch:=coalesce((input->>'branchId')::uuid,platform.operating_branch());
   IF input->>'id' IS NOT NULL AND EXISTS(SELECT FROM business.payroll_employee_versions v
      WHERE v.employee_id=(input->>'id')::uuid AND v.branch_id IS DISTINCT FROM branch)
    THEN RAISE EXCEPTION 'PAYROLL_EMPLOYEE_BRANCH' USING ERRCODE='23514'; END IF;
   IF NOT EXISTS(SELECT FROM business.payroll_policies pol CROSS JOIN LATERAL jsonb_array_elements(pol.profiles) prof
     WHERE (pol.tenant_id,pol.company_id)=(t,c) AND pol.status='approved' AND pol.effective_from<=(input->>'effectiveFrom')::date
     AND pol.version=(SELECT version FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) AND status='approved'
       AND effective_from<=(input->>'effectiveFrom')::date ORDER BY effective_from DESC,version DESC LIMIT 1)
     AND prof->>'name'=input->>'profile')
    THEN RAISE EXCEPTION 'PAYROLL_PROFILE_REQUIRED' USING ERRCODE='23514'; END IF;$n$),
 ($o$IF target_employee_id IS NULL THEN$o$,$n$IF target_employee_id IS NULL THEN
     IF coalesce(code_value,'')='' THEN code_value:='EMP-'||upper(left(replace(gen_random_uuid()::text,'-',''),10)); END IF;$n$),
 ($o$ELSIF action='submit' THEN$o$,$n$ELSIF action IN ('submit','preview') THEN$n$),
 ($o$INSERT INTO business.payroll_runs(id,tenant_id,company_id,period_start,accounting_date,policy_version,prepared_by,prepared_subject,snapshot,adjustments,digest)$o$,
 $n$IF EXISTS(SELECT FROM business.payroll_claims k JOIN jsonb_array_elements(payload->'slips') sl ON k.employee_id=(sl->>'id')::uuid
      WHERE (k.tenant_id,k.company_id,k.period_start)=(t,c,first_day) AND k.state<>'rejected')
    THEN RAISE EXCEPTION 'PAYROLL_MONTH_TAKEN' USING ERRCODE='23505'; END IF;
   IF action='preview' THEN
     RETURN payload||jsonb_build_object('digest',accounting.journal_effect_digest(jsonb_build_array(first_day,date_value,p.version,payload)));
   END IF;
   IF input->>'previewDigest' IS DISTINCT FROM accounting.journal_effect_digest(jsonb_build_array(first_day,date_value,p.version,payload))
    THEN RAISE EXCEPTION 'PAYROLL_PREVIEW_CHANGED' USING ERRCODE='23514'; END IF;
   INSERT INTO business.payroll_runs(id,tenant_id,company_id,period_start,accounting_date,policy_version,prepared_by,prepared_subject,snapshot,adjustments,digest,operating_branch_id)$n$),
 ($o$accounting.journal_effect_digest(jsonb_build_array(first_day,date_value,p.version,payload))) RETURNING$o$,
 $n$accounting.journal_effect_digest(jsonb_build_array(first_day,date_value,p.version,payload)),platform.operating_branch()) RETURNING$n$),
 ($o$IF action='detail' THEN RETURN$o$,$n$IF action IN ('review','release') AND r.operating_branch_id IS DISTINCT FROM platform.operating_branch()
      THEN RAISE EXCEPTION 'PAYROLL_BRANCH_VIEW' USING ERRCODE='23514'; END IF;
   IF action='detail' THEN RETURN$n$)
 ) edits(a,b) LOOP
 IF cardinality(string_to_array(d,old_sql))<>2 THEN RAISE EXCEPTION 'Unexpected payroll access %',left(old_sql,60); END IF;
 d:=replace(d,old_sql,new_sql);
 END LOOP;
 EXECUTE d;
END $patch$;
REVOKE ALL ON FUNCTION business.payroll_plan(business.payroll_advances), business.payroll_schedule(uuid,uuid,uuid,date),
 business.payroll_attendance_row(uuid,uuid,uuid,date),business.payroll_record_run(),business.payroll_movement_command(business.payroll_advances,text),
 business.payroll_post_movement(business.payroll_advances,text,text,text),
 business.payroll_request(uuid,uuid,uuid,text,text,text,uuid,jsonb,date),business.payroll_advance_register(uuid,uuid,uuid,boolean,boolean,boolean)
 FROM PUBLIC,erp_app_runtime;
COMMIT;
