-- Run as the installation owner on the two explicitly identified local fixtures only.
-- No updates to policy payloads, supplier records, postings or existing receipts.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='20s';
DO $activate$
DECLARE t uuid; c uuid; profile uuid; v uuid; day date; marker text;
BEGIN
 IF current_user <> 'erp_migrator' THEN RAISE EXCEPTION 'Local installer required'; END IF;
 CASE current_database()
 WHEN 'erp_phase07_browser' THEN
  t:='01937000-0000-7000-8000-000000000001'; c:='01937000-0000-7000-8001-000000000001';
  marker:='DISPOSABLE-BROWSER-FIXTURE';
 WHEN 'seri_bd_development' THEN
  t:='019b4a00-0faa-7000-8000-000000004868'; c:='019b4a00-0faa-7000-8001-000000004868';
  marker:='BD-4868-SYNTHETIC-POSTING';
 ELSE RAISE EXCEPTION 'Not a supported rehearsal database';
 END CASE;
 PERFORM set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',t::text,true),
   set_config('app.current_company_id',c::text,true),set_config('app.journal_gateway','on',true);
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('accounting_calendar:'||t||':'||c,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('accounting_coa:'||t||':'||c,0));
 SELECT (transaction_timestamp() AT TIME ZONE co.timezone)::date INTO STRICT day
 FROM platform.companies co WHERE (co.tenant_id,co.id,co.status)=(t,c,'active') FOR SHARE;
 SELECT id INTO STRICT profile FROM config.company_financial_profiles WHERE (tenant_id,company_id)=(t,c)
 AND professional_approval_status='approved' AND configuration_status='approved' FOR UPDATE;
 SELECT id INTO STRICT v FROM config.accounting_policy_versions
 WHERE (tenant_id,company_id,profile_id,status,professional_approval_ref)=(t,c,profile,'approved',marker)
 AND day BETWEEN effective_from AND coalesce(effective_to,'infinity'::date)
 AND approved_by_user_id<>created_by_user_id AND approved_at IS NOT NULL
 AND policy_payload#>'{ticketDirectSaleV1,enabled}'='true'::jsonb FOR UPDATE;
 INSERT INTO config.local_ticket_source_policies(tenant_id,company_id,policy_id,db_name)
 VALUES(t,c,v,current_database()) ON CONFLICT DO NOTHING;
 IF travel.local_source_links(t,c,v) IS NOT TRUE OR EXISTS (
   SELECT FROM travel.ticket_master_entries s
   WHERE (s.tenant_id,s.company_id,s.kind,s.active)=(t,c,'source',true)
   AND s.details ? 'supplierId' AND travel.supplier_rules(t,c)->s.id::text->>'supplierId'
    IS DISTINCT FROM s.details->>'supplierId'
 ) THEN RAISE EXCEPTION 'Inconsistent local source mapping'; END IF;
END $activate$;
COMMIT;
