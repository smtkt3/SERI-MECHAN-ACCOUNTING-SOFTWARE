BEGIN;
SET LOCAL lock_timeout='8s';

UPDATE platform.permissions SET is_implemented=true
WHERE code IN ('payroll.run.prepare','payroll.run.approve','payroll.run.release');

CREATE TABLE business.payroll_employees (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, code varchar(31) NOT NULL,
 CONSTRAINT payroll_employee_company FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CONSTRAINT payroll_employee_key UNIQUE (tenant_id,company_id,id),
 CONSTRAINT payroll_employee_code UNIQUE (tenant_id,company_id,code)
);
CREATE TABLE business.payroll_employee_versions (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, employee_id uuid NOT NULL, version int NOT NULL CHECK(version>0),
 effective_from date NOT NULL, start_date date NOT NULL, end_date date, name varchar(160) NOT NULL,
 branch_id uuid, operator_id uuid, profile varchar(40) NOT NULL, basic numeric(20,4) NOT NULL, allowance numeric(20,4) NOT NULL,
 commission_rate numeric(10,6) NOT NULL, prepared_by uuid NOT NULL, recorded_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,employee_id,version),
 CONSTRAINT payroll_employee_revision FOREIGN KEY (tenant_id,company_id,employee_id)
   REFERENCES business.payroll_employees(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK (basic>=0 AND allowance>=0 AND commission_rate BETWEEN 0 AND 1 AND (operator_id IS NOT NULL OR commission_rate=0)),
 CHECK (start_date<=effective_from AND (end_date IS NULL OR effective_from<=end_date))
);
CREATE TABLE business.payroll_policies (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, version int NOT NULL CHECK(version>0),
 effective_from date NOT NULL, country char(2) NOT NULL CHECK(country IN ('MY','BD')),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved')),
 accounts jsonb NOT NULL, profiles jsonb NOT NULL,
 prepared_by uuid NOT NULL, approved_by uuid, professional_reference varchar(300),
 saved_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(), approved_at timestamptz(6),
 PRIMARY KEY(tenant_id,company_id,version),
 CONSTRAINT payroll_policy_company FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK ((status='draft' AND approved_by IS NULL AND approved_at IS NULL AND professional_reference IS NULL)
   OR (status='approved' AND approved_by<>prepared_by AND approved_at IS NOT NULL AND professional_reference IS NOT NULL))
);
CREATE TABLE business.payroll_runs (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL,
 period_start date NOT NULL, accounting_date date NOT NULL, policy_version int NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','rejected','posted')),
 prepared_by uuid NOT NULL, prepared_subject varchar(255) NOT NULL, approved_by uuid, approved_subject varchar(255),
 snapshot jsonb NOT NULL, adjustments jsonb NOT NULL, digest varchar(64) NOT NULL,
 journal_id uuid, reason varchar(500),
 submitted_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT payroll_run_key UNIQUE(tenant_id,company_id,id),
 CONSTRAINT payroll_run_policy FOREIGN KEY (tenant_id,company_id,policy_version)
  REFERENCES business.payroll_policies(tenant_id,company_id,version) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK (accounting_date>=(period_start+interval '1 month - 1 day')::date),
 CHECK ((state='posted')=(journal_id IS NOT NULL)),
 CHECK (approved_by IS NULL OR approved_by<>prepared_by)
);
CREATE UNIQUE INDEX payroll_month_live ON business.payroll_runs(tenant_id,company_id,period_start) WHERE state IN ('pending','posted');
CREATE INDEX payroll_run_register ON business.payroll_runs(tenant_id,company_id,period_start DESC,id DESC);

CREATE TABLE business.payroll_settlements (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, company_id uuid NOT NULL, run_id uuid NOT NULL,
 code text NOT NULL, amount numeric(20,4) NOT NULL CHECK(amount>0), paid_on date NOT NULL,
 reference varchar(150) NOT NULL, released_by uuid NOT NULL, journal_id uuid,
 recorded_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT payroll_settlement_run FOREIGN KEY (tenant_id,company_id,run_id)
   REFERENCES business.payroll_runs(tenant_id,company_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CONSTRAINT payroll_settlement_once UNIQUE(tenant_id,company_id,run_id,code),
 CONSTRAINT payroll_settlement_reference UNIQUE(tenant_id,company_id,reference)
);
CREATE TABLE business.payroll_actions (
 tenant_id uuid NOT NULL, company_id uuid NOT NULL, actor_id uuid NOT NULL, operation_id uuid NOT NULL,
 action text NOT NULL, digest varchar(64) NOT NULL, result jsonb NOT NULL, correlation_id varchar(128) NOT NULL,
 occurred_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,company_id,actor_id,operation_id),
 CONSTRAINT payroll_audit_company FOREIGN KEY (tenant_id,company_id) REFERENCES platform.companies(tenant_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

DO $scope$
DECLARE rel regclass;
BEGIN
 FOREACH rel IN ARRAY ARRAY[
 'business.payroll_employees'::regclass,'business.payroll_employee_versions'::regclass,'business.payroll_policies'::regclass,
 'business.payroll_runs'::regclass,'business.payroll_settlements'::regclass,'business.payroll_actions'::regclass
 ] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,erp_app_runtime',rel);
   EXECUTE format('CREATE POLICY payroll_owner_scope ON %s TO erp_migrator
     USING (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id() IS NOT NULL)
     WITH CHECK (accounting.journal_company_scope(tenant_id,company_id) AND platform.current_actor_id() IS NOT NULL)',rel);
 END LOOP;
END $scope$;

CREATE POLICY payroll_edition_lookup ON platform.company_editions FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id) AND current_setting('app.journal_gateway',true)='on');

CREATE FUNCTION business.payroll_country(t uuid,c uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT b.edition::text FROM platform.company_editions b JOIN platform.companies cp
  ON (cp.tenant_id,cp.id)=(b.tenant_id,b.company_id)
 WHERE (b.tenant_id,b.company_id)=(t,c)
  AND ((b.edition='MY' AND cp.base_currency='MYR' AND cp.timezone='Asia/Kuala_Lumpur')
    OR (b.edition='BD' AND cp.base_currency='BDT' AND cp.timezone='Asia/Dhaka'))
$$;

CREATE FUNCTION business.payroll_validate_policy(country text, accounts jsonb, profiles jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id();
 expected text[]:=CASE country WHEN 'MY' THEN ARRAY['EIS','EPF','HRD','PCB','SOCSO'] ELSE ARRAY['GRATUITY','PF','TDS'] END;
 profile jsonb; rule jsonb; band jsonb; previous numeric; upper_limit numeric; names text[];
 account uuid; class text; key text; scheme text; method text; open_band boolean;
BEGIN
 IF country IS NULL OR jsonb_typeof(profiles) IS DISTINCT FROM 'array' OR jsonb_array_length(profiles) NOT BETWEEN 1 AND 12
  THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
 IF (SELECT count(DISTINCT value->>'name') FROM jsonb_array_elements(profiles))<>jsonb_array_length(profiles)
  THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
 FOR key,class IN SELECT * FROM (VALUES ('salaryExpense','expense'),('commissionExpense','expense'),
   ('employerExpense','expense'),('salaryPayable','liability'),('bank','asset'),('advances','asset')) a(k,z)
 LOOP
   account:=(accounts->>key)::uuid;
   IF key='advances' AND account IS NULL THEN CONTINUE; END IF;
   IF NOT EXISTS(SELECT FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,account)
       AND a.classification::text=class AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account
       AND CASE WHEN key='bank' THEN a.account_subtype::text='bank_account'
                ELSE coalesce(a.account_subtype::text,'') NOT IN ('bank_account','cash_in_hand') END)
   THEN RAISE EXCEPTION 'PAYROLL_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
 END LOOP;
 FOR profile IN SELECT value FROM jsonb_array_elements(profiles) LOOP
   IF nullif(btrim(profile->>'name'),'') IS NULL OR jsonb_typeof(profile->'rules') IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
   SELECT array_agg(value->>'code' ORDER BY value->>'code') INTO names FROM jsonb_array_elements(profile->'rules');
   IF names IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
   FOR rule IN SELECT value FROM jsonb_array_elements(profile->'rules') LOOP
     scheme:=rule->>'code'; method:=rule->>'method';
     IF method IS NULL OR method NOT IN ('schedule','rate','certified','excluded') OR nullif(btrim(rule->>'reference'),'') IS NULL
       OR (scheme IN ('PCB','TDS') AND method NOT IN ('certified','excluded'))
       OR (scheme IN ('EPF','SOCSO','EIS') AND method='rate')
       OR rule->>'rounding' NOT IN ('cent','whole_up')
       OR coalesce((rule->>'employeeRate')::numeric,-1) NOT BETWEEN 0 AND 1
       OR coalesce((rule->>'employerRate')::numeric,-1) NOT BETWEEN 0 AND 1
       OR coalesce((rule->>'cap')::numeric,1)<=0
     THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
     IF method='excluded' THEN CONTINUE; END IF;
     IF jsonb_array_length(rule->'earnings')<1
      OR EXISTS(SELECT FROM jsonb_array_elements_text(rule->'earnings') e WHERE e NOT IN ('basic','allowance','overtime','bonus','commission'))
     THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
     account:=(rule->>'payableAccountId')::uuid;
     IF NOT EXISTS(SELECT FROM accounting.accounts a WHERE (a.tenant_id,a.company_id,a.id)=(t,c,account)
          AND a.classification='liability' AND a.status='active' AND a.is_posting_account AND NOT a.is_control_account)
         OR account=(accounts->>'salaryPayable')::uuid
     THEN RAISE EXCEPTION 'PAYROLL_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
     IF method<>'schedule' THEN CONTINUE; END IF;
     previous:=0; open_band:=false;
     FOR band IN SELECT value FROM jsonb_array_elements(rule->'bands') LOOP
       upper_limit:=(band->>'upTo')::numeric;
       IF open_band OR (upper_limit IS NOT NULL AND upper_limit<=previous)
        OR coalesce((band->>'employee')::numeric,-1)<0 OR coalesce((band->>'employer')::numeric,-1)<0
       THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
       open_band:=upper_limit IS NULL; previous:=upper_limit;
     END LOOP;
     IF NOT open_band THEN RAISE EXCEPTION 'PAYROLL_SCHEDULE_INCOMPLETE' USING ERRCODE='23514'; END IF;
   END LOOP;
 END LOOP;
END $$;

CREATE FUNCTION business.payroll_commission(t uuid,c uuid,staff uuid,first_day date,last_day date,branch uuid)
RETURNS TABLE(base numeric,sources jsonb) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH amounts AS (
   SELECT s.id,'sale'::text AS kind,s.document_number AS number,(s.amount-s.supplier_amount)::numeric AS amount
   FROM travel.ticket_documents s JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,s.journal_id)
   WHERE (s.tenant_id,s.company_id,s.prepared_by,s.kind,s.status)=(t,c,staff,'sale','posted')
     AND s.accounting_date BETWEEN first_day AND last_day AND (branch IS NULL OR j.branch_id=branch)
   UNION ALL
   SELECT r.refund_id,'refund',s.document_number,
     (coalesce((r.breakdown->>'supplierCredit')::numeric,0)-coalesce((r.breakdown->>'gross')::numeric,0))
   FROM travel.ticket_refund_revisions r JOIN travel.ticket_documents s ON (s.tenant_id,s.company_id,s.id)=(t,c,r.sale_id)
     JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(t,c,s.journal_id)
     JOIN accounting.journal_entries refund_journal ON (refund_journal.tenant_id,refund_journal.company_id,refund_journal.id)=(t,c,r.journal_id)
   WHERE (r.tenant_id,r.company_id,r.status)=(t,c,'posted') AND s.prepared_by=staff
     AND refund_journal.accounting_date BETWEEN first_day AND last_day AND (branch IS NULL OR j.branch_id=branch)
 )
 SELECT coalesce(sum(amount),0),coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'number',number,'amount',amount::numeric(20,4)::text)
  ORDER BY kind,id),'[]') FROM amounts
$$;

CREATE FUNCTION business.payroll_calculate_rule(rule jsonb, wages jsonb, certified jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE method text:=rule->>'method'; scheme text:=rule->>'code'; taxable numeric; item jsonb;
 employee numeric:=0; employer numeric:=0; evidence text:=rule->>'reference';
BEGIN
 IF method='excluded' THEN RETURN NULL; END IF;
 SELECT coalesce(sum((wages->>component)::numeric),0) INTO taxable FROM jsonb_array_elements_text(rule->'earnings') component;
 taxable:=least(taxable,coalesce((rule->>'cap')::numeric,taxable));
 IF method='certified' THEN
   SELECT value INTO item FROM jsonb_array_elements(certified) WHERE value->>'code'=scheme;
   IF NOT FOUND OR nullif(btrim(item->>'reference'),'') IS NULL THEN
     RAISE EXCEPTION 'PAYROLL_CERTIFIED_AMOUNT_REQUIRED' USING ERRCODE='23514'; END IF;
   employee:=(item->>'employee')::numeric; employer:=(item->>'employer')::numeric;
   evidence:=item->>'reference';
 ELSIF taxable>0 AND method='schedule' THEN
   SELECT band INTO item FROM jsonb_array_elements(rule->'bands') WITH ORDINALITY a(band,n)
    WHERE band->>'upTo' IS NULL OR taxable<=(band->>'upTo')::numeric ORDER BY n LIMIT 1;
   IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_SCHEDULE_INCOMPLETE' USING ERRCODE='23514'; END IF;
   employee:=(item->>'employee')::numeric; employer:=(item->>'employer')::numeric;
 ELSIF taxable>0 AND method='rate' THEN
   employee:=taxable*(rule->>'employeeRate')::numeric;
   employer:=taxable*(rule->>'employerRate')::numeric;
   IF rule->>'rounding'='whole_up' THEN employee:=ceil(employee); employer:=ceil(employer); END IF;
 END IF;
 IF employee IS NULL OR employer IS NULL OR employee<0 OR employer<0
    OR (scheme IN ('PCB','TDS') AND employer<>0) OR (scheme IN ('HRD','GRATUITY') AND employee<>0)
 THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('code',scheme,'base',taxable::numeric(20,4)::text,'employee',round(employee,2)::numeric(20,4)::text,
 'employer',round(employer,2)::numeric(20,4)::text,'reference',evidence,'payable',rule->>'payableAccountId');
END $$;

CREATE FUNCTION business.payroll_snapshot(t uuid,c uuid,first_day date,v int,adjustments jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  p business.payroll_policies%ROWTYPE; e record; staff_adjustment jsonb; profile jsonb; rule jsonb; item jsonb;
  wages jsonb; slips jsonb:='[]'; rules jsonb; sources jsonb; totals jsonb; dues jsonb;
  last_day date:=(first_day+interval '1 month - 1 day')::date; period_days int:=last_day-first_day+1;
  eligible int; days int; basic numeric; allowance numeric; overtime numeric; bonus numeric; advances numeric;
  base numeric; commission numeric; gross numeric; employee numeric; employer numeric; net numeric;
BEGIN
 SELECT * INTO STRICT p FROM business.payroll_policies WHERE (tenant_id,company_id,version)=(t,c,v) AND status='approved';
 FOR e IN
   SELECT emp.id,emp.code,rev.*
   FROM business.payroll_employees emp
   CROSS JOIN LATERAL (
     SELECT a.version,a.branch_id,a.operator_id,a.profile,a.basic,a.allowance,a.commission_rate,a.start_date,a.end_date,a.name
     FROM business.payroll_employee_versions a
     WHERE (a.tenant_id,a.company_id,a.employee_id)=(t,c,emp.id) AND a.effective_from<=last_day
     ORDER BY a.effective_from DESC,a.version DESC LIMIT 1
   ) rev
   WHERE (emp.tenant_id,emp.company_id)=(t,c) AND rev.start_date<=last_day AND coalesce(rev.end_date,last_day)>=first_day
   ORDER BY emp.code LIMIT 201
 LOOP
   IF jsonb_array_length(slips)>=200 THEN RAISE EXCEPTION 'PAYROLL_EMPLOYEE_LIMIT' USING ERRCODE='23514'; END IF;
   SELECT value INTO staff_adjustment FROM jsonb_array_elements(adjustments) WHERE upper(value->>'code')=e.code;
   staff_adjustment:=coalesce(staff_adjustment,'{}');
   SELECT value INTO profile FROM jsonb_array_elements(p.profiles) WHERE value->>'name'=e.profile;
   IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_PROFILE_REQUIRED' USING ERRCODE='23514'; END IF;
   eligible:=least(coalesce(e.end_date,last_day),last_day)-greatest(e.start_date,first_day)+1;
   days:=coalesce((staff_adjustment->>'payableDays')::int,eligible);
   overtime:=coalesce((staff_adjustment->>'overtime')::numeric,0);
   bonus:=coalesce((staff_adjustment->>'bonus')::numeric,0);
   advances:=coalesce((staff_adjustment->>'advanceRecovery')::numeric,0);
   IF days<0 OR days>eligible OR ((days<>eligible OR overtime+bonus+advances>0)
       AND nullif(btrim(staff_adjustment->>'reference'),'') IS NULL)
   THEN RAISE EXCEPTION 'PAYROLL_ADJUSTMENT_EVIDENCE' USING ERRCODE='23514'; END IF;
   IF advances>0 AND p.accounts->>'advances' IS NULL THEN RAISE EXCEPTION 'PAYROLL_MAPPING_REQUIRED' USING ERRCODE='23514'; END IF;
   basic:=round(e.basic*days/period_days,2); allowance:=round(e.allowance*days/period_days,2);
   base:=0; sources:='[]';
   IF e.commission_rate>0 THEN
     IF EXISTS(SELECT FROM jsonb_array_elements(slips) s WHERE s->>'operatorId'=e.operator_id::text)
       THEN RAISE EXCEPTION 'PAYROLL_DUPLICATE_COMMISSION_OPERATOR' USING ERRCODE='23514'; END IF;
     SELECT s.base,s.sources INTO base,sources FROM business.payroll_commission(
       t,c,e.operator_id,greatest(first_day,e.start_date),least(last_day,coalesce(e.end_date,last_day)),e.branch_id) s;
   END IF;
   commission:=round(greatest(0,base)*e.commission_rate,2);
   gross:=basic+allowance+overtime+bonus+commission;
   wages:=jsonb_build_object('basic',basic::numeric(20,4)::text,'allowance',allowance::numeric(20,4)::text,
     'overtime',overtime::numeric(20,4)::text,'bonus',bonus::numeric(20,4)::text,'commission',commission::numeric(20,4)::text);
   employee:=0; employer:=0; rules:='[]';
   IF EXISTS(SELECT FROM jsonb_array_elements(coalesce(staff_adjustment->'certified','[]')) x
      WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(profile->'rules') r WHERE r->>'method'='certified' AND r->>'code'=x->>'code'))
   THEN RAISE EXCEPTION 'PAYROLL_POLICY_INVALID' USING ERRCODE='23514'; END IF;
   FOR rule IN SELECT value FROM jsonb_array_elements(profile->'rules') ORDER BY value->>'code' LOOP
     item:=business.payroll_calculate_rule(rule,wages,coalesce(staff_adjustment->'certified','[]'));
     IF item IS NULL THEN CONTINUE; END IF;
     employee:=employee+(item->>'employee')::numeric;
     employer:=employer+(item->>'employer')::numeric;
     rules:=rules||item;
   END LOOP;
   net:=gross-employee-advances;
   IF net<0 THEN RAISE EXCEPTION 'PAYROLL_NEGATIVE_NET' USING ERRCODE='23514'; END IF;
   slips:=slips||(wages||jsonb_build_object('id',e.id,'code',e.code,'name',e.name,'branchId',e.branch_id,
      'operatorId',CASE WHEN e.commission_rate>0 THEN e.operator_id END,'version',e.version,'payableDays',days,'periodDays',period_days,
      'reference',staff_adjustment->>'reference','commissionSources',sources,'rules',rules,
      'commissionBase',base::numeric(20,4)::text,'gross',gross::numeric(20,4)::text,
      'employeeContributions',employee::numeric(20,4)::text,'employerContributions',employer::numeric(20,4)::text,
      'advances',advances::numeric(20,4)::text,'net',net::numeric(20,4)::text));
 END LOOP;
 IF jsonb_array_length(slips)=0 THEN RAISE EXCEPTION 'PAYROLL_NO_ELIGIBLE_EMPLOYEES' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(adjustments) a WHERE NOT EXISTS(
   SELECT FROM jsonb_array_elements(slips) s WHERE s->>'code'=upper(a->>'code')))
 THEN RAISE EXCEPTION 'PAYROLL_ADJUSTMENT_EMPLOYEE' USING ERRCODE='23514'; END IF;
 SELECT jsonb_object_agg(k,amount::numeric(20,4)::text) INTO totals FROM (
   SELECT k,sum((s->>k)::numeric) amount FROM jsonb_array_elements(slips) s CROSS JOIN unnest(ARRAY[
   'gross','basic','allowance','overtime','bonus','commission','commissionBase','employeeContributions','employerContributions','advances','net'
   ]) k GROUP BY k) a;
 IF (totals->>'gross')::numeric+(totals->>'employerContributions')::numeric<=0
 THEN RAISE EXCEPTION 'PAYROLL_EMPTY_TOTAL' USING ERRCODE='23514'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('code',code,'amount',due::numeric(20,4)::text) ORDER BY code),'[]')
 INTO dues FROM (
   SELECT s->>'code' AS code,sum((s->>'employee')::numeric+(s->>'employer')::numeric) due
   FROM jsonb_array_elements(slips) slip_row(value)
   CROSS JOIN LATERAL jsonb_array_elements(slip_row.value->'rules') s GROUP BY s->>'code'
   UNION ALL SELECT 'SALARY',(totals->>'net')::numeric
 ) a WHERE due>0;
 RETURN jsonb_build_object('slips',slips,'totals',totals,'dues',dues,'currency',CASE p.country WHEN 'MY' THEN 'MYR' ELSE 'BDT' END);
END $$;

CREATE FUNCTION business.payroll_journal_command(r business.payroll_runs,s business.payroll_settlements,reason text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH mapping AS (
  SELECT p.accounts FROM business.payroll_policies p WHERE (p.tenant_id,p.company_id,p.version)=(r.tenant_id,r.company_id,r.policy_version)
 ), slips AS (
  SELECT v AS slip,(v->>'branchId')::uuid AS branch FROM jsonb_array_elements(r.snapshot->'slips') v
 ), measures AS (
  SELECT line.branch,line.side,line.classification,line.account,line.amount FROM mapping m CROSS JOIN slips e
  CROSS JOIN LATERAL (VALUES
    (e.branch,'debit','expense',m.accounts->>'salaryExpense',(e.slip->>'gross')::numeric-(e.slip->>'commission')::numeric),
    (e.branch,'debit','expense',m.accounts->>'commissionExpense',(e.slip->>'commission')::numeric),
    (e.branch,'debit','expense',m.accounts->>'employerExpense',(e.slip->>'employerContributions')::numeric),
    (NULL::uuid,'credit','liability',m.accounts->>'salaryPayable',(e.slip->>'net')::numeric),
    (NULL::uuid,'credit','asset',m.accounts->>'advances',(e.slip->>'advances')::numeric)
  ) line(branch,side,classification,account,amount) WHERE s.id IS NULL
  UNION ALL
  SELECT NULL,CASE WHEN s.id IS NULL THEN 'credit' ELSE 'debit' END,'liability',rule->>'payable',
      (rule->>'employee')::numeric+(rule->>'employer')::numeric
    FROM slips e CROSS JOIN LATERAL jsonb_array_elements(e.slip->'rules') rule
    WHERE s.id IS NULL OR rule->>'code'=s.code
  UNION ALL
  SELECT NULL,'debit','liability',m.accounts->>'salaryPayable',s.amount FROM mapping m WHERE s.code='SALARY'
  UNION ALL
  SELECT NULL,'credit','asset',m.accounts->>'bank',s.amount FROM mapping m WHERE s.id IS NOT NULL
 ), collapsed AS (
  SELECT branch,side,classification,account,sum(amount) AS amount
  FROM measures WHERE amount>0 GROUP BY branch,side,classification,account
 )
 SELECT jsonb_strip_nulls(jsonb_build_object('kind','post','sourceModule','payroll',
    'sourceDocumentType',CASE WHEN s.id IS NULL THEN 'payroll_run' ELSE 'payroll_settlement' END,
    'sourceDocumentId',coalesce(s.id,r.id),'sourceEventId',coalesce(s.id,r.id),'sourceEventVersion',1,
    'idempotencyKey','payroll:'||coalesce(s.id,r.id),'businessDate',coalesce(s.paid_on,r.accounting_date),
    'accountingDate',coalesce(s.paid_on,r.accounting_date),'backdateReason',reason,
    'description',CASE WHEN s.id IS NULL THEN 'Payroll accrual ' ELSE 'Payroll settlement '||s.code||' ' END||to_char(r.period_start,'YYYY-MM'),
    'lines',(SELECT jsonb_agg(travel.ticket_line(side,r.snapshot->>'currency',amount,classification,
                 jsonb_build_object('kind','account','accountId',account))
              || jsonb_strip_nulls(jsonb_build_object('branchId',branch))
              ORDER BY side,account,branch) FROM collapsed)
 ))
$$;

CREATE FUNCTION business.payroll_assert_actor(t uuid,c uuid,actor uuid,subject text,command jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT accounting.journal_company_scope(t,c) OR current_setting('app.verified_aal',true) IS DISTINCT FROM 'aal2'
 OR command->>'kind' IS DISTINCT FROM 'post' OR command->>'sourceDocumentType' NOT IN ('payroll_run','payroll_settlement')
 OR NOT accounting.workflow_actor_has(t,c,actor,subject,
  CASE command->>'sourceDocumentType' WHEN 'payroll_run' THEN 'payroll.run.approve' ELSE 'payroll.run.release' END)
 THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT FROM platform.companies cp WHERE (cp.tenant_id,cp.id)=(t,c)
      AND (command->>'accountingDate')::date < (clock_timestamp() AT TIME ZONE cp.timezone)::date)
   AND (coalesce(length(btrim(command->>'backdateReason')),0)<10
        OR NOT accounting.workflow_actor_has(t,c,actor,subject,'accounting.journal.backdate'))
 THEN RAISE EXCEPTION 'PAYROLL_BACKDATE_APPROVAL' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION business.payroll_assert_receipt(cmd jsonb,p accounting.posting_authorizations)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE t uuid:=p.tenant_id; c uuid:=p.company_id; r business.payroll_runs%ROWTYPE; s business.payroll_settlements%ROWTYPE;
   document_id uuid:=(cmd->>'sourceDocumentId')::uuid; executing uuid:=platform.current_actor_id();
BEGIN
 IF cmd->>'sourceDocumentType'='payroll_run' THEN
   SELECT * INTO r FROM business.payroll_runs WHERE (tenant_id,company_id,id)=(t,c,document_id) AND state='pending';
   IF r.id IS NULL OR r.approved_by IS DISTINCT FROM executing THEN RAISE EXCEPTION 'PAYROLL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 ELSE
   SELECT * INTO s FROM business.payroll_settlements WHERE (tenant_id,company_id,id)=(t,c,document_id) AND journal_id IS NULL;
   SELECT * INTO r FROM business.payroll_runs WHERE (tenant_id,company_id,id)=(t,c,s.run_id) AND state='posted';
   IF r.id IS NULL OR s.released_by IS DISTINCT FROM executing OR executing IN (r.prepared_by,r.approved_by)
    THEN RAISE EXCEPTION 'PAYROLL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
 END IF;
 IF p.approved_by_id IS DISTINCT FROM r.approved_by OR p.prepared_by_id IS DISTINCT FROM r.prepared_by
 OR p.executor_id IS DISTINCT FROM executing OR p.evidence_ref IS DISTINCT FROM 'payroll:'||document_id||':'||r.digest
 OR cmd-'approvalId' IS DISTINCT FROM business.payroll_journal_command(r,s,cmd->>'backdateReason')
 THEN RAISE EXCEPTION 'PAYROLL_APPROVAL_REQUIRED' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION business.payroll_post(r business.payroll_runs,s business.payroll_settlements,subject text,correlation text,reason text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE cmd jsonb:=business.payroll_journal_command(r,s,reason); a uuid:=accounting.journal_uuid_v7();
  result jsonb; effect record;
BEGIN
 SELECT * INTO STRICT effect FROM accounting.review_journal_effect(cmd);
 IF effect.issue IS NOT NULL THEN RAISE EXCEPTION '%',effect.issue USING ERRCODE='23514'; END IF;
 INSERT INTO accounting.posting_authorizations(id,tenant_id,company_id,prepared_by_id,approved_by_id,executor_id,
  evidence_ref,request_hash,effect_hash,approved_at,expires_at)
 VALUES(a,r.tenant_id,r.company_id,r.prepared_by,r.approved_by,platform.current_actor_id(),
  'payroll:'||(cmd->>'sourceDocumentId')||':'||r.digest,accounting.journal_request_hash(cmd),effect.effect_hash,
  clock_timestamp(),clock_timestamp()+interval '1 minute');
 result:=accounting.post_journal(subject,correlation,cmd||jsonb_build_object('approvalId',a));
 SET CONSTRAINTS accounting.check_committed_journal IMMEDIATE;
 RETURN (result->>'journalId')::uuid;
END $$;

DO $engine$
DECLARE d text; signature constant regprocedure:='accounting.post_journal(text,text,jsonb)'::regprocedure;
  actor_check constant text:='PERFORM accounting.assert_journal_actor(subject,is_reversal);';
  receipt_check constant text:='PERFORM accounting.workflow_receipt_check(command,approval,current_setting(''app.verified_aal'',true));';
  resolve_effect constant text:='SELECT * INTO STRICT resolved FROM accounting.resolve_journal_effect(command,j);';
BEGIN
 SELECT pg_get_functiondef(signature) INTO d;
 IF strpos(d,actor_check)=0 OR strpos(d,receipt_check)=0 OR strpos(d,resolve_effect)=0
 THEN RAISE EXCEPTION 'Unexpected accounting gateway for payroll'; END IF;
 d:=replace(d,actor_check,'IF command->>''sourceModule''=''payroll'' THEN PERFORM business.payroll_assert_actor(t,c,actor,subject,command); ELSE '||actor_check||' END IF;');
 d:=replace(d,receipt_check,'IF command->>''sourceModule''=''payroll'' THEN PERFORM business.payroll_assert_receipt(command,approval); ELSE '||receipt_check||' END IF;');
 d:=replace(d,resolve_effect,resolve_effect||' IF command->>''sourceModule''=''payroll'' AND approval.effect_hash IS DISTINCT FROM accounting.journal_effect_digest(resolved.resolved_effect) THEN RAISE EXCEPTION ''POSTING_APPROVAL_EFFECT_MISMATCH'' USING ERRCODE=''23514''; END IF;');
 EXECUTE d;
END $engine$;

CREATE FUNCTION business.payroll_run_view(r business.payroll_runs,private_slips boolean,full_run boolean,review boolean,release boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',r.id,'period',to_char(r.period_start,'YYYY-MM'),'date',r.accounting_date,
   'state',r.state,'totals',r.snapshot->'totals','employees',jsonb_array_length(r.snapshot->'slips'),
   'canReview',review AND r.state='pending' AND r.prepared_by<>platform.current_actor_id(),
   'canRelease',release AND r.state='posted' AND platform.current_actor_id() NOT IN (r.prepared_by,r.approved_by),
   'journalId',r.journal_id,'reason',r.reason)
   || CASE WHEN full_run THEN jsonb_build_object('dues',r.snapshot->'dues','payments',coalesce((
      SELECT jsonb_agg(jsonb_build_object('code',s.code,'amount',s.amount::text,'reference',s.reference,'date',s.paid_on,
        'journalId',s.journal_id) ORDER BY s.paid_on,s.code) FROM business.payroll_settlements s
      WHERE (s.tenant_id,s.company_id,s.run_id)=(r.tenant_id,r.company_id,r.id) AND s.journal_id IS NOT NULL),'[]')) ELSE '{}' END
   || CASE WHEN full_run AND private_slips THEN jsonb_build_object('digest',r.digest,'slips',(
       SELECT jsonb_agg(x-ARRAY['version','operatorId','branchId'] ORDER BY x->>'code') FROM jsonb_array_elements(r.snapshot->'slips') x
      )) ELSE '{}' END
$$;

CREATE FUNCTION business.payroll_access(subject text,aal text,correlation text,action text,target uuid,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t uuid:=platform.current_tenant_id(); c uuid:=platform.current_company_id(); actor uuid:=platform.current_actor_id();
 country text; base_currency text; company_day date; prep boolean; review boolean; release boolean; private_slips boolean;
 tab text:=input->>'tab'; op uuid:=(input->>'operationId')::uuid; fingerprint text; previous business.payroll_actions%ROWTYPE;
 p business.payroll_policies%ROWTYPE; r business.payroll_runs%ROWTYPE; s business.payroll_settlements%ROWTYPE;
 profile_version int; employee_id uuid; effective_day date; first_day date; date_value date; staff uuid; branch uuid;
 expected int:=(input->>'expectedVersion')::int; current_version int; payload jsonb; result jsonb; total_due numeric; journal uuid; code_value text;
BEGIN
 PERFORM set_config('app.journal_gateway','on',true);
 IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR nullif(btrim(correlation),'') IS NULL
 THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
 prep:=accounting.workflow_actor_has(t,c,actor,subject,'payroll.run.prepare');
 review:=accounting.workflow_actor_has(t,c,actor,subject,'payroll.run.approve');
 release:=accounting.workflow_actor_has(t,c,actor,subject,'payroll.run.release');
 private_slips:=prep OR review;
 IF NOT (prep OR review OR release) THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF action IN ('policy','employee','submit') AND NOT prep
 OR action IN ('policy-approve','review') AND NOT review
 OR action='release' AND NOT release
 OR action NOT IN ('read','detail','policy','employee','submit','policy-approve','review','release')
 THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF action NOT IN ('read','detail') THEN
   IF aal IS DISTINCT FROM 'aal2' OR current_setting('app.verified_aal',true) IS DISTINCT FROM 'aal2' OR op IS NULL
     THEN RAISE EXCEPTION 'MFA_ASSURANCE_REQUIRED' USING ERRCODE='42501'; END IF;
   IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
   PERFORM accounting.lock_journal_company(t,c,true);
   IF NOT accounting.workflow_actor_has(t,c,actor,subject,'payroll.run.'||CASE action
     WHEN 'policy-approve' THEN 'approve' WHEN 'review' THEN 'approve' WHEN 'release' THEN 'release' ELSE 'prepare' END)
   THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
   fingerprint:=accounting.journal_effect_digest(jsonb_build_array(action,target,input));
   SELECT * INTO previous FROM business.payroll_actions WHERE (tenant_id,company_id,actor_id,operation_id)=(t,c,actor,op);
   IF FOUND THEN
     IF previous.digest IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
     RETURN previous.result;
   END IF;
 END IF;
 SELECT cp.base_currency,(clock_timestamp() AT TIME ZONE cp.timezone)::date INTO STRICT base_currency,company_day
   FROM platform.companies cp WHERE (cp.tenant_id,cp.id)=(t,c) AND cp.status='active';
 country:=business.payroll_country(t,c);
 IF action='read' THEN
   result:=jsonb_build_object('country',country,'currency',base_currency,'companyDay',company_day,'canPrepare',prep);
   IF country IS NULL THEN RETURN result; END IF;
   IF tab='overview' THEN
     RETURN result||jsonb_build_object('runs',coalesce((
       SELECT jsonb_agg(business.payroll_run_view(batch,private_slips,false,review,release) ORDER BY batch.period_start DESC,batch.id DESC)
       FROM business.payroll_runs batch WHERE (batch.tenant_id,batch.company_id)=(t,c) AND batch.id IN (
         SELECT id FROM business.payroll_runs WHERE (tenant_id,company_id)=(t,c) ORDER BY period_start DESC,id DESC LIMIT 120)
     ),'[]'));
   END IF;
   IF NOT private_slips THEN RAISE EXCEPTION 'PAYROLL_FORBIDDEN' USING ERRCODE='42501'; END IF;
   SELECT * INTO p FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) AND status='approved' AND effective_from<=company_day
       ORDER BY effective_from DESC,version DESC LIMIT 1;
   IF FOUND THEN result:=result||jsonb_build_object('activePolicy',jsonb_build_object('version',p.version,
       'effectiveFrom',p.effective_from,'professionalReference',p.professional_reference)); END IF;
   IF tab='settings' THEN
     SELECT * INTO p FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
     IF FOUND THEN result:=result||jsonb_build_object('policy',jsonb_build_object('version',p.version,'state',p.status,'effectiveFrom',p.effective_from,
       'accounts',p.accounts,'profiles',p.profiles,'canReview',review AND p.status='draft' AND p.prepared_by<>actor)); END IF;
     result:=result||jsonb_build_object('accounts',coalesce((
       SELECT jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'classification',a.classification,'subtype',a.account_subtype) ORDER BY a.code)
       FROM accounting.accounts a WHERE (a.tenant_id,a.company_id)=(t,c) AND a.status='active' AND a.is_posting_account
       AND NOT a.is_control_account AND a.classification IN ('asset','liability','expense')
     ),'[]'));
   ELSIF tab IN ('employees','batch') THEN
     result:=result||jsonb_build_object('employees',coalesce((
       SELECT jsonb_agg(jsonb_build_object('id',e.id,'code',e.code,'version',rev.version,'name',rev.name,'startDate',rev.start_date,
         'endDate',rev.end_date,'effectiveFrom',rev.effective_from,'branchId',rev.branch_id,'operatorId',rev.operator_id,'profile',rev.profile,
         'basic',rev.basic::text,'allowance',rev.allowance::text,'commissionRate',rev.commission_rate::text) ORDER BY e.code)
       FROM business.payroll_employees e CROSS JOIN LATERAL(
         SELECT * FROM business.payroll_employee_versions v WHERE (v.tenant_id,v.company_id,v.employee_id)=(t,c,e.id)
         ORDER BY v.version DESC LIMIT 1
       ) rev WHERE (e.tenant_id,e.company_id)=(t,c)
     ),'[]'),'profiles',coalesce(p.profiles,'[]'));
     IF tab='employees' THEN
       result:=result||jsonb_build_object('staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'name',m.name) ORDER BY m.name,m.id)
          FROM business.calendar_staff(t,c,actor) m),'[]'),'branches',coalesce((
         SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
         FROM platform.branches b WHERE (b.tenant_id,b.company_id)=(t,c) AND b.status='active'
       ),'[]'));
     END IF;
   ELSE RAISE EXCEPTION 'PAYROLL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
   RETURN result;
 END IF;
 IF country IS NULL THEN RAISE EXCEPTION 'PAYROLL_COUNTRY_REQUIRED' USING ERRCODE='23514'; END IF;
 IF action IN ('detail','review','release') THEN
   SELECT * INTO r FROM business.payroll_runs WHERE (tenant_id,company_id,id)=(t,c,target);
   IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
   IF action='detail' THEN RETURN business.payroll_run_view(r,private_slips,true,review,release); END IF;
 END IF;
 IF action='employee' THEN
   branch:=(input->>'branchId')::uuid; staff:=(input->>'operatorId')::uuid;
   code_value:=upper(input->>'code'); employee_id:=(input->>'id')::uuid; effective_day:=(input->>'effectiveFrom')::date;
   IF (branch IS NOT NULL AND NOT EXISTS(SELECT FROM platform.branches b WHERE (b.tenant_id,b.company_id,b.id)=(t,c,branch) AND b.status='active'))
    OR (staff IS NOT NULL AND NOT EXISTS(SELECT FROM business.calendar_staff(t,c,actor) m WHERE m.id=staff))
   THEN RAISE EXCEPTION 'PAYROLL_STAFF_SCOPE' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT FROM business.payroll_runs WHERE (tenant_id,company_id)=(t,c) AND state='posted'
          AND effective_day<(period_start+interval '1 month')::date)
    THEN RAISE EXCEPTION 'PAYROLL_CLOSED_HISTORY' USING ERRCODE='23514'; END IF;
   IF employee_id IS NULL THEN
     IF expected<>0 THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
     employee_id:=accounting.journal_uuid_v7(); current_version:=0;
     INSERT INTO business.payroll_employees VALUES(employee_id,t,c,code_value);
   ELSE
     SELECT v.version,v.effective_from INTO current_version,date_value FROM business.payroll_employee_versions v
          JOIN business.payroll_employees e ON (e.tenant_id,e.company_id,e.id)=(t,c,v.employee_id)
     WHERE (v.tenant_id,v.company_id,v.employee_id,e.code)=(t,c,employee_id,code_value) ORDER BY v.version DESC LIMIT 1;
     IF NOT FOUND OR current_version IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
     IF effective_day<date_value OR (effective_day<>date_value AND extract(day FROM effective_day)<>1)
     THEN RAISE EXCEPTION 'PAYROLL_EFFECTIVE_DATE' USING ERRCODE='23514'; END IF;
   END IF;
   INSERT INTO business.payroll_employee_versions(tenant_id,company_id,employee_id,version,effective_from,start_date,end_date,name,
     branch_id,operator_id,profile,basic,allowance,commission_rate,prepared_by)
   VALUES(t,c,employee_id,current_version+1,effective_day,(input->>'startDate')::date,(input->>'endDate')::date,input->>'name',
     branch,staff,input->>'profile',(input->>'basic')::numeric,(input->>'allowance')::numeric,(input->>'commissionRate')::numeric,actor);
   result:=jsonb_build_object('id',employee_id,'version',current_version+1);
 ELSIF action IN ('policy','policy-approve') THEN
   SELECT * INTO p FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) ORDER BY version DESC LIMIT 1;
   IF coalesce(p.version,0) IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
   IF action='policy' THEN
     effective_day:=(input->>'effectiveFrom')::date;
     IF extract(day FROM effective_day)<>1 OR EXISTS(SELECT FROM business.payroll_runs WHERE (tenant_id,company_id)=(t,c)
      AND state='posted' AND effective_day<=period_start) THEN RAISE EXCEPTION 'PAYROLL_EFFECTIVE_DATE' USING ERRCODE='23514'; END IF;
     PERFORM business.payroll_validate_policy(country,input->'accounts',input->'profiles');
     INSERT INTO business.payroll_policies(tenant_id,company_id,version,effective_from,country,accounts,profiles,prepared_by)
       VALUES(t,c,expected+1,effective_day,country,input->'accounts',input->'profiles',actor);
     result:=jsonb_build_object('version',expected+1,'state','draft');
   ELSE
     IF p.status IS DISTINCT FROM 'draft' OR p.prepared_by=actor THEN RAISE EXCEPTION 'PAYROLL_SEPARATION_REQUIRED' USING ERRCODE='42501'; END IF;
     IF EXISTS(SELECT FROM business.payroll_runs WHERE (tenant_id,company_id)=(t,c)
         AND state='posted' AND p.effective_from<=period_start)
     THEN RAISE EXCEPTION 'PAYROLL_CLOSED_HISTORY' USING ERRCODE='23514'; END IF;
     PERFORM business.payroll_validate_policy(country,p.accounts,p.profiles);
     UPDATE business.payroll_policies SET status='approved',approved_by=actor,approved_at=clock_timestamp(),
         professional_reference=input->>'professionalReference' WHERE (tenant_id,company_id,version)=(t,c,p.version);
     result:=jsonb_build_object('version',p.version,'state','approved');
   END IF;
 ELSIF action='submit' THEN
   first_day:=(input->>'period'||'-01')::date; date_value:=(input->>'accountingDate')::date;
   IF date_value<(first_day+interval '1 month - 1 day')::date OR date_value>company_day
     THEN RAISE EXCEPTION 'PAYROLL_PERIOD_DATE' USING ERRCODE='23514'; END IF;
   SELECT * INTO p FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c) AND status='approved' AND effective_from<=first_day
      ORDER BY effective_from DESC,version DESC LIMIT 1;
   IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_POLICY_REQUIRED' USING ERRCODE='23514'; END IF;
   PERFORM business.payroll_validate_policy(country,p.accounts,p.profiles);
   payload:=business.payroll_snapshot(t,c,first_day,p.version,input->'adjustments');
   INSERT INTO business.payroll_runs(id,tenant_id,company_id,period_start,accounting_date,policy_version,prepared_by,prepared_subject,snapshot,adjustments,digest)
     VALUES(accounting.journal_uuid_v7(),t,c,first_day,date_value,p.version,actor,subject,payload,input->'adjustments',
       accounting.journal_effect_digest(jsonb_build_array(first_day,date_value,p.version,payload))) RETURNING * INTO r;
   result:=jsonb_build_object('id',r.id,'state',r.state);
 ELSIF action='review' THEN
   IF r.state<>'pending' OR r.digest IS DISTINCT FROM input->>'digest' THEN RAISE EXCEPTION 'PAYROLL_CONFLICT' USING ERRCODE='23505'; END IF;
   IF r.prepared_by=actor THEN RAISE EXCEPTION 'PAYROLL_SEPARATION_REQUIRED' USING ERRCODE='42501'; END IF;
   IF input->>'decision'='reject' THEN
     UPDATE business.payroll_runs SET state='rejected',reason=input->>'reason' WHERE (tenant_id,company_id,id)=(t,c,r.id) RETURNING * INTO r;
   ELSE
     SELECT version INTO profile_version FROM business.payroll_policies WHERE (tenant_id,company_id)=(t,c)
       AND status='approved' AND effective_from<=r.period_start ORDER BY effective_from DESC,version DESC LIMIT 1;
     IF profile_version IS DISTINCT FROM r.policy_version OR
       business.payroll_snapshot(t,c,r.period_start,r.policy_version,r.adjustments) IS DISTINCT FROM r.snapshot
     THEN RAISE EXCEPTION 'PAYROLL_RUN_CHANGED' USING ERRCODE='23505'; END IF;
     UPDATE business.payroll_runs SET approved_by=actor,approved_subject=subject WHERE (tenant_id,company_id,id)=(t,c,r.id) RETURNING * INTO r;
     journal:=business.payroll_post(r,s,subject,correlation,input->>'reason');
     UPDATE business.payroll_runs SET state='posted',journal_id=journal WHERE (tenant_id,company_id,id)=(t,c,r.id) RETURNING * INTO r;
   END IF;
   result:=jsonb_build_object('id',r.id,'state',r.state,'journalId',r.journal_id);
 ELSE
   IF r.state<>'posted' OR actor IN (r.prepared_by,r.approved_by) THEN RAISE EXCEPTION 'PAYROLL_SEPARATION_REQUIRED' USING ERRCODE='42501'; END IF;
   code_value:=input->>'code'; date_value:=(input->>'date')::date;
   SELECT (v->>'amount')::numeric INTO total_due FROM jsonb_array_elements(r.snapshot->'dues') v WHERE v->>'code'=code_value;
   IF total_due IS NULL OR total_due IS DISTINCT FROM (input->>'amount')::numeric
    OR date_value<r.accounting_date OR date_value>company_day
   THEN RAISE EXCEPTION 'PAYROLL_SETTLEMENT_EVIDENCE' USING ERRCODE='23514'; END IF;
   INSERT INTO business.payroll_settlements(id,tenant_id,company_id,run_id,code,amount,paid_on,reference,released_by)
     VALUES(accounting.journal_uuid_v7(),t,c,r.id,code_value,total_due,date_value,upper(input->>'reference'),actor) RETURNING * INTO s;
   journal:=business.payroll_post(r,s,subject,correlation,input->>'backdateReason');
   UPDATE business.payroll_settlements SET journal_id=journal WHERE (tenant_id,company_id,id)=(t,c,s.id);
   result:=jsonb_build_object('id',r.id,'journalId',journal,'settlementId',s.id);
 END IF;
 INSERT INTO business.payroll_actions(tenant_id,company_id,actor_id,operation_id,action,digest,result,correlation_id)
 VALUES(t,c,actor,op,action,fingerprint,result,correlation);
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION business.payroll_country(uuid,uuid), business.payroll_validate_policy(text,jsonb,jsonb),
 business.payroll_commission(uuid,uuid,uuid,date,date,uuid), business.payroll_calculate_rule(jsonb,jsonb,jsonb),
 business.payroll_snapshot(uuid,uuid,date,int,jsonb), business.payroll_journal_command(business.payroll_runs,business.payroll_settlements,text),
 business.payroll_assert_actor(uuid,uuid,uuid,text,jsonb), business.payroll_assert_receipt(jsonb,accounting.posting_authorizations),
 business.payroll_post(business.payroll_runs,business.payroll_settlements,text,text,text),
 business.payroll_run_view(business.payroll_runs,boolean,boolean,boolean,boolean), business.payroll_access(text,text,text,text,uuid,jsonb)
 FROM PUBLIC,erp_app_runtime;
GRANT EXECUTE ON FUNCTION business.payroll_access(text,text,text,text,uuid,jsonb) TO erp_app_runtime;

COMMIT;


