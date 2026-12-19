BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='90s';

-- Company scope continues to own accounting configuration. An operating
-- branch narrows this scope and cannot grant any additional permission.
CREATE POLICY branch_scope_directory ON platform.branches FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE FUNCTION platform.operating_branch() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  requested uuid:=nullif(current_setting('app.operating_branch',true),'')::uuid;
  allowed uuid[];
BEGIN
  IF platform.current_scope_level()='branch' THEN
    RETURN coalesce(platform.current_branch_id(),'00000000-0000-0000-0000-000000000000'::uuid);
  END IF;
  IF platform.current_scope_level() IS DISTINCT FROM 'company' THEN RETURN NULL; END IF;
  allowed:=platform.staff_branch_ids();
  IF requested IS NOT NULL THEN
    IF (allowed IS NOT NULL AND NOT requested=ANY(allowed)) OR NOT EXISTS (
      SELECT 1 FROM platform.branches b WHERE accounting.journal_company_scope(b.tenant_id,b.company_id)
        AND b.status='active' AND b.id=requested
    ) THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
    RETURN requested;
  END IF;
  IF allowed IS NULL THEN RETURN NULL; END IF;
  RETURN coalesce(allowed[1],'00000000-0000-0000-0000-000000000000'::uuid);
END;
$$;
REVOKE ALL ON FUNCTION platform.operating_branch() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.operating_branch() TO erp_app_runtime;

-- Separate immutable ownership so posted ledger rows and audit records
-- are never edited. A missing association is visible only company-wide.
CREATE TABLE platform.record_branches(
  tenant_id uuid NOT NULL, company_id uuid NOT NULL,
  family text NOT NULL, record_id uuid NOT NULL, branch_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,company_id,family,record_id),
  FOREIGN KEY (tenant_id,company_id,branch_id) REFERENCES platform.branches(tenant_id,company_id,id) ON DELETE RESTRICT
);
CREATE INDEX record_branches_by_branch ON platform.record_branches(tenant_id,company_id,branch_id,family,record_id);
ALTER TABLE platform.record_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.record_branches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform.record_branches FROM PUBLIC,erp_app_runtime;
CREATE POLICY record_owner_read ON platform.record_branches FOR SELECT TO erp_migrator
  USING (accounting.journal_company_scope(tenant_id,company_id));
CREATE POLICY record_owner_insert ON platform.record_branches FOR INSERT TO erp_migrator
  WITH CHECK (accounting.journal_company_scope(tenant_id,company_id));

-- Enumerate legal companies during this transaction only. Existing RLS
-- continues to govern all source reads under the matching company.
CREATE POLICY branch_backfill_companies ON platform.companies FOR SELECT TO erp_migrator USING (true);
DO $backfill$
DECLARE co record;
BEGIN
  FOR co IN SELECT tenant_id,id FROM platform.companies LOOP
    PERFORM set_config('app.current_tenant_id',co.tenant_id::text,true),
      set_config('app.current_company_id',co.id::text,true),
      set_config('app.current_scope_level','company',true),
      set_config('app.journal_gateway','on',true);
    INSERT INTO platform.record_branches
    SELECT co.tenant_id,co.id,a.family,a.record_id,min(b.id::text)::uuid FROM (
      SELECT 'journal' AS family,id AS record_id,branch_id FROM accounting.journal_entries
      UNION ALL SELECT 'journal',journal_id,min(branch_id::text)::uuid FROM accounting.journal_lines
        GROUP BY journal_id HAVING count(DISTINCT branch_id)=1 AND count(*)=count(branch_id)
      UNION ALL SELECT 'ticket',document_id,nullif(draft->>'branchId','')::uuid FROM travel.current_ticket_revisions
      UNION ALL SELECT 'employee',employee_id,min(branch_id::text)::uuid FROM business.payroll_employee_versions
        GROUP BY employee_id HAVING count(DISTINCT branch_id)=1
      UNION ALL SELECT 'exception',id,branch_id FROM business.exception_cases
      UNION ALL SELECT 'observation',id,branch_id FROM integration.sabre_observations
      UNION ALL SELECT 'ens',id,branch_id FROM integration.sabre_ens_events
    ) a JOIN platform.branches b ON (b.tenant_id,b.company_id,b.id)=(co.tenant_id,co.id,a.branch_id)
    GROUP BY a.family,a.record_id HAVING count(DISTINCT b.id)=1;
    INSERT INTO platform.record_branches
      SELECT co.tenant_id,co.id,'ticket',t.id,m.branch_id FROM travel.ticket_documents t
        JOIN platform.record_branches m ON m.family='journal' AND t.journal_id=m.record_id
      UNION ALL SELECT co.tenant_id,co.id,'workflow',w.id,m.branch_id FROM accounting.journal_workflows w
        JOIN platform.record_branches m ON m.family='journal' AND w.posted_journal_id=m.record_id
      ON CONFLICT DO NOTHING;
    INSERT INTO platform.record_branches
      SELECT co.tenant_id,co.id,'ticket',t.id,m.branch_id FROM travel.ticket_documents t
        JOIN platform.record_branches m ON m.family='ticket' AND t.plan_sale_id=m.record_id
      UNION ALL SELECT co.tenant_id,co.id,'refund',r.refund_id,m.branch_id FROM travel.ticket_refund_revisions r
        JOIN platform.record_branches m ON m.family='ticket' AND r.sale_id=m.record_id
      UNION ALL SELECT co.tenant_id,co.id,'party',p.id,min(m.branch_id::text)::uuid
        FROM travel.ticket_parties p JOIN travel.ticket_documents d ON d.customer_id=p.id
        JOIN platform.record_branches m ON m.family='ticket' AND d.id=m.record_id
        WHERE p.kind='direct' GROUP BY p.id HAVING count(DISTINCT m.branch_id)=1
      ON CONFLICT DO NOTHING;
    INSERT INTO platform.record_branches
      SELECT co.tenant_id,co.id,'authorization',j.authorization_id,m.branch_id FROM accounting.journal_entries j
        JOIN platform.record_branches m ON m.family='journal' AND j.id=m.record_id
        WHERE j.authorization_id IS NOT NULL
      UNION ALL SELECT co.tenant_id,co.id,'authorization',w.authorization_id,m.branch_id
        FROM accounting.journal_workflows w JOIN platform.record_branches m ON m.family='workflow' AND w.id=m.record_id
        WHERE w.authorization_id IS NOT NULL
      ON CONFLICT DO NOTHING;
  END LOOP;
END;
$backfill$;
DROP POLICY branch_backfill_companies ON platform.companies;

-- VOLATILE is intentional. RETURNING and subsequent gateway commands must
-- see the ownership written by BEFORE INSERT in this very statement.
CREATE FUNCTION platform.record_in_branch(f text,k uuid,b uuid,shared boolean DEFAULT false) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT b IS NOT DISTINCT FROM platform.operating_branch() AND
    coalesce((SELECT r.branch_id=b FROM platform.record_branches r
      WHERE (r.tenant_id,r.company_id,r.family,r.record_id)=
        (platform.current_tenant_id(),platform.current_company_id(),f,k)),shared)
$$;
REVOKE ALL ON FUNCTION platform.record_in_branch(text,uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.record_in_branch(text,uuid,uuid,boolean) TO erp_app_runtime;
-- Bind new business documents before RETURNING, and carry that binding
-- through revisions, related collections, reversals and journal lines.
CREATE FUNCTION platform.stamp_record_branch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  f text:=TG_ARGV[0]; row_data jsonb:=to_jsonb(NEW);
  k uuid:=(row_data->>TG_ARGV[1])::uuid;
  op uuid:=platform.operating_branch();
  stated uuid:=coalesce((row_data->>'branch_id')::uuid,nullif(row_data#>>'{draft,branchId}','')::uuid);
  linked uuid; existing uuid; target uuid; parent_key uuid; parent_family text;
BEGIN
  IF NOT accounting.journal_company_scope(NEW.tenant_id,NEW.company_id) THEN RETURN NEW; END IF;
  IF f='journal' THEN
    parent_key:=coalesce((row_data->>'reverses_id')::uuid,CASE WHEN pg_input_is_valid(row_data->>'source_document_id','uuid') THEN (row_data->>'source_document_id')::uuid END);
    IF row_data->>'reverses_id' IS NOT NULL THEN parent_family:='journal'; END IF;
  ELSIF f='ticket' THEN
    parent_key:=coalesce((row_data->>'plan_sale_id')::uuid,(row_data->>'original_payment_id')::uuid);
    parent_family:='ticket';
  ELSIF f='refund' THEN
    parent_key:=(row_data->>'sale_id')::uuid; parent_family:='ticket';
  ELSIF f='workflow' THEN
    parent_key:=(row_data->>'original_journal_id')::uuid; parent_family:='journal';
  ELSIF f='calendar' THEN
    parent_key:=(row_data->>'bill_id')::uuid; parent_family:='ticket';
  END IF;
  IF parent_key IS NOT NULL THEN
    SELECT r.branch_id INTO linked FROM platform.record_branches r WHERE
      (r.tenant_id,r.company_id,r.record_id)=(NEW.tenant_id,NEW.company_id,parent_key)
      AND (r.family=parent_family OR (parent_family IS NULL AND r.family IN ('ticket','workflow','service','refund','payroll','invoice','request')))
      LIMIT 1;
  END IF;
  SELECT r.branch_id INTO existing FROM platform.record_branches r
    WHERE (r.tenant_id,r.company_id,r.family,r.record_id)=(NEW.tenant_id,NEW.company_id,f,k);
  target:=coalesce(existing,linked,op,stated);
  IF target IS NULL THEN RETURN NEW; END IF;
  IF f='ticket' AND TG_TABLE_NAME='ticket_revisions' AND row_data#>>'{draft,kind}'='sale' THEN
    -- A walk-in created by a consolidated operator belongs to the
    -- issuing branch. Never adopt an older contact from another branch.
    INSERT INTO platform.record_branches
      SELECT NEW.tenant_id,NEW.company_id,'party',p.id,target
      FROM travel.ticket_parties p
      WHERE p.kind='direct' AND p.id=nullif(row_data#>>'{draft,customerId}','')::uuid AND p.xmin=pg_current_xact_id()::text::xid
      ON CONFLICT DO NOTHING;
  END IF;
  IF (op IS NOT NULL AND target<>op) OR (linked IS NOT NULL AND target<>linked)
     OR (stated IS NOT NULL AND target<>stated) THEN
    RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501';
  END IF;
  IF existing IS NULL THEN
    IF (f='asset' AND (row_data->>'version')::int>1)
       OR (f IN ('invoice','refund','ticket','workflow') AND (row_data->>'revision')::int>1)
       OR (f='employee' AND (row_data->>'version')::int>1) THEN
      IF op IS NOT NULL THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
      RETURN NEW;
    END IF;
    INSERT INTO platform.record_branches VALUES(NEW.tenant_id,NEW.company_id,f,k,target);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION platform.stamp_record_branch() FROM PUBLIC,erp_app_runtime;

DO $scope$
DECLARE item text; parts text[]; rel regclass; f text; k text; mode text; allowed text; writable text;
BEGIN
  FOREACH item IN ARRAY string_to_array(trim($records$accounting.journal_entries journal id
accounting.journal_lines journal journal_id child
audit.financial_posting_events journal journal_id child
accounting.journal_workflows workflow id
accounting.journal_workflow_reviews workflow workflow_id child
accounting.journal_workflow_revisions workflow workflow_id child
audit.journal_workflow_events workflow workflow_id child
accounting.period_close_reviews close id
accounting.posting_authorizations authorization id
assets.asset_register_revisions asset asset_id
business.calendar_entries calendar id
business.calendar_email_deliveries calendar entry_id child
business.exception_cases exception id
business.exception_activity exception case_id child
business.exception_reminders exception case_id child
business.payroll_actions payroll_action operation_id
business.payroll_employees employee id
business.payroll_employee_versions employee employee_id child
business.payroll_runs payroll id
business.payroll_settlements payroll run_id child
finance.agent_advance_drafts advance id
finance.bank_review_revisions bank id
finance.cheque_entries cheque id
finance.payment_approval_requests request id
finance.payment_approval_decisions request request_id child
finance.payment_approval_invoices workflow workflow_id child
finance.service_commands service_command id
finance.service_events service invoice_id child
finance.ticket_open_items ticket document_id child
finance.ticket_receipt_allocations ticket document_id child
finance.ticket_receipt_payments ticket document_id child
finance.ticket_supplier_allocations ticket document_id child
finance.ticket_supplier_corrections ticket document_id child
integration.bsp_attempts bsp_attempt id
integration.bsp_decisions bsp revision_id child
integration.bsp_revisions bsp id
integration.payment_approval_emails request request_id child
integration.sabre_ens_events ens id
integration.sabre_iur_files iur id
integration.sabre_observations observation id
integration.sabre_sale_claims observation observation_id child
travel.commercial_voucher_revisions invoice document_id
travel.issued_ticket_occurrences ticket document_id child
travel.party_profiles party party_id profile
travel.receipt_edits ticket document_id child
travel.service_invoices service id
travel.service_revisions service invoice_id child
travel.ticket_change_drafts ticket sale_id child
travel.ticket_documents ticket id
travel.ticket_parties party id party
travel.ticket_master_entries master id master
travel.ticket_master_changes master entry_id detail
travel.ticket_refund_revisions refund refund_id
travel.ticket_revisions ticket document_id revision
audit.ticketing_events ticket document_id event$records$),E'\n') LOOP
    parts:=string_to_array(trim(item),' '); rel:=parts[1]::regclass;
    f:=parts[2]; k:=parts[3]; mode:=coalesce(parts[4],'root');
    IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=rel AND relrowsecurity AND relforcerowsecurity) THEN
      RAISE EXCEPTION 'RLS missing on %',rel;
    END IF;
    IF mode IN ('root','party','revision','master') OR rel IN ('business.payroll_employee_versions'::regclass,'accounting.journal_workflow_revisions'::regclass) THEN
      EXECUTE format('CREATE TRIGGER stamp_record_branch BEFORE INSERT ON %s FOR EACH ROW EXECUTE FUNCTION platform.stamp_record_branch(%L,%L)',rel,f,k);
    END IF;
    writable:=format('(SELECT platform.operating_branch()) IS NULL OR platform.record_in_branch(%L,%I,(SELECT platform.operating_branch()))',f,k);
    allowed:=writable;
    IF mode='party' THEN
      allowed:='(SELECT platform.operating_branch()) IS NULL OR platform.record_in_branch(''party'',id,(SELECT platform.operating_branch()),kind IN (''agent'',''supplier''))';
    ELSIF mode='master' THEN
      allowed:='(SELECT platform.operating_branch()) IS NULL OR platform.record_in_branch(''master'',id,(SELECT platform.operating_branch()),true)';
    ELSIF mode='detail' THEN
      allowed:='(SELECT platform.operating_branch()) IS NULL OR EXISTS (SELECT 1 FROM travel.ticket_master_entries e WHERE e.id=entry_id)';
    ELSIF mode='profile' THEN
      allowed:='(SELECT platform.operating_branch()) IS NULL OR EXISTS (SELECT 1 FROM travel.ticket_parties p WHERE p.id=party_id)';
    ELSIF mode='event' THEN
      allowed:=allowed||' OR platform.record_in_branch(''party'',party_id,(SELECT platform.operating_branch()))';
      writable:='true';
    END IF;
    EXECUTE format('CREATE POLICY operating_branch ON %s AS RESTRICTIVE FOR ALL TO erp_migrator,erp_app_runtime USING (%s) WITH CHECK (%s)',rel,allowed,writable);
  END LOOP;
END;
$scope$;
-- Supersede the temporary receipt-only restrictions. The underlying source
-- rows are now restricted for every document type before aggregation.
DO $gateways$
DECLARE definition text; revised text; head text; tail text; item text;
BEGIN
  FOR item,head,tail IN VALUES
    ('travel.ticketing_read(text,text,text,uuid,jsonb)','IF view_name=''lookups'' AND platform.staff_branch_ids() IS NOT NULL THEN','RETURN result;'),
    ('travel.ticketing_write(text,text,text,text,uuid,jsonb)','IF platform.staff_branch_ids() IS NOT NULL AND action_name IN (''create'',''revise'',''correct-receipt'') THEN','SELECT * INTO prior FROM audit.ticketing_events')
  LOOP
    definition:=pg_get_functiondef(item::regprocedure);
    IF strpos(definition,head)=0 OR strpos(substr(definition,strpos(definition,head)),tail)=0 THEN
      RAISE EXCEPTION 'Gateway marker missing %',item;
    END IF;
    revised:=split_part(definition,head,1)||
      CASE WHEN item LIKE '%read%' THEN $read$
        IF view_name='lookups' AND platform.operating_branch() IS NOT NULL THEN
          result:=result||jsonb_build_object('branches',coalesce((SELECT jsonb_agg(b)
            FROM jsonb_array_elements(result->'branches') b WHERE b->>'id'=platform.operating_branch()::text),'[]'::jsonb));
        END IF;
      $read$ ELSE $write$
        IF platform.operating_branch() IS NOT NULL AND input#>>'{draft,kind}'='sale'
           AND input#>>'{draft,branchId}' IS DISTINCT FROM platform.operating_branch()::text
        THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
      $write$ END ||
      substr(definition,strpos(definition,head)-1+strpos(substr(definition,strpos(definition,head)),tail));
    EXECUTE revised;
  END LOOP;
  definition:=pg_get_functiondef('travel.cash_customer_matches(text,text,text,text)'::regprocedure);
  revised:=replace(definition,' AND travel.staff_customer_allowed(p.id,platform.staff_branch_ids())','');
  IF revised=definition THEN RAISE EXCEPTION 'Unexpected customer gateway'; END IF;
  EXECUTE revised;
END;
$gateways$;

CREATE OR REPLACE FUNCTION travel.ticket_visible(d travel.ticket_documents, subject text, supervise boolean, approve boolean, post boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT accounting.journal_company_scope(d.tenant_id,d.company_id)
    AND (
    d.prepared_by=platform.current_actor_id()
    OR (d.kind='sale' AND coalesce(supervise,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.supervise_sales')))
    OR (d.kind='supplier_payment' AND d.status='posted'
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.correct')
      AND accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.pay_company_items'))
    OR ((d.status='submitted' OR d.approved_by=platform.current_actor_id())
      AND coalesce(approve,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.approve')))
    OR (d.executor_id=platform.current_actor_id() AND d.status IN ('approved','posted')
      AND coalesce(post,accounting.workflow_actor_has(d.tenant_id,d.company_id,platform.current_actor_id(),subject,'travel.ticketing.post'))))
$$;


-- The existing section gateway returns a key only for a row visible
-- through the policies above, including child vouchers and statements.
DO $keys$
DECLARE d text; revised text;
BEGIN
  d:=pg_get_functiondef('platform.section_record_keys(text,uuid[])'::regprocedure);
  revised:=replace(d,',false,false',',false,platform.operating_branch() IS NOT NULL');
  revised:=replace(revised,'e.assignee_id=u,false','e.assignee_id=u,platform.operating_branch() IS NOT NULL');
  revised:=regexp_replace(revised,'d.executor_id=u,EXISTS [(].*?FROM travel.ticket_documents d JOIN','d.executor_id=u,platform.operating_branch() IS NOT NULL FROM travel.ticket_documents d JOIN');
  IF revised=d OR strpos(revised,'platform.branch_memberships')<>0 THEN RAISE EXCEPTION 'Unexpected section gateway'; END IF;
  EXECUTE revised;
END;
$keys$;

-- Limit branch staff directories, independently of the rights needed to
-- administer memberships. Never use these lists for identity resolution.
CREATE FUNCTION platform.branch_colleagues() RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b uuid:=platform.operating_branch(); old_value text:=current_setting('app.internal_privileged_tenant_id',true);
BEGIN
  IF b IS NULL OR NOT accounting.journal_company_scope(platform.current_tenant_id(),platform.current_company_id()) THEN RETURN; END IF;
  PERFORM set_config('app.internal_privileged_tenant_id',platform.current_tenant_id()::text,true);
  RETURN QUERY SELECT m.user_id FROM platform.branch_memberships m
    WHERE (m.tenant_id,m.company_id,m.branch_id,m.status)=(platform.current_tenant_id(),platform.current_company_id(),b,'active')
    UNION SELECT platform.current_actor_id();
  PERFORM set_config('app.internal_privileged_tenant_id',coalesce(old_value,''),true);
END;
$$;
REVOKE ALL ON FUNCTION platform.branch_colleagues() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.branch_colleagues() TO erp_app_runtime;

DO $staff$
DECLARE d text; revised text;
BEGIN
  d:=pg_get_functiondef('business.calendar_staff(uuid,uuid,uuid)'::regprocedure);
  revised:=replace(d,'WHERE (cm.tenant_id,cm.company_id,cm.status)','WHERE (platform.operating_branch() IS NULL OR cm.user_id IN (SELECT platform.branch_colleagues())) AND (cm.tenant_id,cm.company_id,cm.status)');
  IF revised=d THEN RAISE EXCEPTION 'Unexpected calendar directory'; END IF;
  EXECUTE revised;
END;
$staff$;

-- Journal rows keep their existing posting guards. A supplied dimension
-- must match the active report and document scope.
CREATE POLICY line_branch_dimension ON accounting.journal_lines AS RESTRICTIVE
  FOR INSERT TO erp_migrator,erp_app_runtime
  WITH CHECK (branch_id IS NULL OR (SELECT platform.operating_branch()) IS NULL
    OR branch_id=(SELECT platform.operating_branch()));

-- The original gateways perform business validation. Also reject any
-- allocation referencing an item invisible under this branch.
CREATE POLICY receipt_item_scope ON finance.ticket_receipt_allocations AS RESTRICTIVE
  FOR INSERT TO erp_migrator WITH CHECK ((SELECT platform.operating_branch()) IS NULL OR
    EXISTS (SELECT 1 FROM finance.ticket_open_items i WHERE i.id=item_id));
CREATE POLICY supplier_item_scope ON finance.ticket_supplier_allocations AS RESTRICTIVE
  FOR INSERT TO erp_migrator WITH CHECK ((SELECT platform.operating_branch()) IS NULL OR
    EXISTS (SELECT 1 FROM finance.ticket_open_items i WHERE i.id=item_id));
CREATE POLICY branch_security_history ON audit.security_events AS RESTRICTIVE
  FOR SELECT TO erp_app_runtime USING ((SELECT platform.operating_branch()) IS NULL OR
    branch_id=(SELECT platform.operating_branch()));
CREATE POLICY branch_configuration_history ON audit.financial_configuration_events AS RESTRICTIVE
  FOR SELECT TO erp_app_runtime USING ((SELECT platform.operating_branch()) IS NULL OR
    actor_user_id=platform.current_actor_id());

-- Restricted indexes support journal drill-down and linked entries.
CREATE INDEX record_branches_parent ON platform.record_branches(tenant_id,company_id,record_id);

COMMIT;
