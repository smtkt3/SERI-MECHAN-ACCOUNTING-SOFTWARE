BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '30s';

-- Detector definitions are private to the authorized Exception Inbox gateway.
CREATE FUNCTION business.exception_definitions()
RETURNS TABLE (
  rule text, label text, category text, source_module text, department text,
  permissions text[], cross_owner text
)
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  VALUES
    ('bsp-ingestion-quarantined','Quarantined BSP import','integrations','BSP','Reconciliation',ARRAY['airlines.bsp.reconcile'],NULL),
    ('bsp-receiver-paused','Paused BSP receiver','integrations','BSP','Reconciliation',ARRAY['airlines.bsp.reconcile'],NULL),
    ('bsp-sale-variance','BSP sale reconciliation','reconciliations','BSP','Reconciliation',
      ARRAY['airlines.bsp.reconcile','travel.ticketing.read','travel.ticketing.cost','travel.ticketing.supervise_sales'],NULL),
    ('cheque-deposit-due','Received cheque awaiting deposit','cheques','Cheques','Treasury',
      ARRAY['accounting.ledger.read'],'finance.cheque.deposit_company'),
    ('control-mapping-missing','Missing trade control mapping','reconciliations','Trade debt','Finance',
      ARRAY['travel.reporting.read','accounting.ledger.read'],NULL),
    ('control-reconciliation','Trade control reconciliation','reconciliations','Trade debt','Finance',
      ARRAY['travel.reporting.read','accounting.ledger.read'],NULL),
    ('customer-debt-due','Customer amount due','receivables','Ticketing','Collections',ARRAY['travel.reporting.read'],NULL),
    ('iur-verified-unlinked','IUR file awaiting a sale','ticketing','Sabre IUR','Ticketing',ARRAY['travel.ticketing.read'],NULL),
    ('journal-approval','Journal awaiting approval','approvals','Accounting','Finance',ARRAY['accounting.ledger.read','accounting.journal.approve'],NULL),
    ('journal-posting-recovery','Journal posting needs confirmation','recovery','Accounting','Finance',
      ARRAY['accounting.ledger.read','accounting.journal.post'],NULL),
    ('journal-rejected','Journal returned for correction','approvals','Accounting','Finance',ARRAY['accounting.ledger.read'],NULL),
    ('receipt-draft-stale','Receipt draft needs follow-up','receivables','Ticketing','Collections',
      ARRAY['travel.ticketing.read'],NULL),
    ('refund-draft','Refund draft awaiting completion','ticketing','Ticket refund','Ticketing',
      ARRAY['travel.ticketing.read','travel.ticketing.cost'],NULL),
    ('sabre-processing-failed','Sabre ENS processing failed','integrations','Sabre ENS','Ticketing',
      ARRAY['travel.ticketing.read'],NULL),
    ('sabre-verified-unlinked','Verified Sabre ticket awaiting a sale','ticketing','Sabre ENS','Ticketing',
      ARRAY['travel.ticketing.read'],NULL),
    ('supplier-draft-review','Supplier work awaiting review','payables','Ticketing','Payables',
      ARRAY['travel.ticketing.read','travel.ticketing.cost'],NULL),
    ('supplier-debt-due','Supplier amount due','payables','Ticketing','Payables',ARRAY['travel.reporting.read'],NULL),
    ('ticket-approval','Ticketing document awaiting approval','approvals','Ticketing','Ticketing',
      ARRAY['travel.ticketing.read','travel.ticketing.approve','travel.ticketing.cost'],'travel.ticketing.approve'),
    ('ticket-withdrawn','Ticketing document returned to draft','ticketing','Ticketing','Ticketing',ARRAY['travel.ticketing.read'],NULL)
$$;

CREATE FUNCTION business.exception_provider_subject_scope(subject text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  cfg jsonb := coalesce(nullif(current_setting('app.exception_provider_scope',true),'')::jsonb,'{}'::jsonb);
  sabre jsonb := cfg->'sabre';
  iur jsonb := cfg->'iur';
BEGIN
  IF sabre->>'companyId' IS DISTINCT FROM c::text
    OR lower(subject) IS DISTINCT FROM sabre->>'ensAssignedSubject'
    OR sabre->>'ensSubscriptionId' IS NULL
    OR (sabre->>'branchId' IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(platform.resolve_user_memberships('supabase',subject)->'branchMemberships') b
      WHERE (b->>'tenantId',b->>'companyId',b->>'branchId',b->>'branchStatus',b->>'membershipStatus')
        = (t::text,c::text,sabre->>'branchId','active','active')
    ))
  THEN
    sabre := NULL;
  END IF;
  IF (iur->>'tenantId',iur->>'companyId',iur->>'actorSubject') IS DISTINCT FROM (t::text,c::text,subject) THEN
    iur := NULL;
  END IF;
  RETURN jsonb_build_object('sabre',sabre,'iur',iur);
END $$;

CREATE FUNCTION business.exception_ens_bound(e integration.sabre_ens_events, provider jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT (e.connection_id::text,e.subscription_id::text,e.environment,btrim(e.pcc))
    = (provider->>'connectionId',provider->>'ensSubscriptionId',provider->>'environment',provider->>'pcc')
    AND e.branch_id::text IS NOT DISTINCT FROM provider->>'branchId'
$$;

CREATE FUNCTION business.exception_sale_is_posted(t uuid,c uuid,id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM travel.ticket_documents d
    WHERE (d.tenant_id,d.company_id,d.id,d.kind,d.status) = (t,c,id,'sale','posted'))
$$;

CREATE FUNCTION business.exception_ens_sale_linked(item integration.sabre_observations)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH issued AS MATERIALIZED (
    SELECT d->>'number' AS number,(d->>'issueDate')::date AS issued_on,d->>'issuingPcc' AS pcc
    FROM jsonb_array_elements(item.booking->'documents') d
    WHERE (d->>'kind',d->>'event',d->>'issuingPcc')=('TICKET','issued',btrim(item.pcc))
      AND d->>'issueDate' IS NOT NULL
  ), linked AS MATERIALIZED (SELECT integration.sabre_linked_sale(item) AS sale_id)
  SELECT business.exception_sale_is_posted(item.tenant_id,item.company_id,l.sale_id)
    AND EXISTS (SELECT 1 FROM issued)
    AND NOT EXISTS (
      SELECT 1 FROM issued i WHERE NOT EXISTS (
        SELECT 1 FROM integration.sabre_sale_claims claim
        WHERE (claim.tenant_id,claim.company_id,claim.sale_id,claim.number,claim.issued_on,claim.issuing_pcc)
          =(item.tenant_id,item.company_id,l.sale_id,i.number,i.issued_on,i.pcc)
      )
    )
  FROM linked l
$$;

CREATE FUNCTION business.exception_source_visible_bound(subject text, rule text, source_id text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog AS $$
DECLARE
  t uuid := platform.current_tenant_id();
  c uuid := platform.current_company_id();
  actor uuid := platform.current_actor_id();
  source_uuid uuid;
  provider jsonb;
BEGIN
  IF NOT accounting.journal_company_scope(t,c) OR actor IS NULL OR subject IS NULL THEN
    RETURN false;
  END IF;
  -- The gateway separately checks the definitions' permissions and stored owner boundary.
  IF rule IN ('control-mapping-missing','bsp-sale-variance') THEN
    RETURN true;
  END IF;
  IF NOT pg_input_is_valid(source_id,'uuid') THEN RETURN false; END IF;
  source_uuid := source_id::uuid;
  CASE rule
    WHEN 'ticket-approval' THEN
      RETURN EXISTS (SELECT 1 FROM travel.ticket_documents d
        WHERE (d.tenant_id,d.company_id,d.id) = (t,c,source_uuid)
          AND travel.ticket_visible(d,subject,NULL,true,NULL));
    WHEN 'ticket-withdrawn','receipt-draft-stale','supplier-draft-review' THEN
      RETURN EXISTS (SELECT 1 FROM travel.ticket_documents d
        WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by) = (t,c,source_uuid,actor));
    WHEN 'journal-approval','journal-posting-recovery','journal-rejected' THEN
      RETURN accounting.journal_workflow_visible(source_uuid,subject);
    WHEN 'sabre-verified-unlinked','sabre-processing-failed' THEN
      provider := business.exception_provider_subject_scope(subject)->'sabre';
      RETURN EXISTS (SELECT 1 FROM integration.sabre_ens_events e
        WHERE (e.tenant_id,e.company_id,e.id) = (t,c,source_uuid)
          AND business.exception_ens_bound(e,provider));
    WHEN 'iur-verified-unlinked' THEN
      provider := business.exception_provider_subject_scope(subject)->'iur';
      RETURN EXISTS (SELECT 1 FROM integration.sabre_iur_files f
        WHERE (f.tenant_id,f.company_id,f.id,f.environment,btrim(f.pcc))
          = (t,c,source_uuid,provider->>'environment',provider->>'pcc')
        AND (f.sale_id IS NULL OR EXISTS (SELECT 1 FROM travel.ticket_documents d
          WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by)=(t,c,f.sale_id,actor))));
    ELSE
      RETURN rule IN ('customer-debt-due','supplier-debt-due','control-reconciliation',
        'refund-draft','cheque-deposit-due',
        'bsp-receiver-paused','bsp-ingestion-quarantined');
  END CASE;
END $$;

REVOKE ALL ON FUNCTION business.exception_definitions(),
  business.exception_provider_subject_scope(text),business.exception_ens_bound(integration.sabre_ens_events,jsonb),
  business.exception_sale_is_posted(uuid,uuid,uuid),business.exception_ens_sale_linked(integration.sabre_observations),
  business.exception_source_visible_bound(text,text,text)
FROM PUBLIC,erp_app_runtime;


-- The persisted BSP desk currently accepts the synthetic-v1 grammar only.
-- Reuse its exact posted sale evidence (ticket occurrence, issuer, document and cost).
CREATE FUNCTION business.exception_bsp_sale_facts(subject text,t uuid,c uuid,requested_source text,after_event text)
RETURNS TABLE (
  source_id text,revision text,title text,recommendation text,severity text,
  difference text,currency text,expected text,observed text,condition text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH heads AS MATERIALIZED (
    SELECT DISTINCT ON (r.cycle,r.document)
      r.id,r.at,r.statement,f.config->>'source' AS source
    FROM integration.bsp_feeds f
    JOIN integration.bsp_revisions r ON (r.tenant_id,r.company_id)=(f.tenant_id,f.company_id)
    WHERE (f.tenant_id,f.company_id)=(t,c)
    ORDER BY r.cycle,r.document,r.number DESC
  ), events AS MATERIALIZED (
    SELECT h.id,h.at,h.source,h.statement->>'periodFrom' AS since,h.statement->>'periodTo' AS until,
      encode(sha256(convert_to(row->>'event','UTF8')),'hex') AS source_id,row
    FROM heads h
    CROSS JOIN LATERAL jsonb_array_elements(h.statement->'rows') row
    WHERE h.statement->>'format'='synthetic-v1'
      AND h.statement->>'periodFrom' <= h.statement->>'periodTo'
      AND (h.statement->>'periodTo')::date-(h.statement->>'periodFrom')::date <=365
      AND (h.statement->>'count')::integer=jsonb_array_length(h.statement->'rows')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(h.statement->'rows') item
        WHERE item->>'date' NOT BETWEEN h.statement->>'periodFrom' AND h.statement->>'periodTo')
      AND (SELECT count(DISTINCT item->>'event') FROM jsonb_array_elements(h.statement->'rows') item)
        = jsonb_array_length(h.statement->'rows')
      AND (SELECT jsonb_object_agg(totals.currency,to_jsonb(totals.amount))
        FROM (SELECT item->>'currency' AS currency,sum((item->>'amount')::numeric) AS amount
          FROM jsonb_array_elements(h.statement->'rows') item GROUP BY item->>'currency') totals)
        = (SELECT jsonb_object_agg(currency,to_jsonb(amount::numeric))
          FROM jsonb_each_text(h.statement->'totals') declared(currency,amount))
      AND row->>'kind'='sale' AND row->>'coupon'='ALL'
  ), relevant_heads AS (
    SELECT DISTINCT e.id FROM events e
    WHERE (requested_source IS NULL OR e.source_id=requested_source)
      AND (after_event IS NULL OR e.source_id COLLATE "C" > after_event COLLATE "C")
  ), evidence AS MATERIALIZED (
    SELECT e.*,
      count(candidate.id) AS candidates,
      CASE WHEN count(candidate.id)=1 THEN min(candidate.id::text) END AS occurrence_id,
      CASE WHEN count(candidate.id)=1 THEN min(candidate.cost) END AS book,
      CASE WHEN count(candidate.id)=1 THEN min(candidate.currency) END AS book_currency,
      CASE WHEN count(candidate.id)=1 THEN min(candidate.accounting_date) END AS booked_on
    FROM events e JOIN relevant_heads h ON h.id=e.id
    LEFT JOIN LATERAL (
      SELECT o.id,d.accounting_date,d.currency,
        (r.draft->'lines'->(o.line_number-1)->>'cost')::numeric(20,4) AS cost
      FROM travel.issued_ticket_occurrences o
      JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.revision,d.kind,d.status)
        =(t,c,o.document_id,o.revision,'sale','posted')
      JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(t,c,o.document_id,o.revision)
      WHERE (o.tenant_id,o.company_id,o.ticket_number,o.issuer)=(t,c,e.row->>'ticket',e.row->>'issuer')
        AND d.accounting_date BETWEEN e.since::date AND e.until::date
        AND (d.id::text=e.row->>'document' OR d.document_number=e.row->>'document')
        AND (e.source IS NULL OR e.source=coalesce('master:'||(r.draft->>'sourceId'),'legacy:'||(r.draft->>'purchaseSource')))
    ) candidate ON true
    GROUP BY e.id,e.at,e.source,e.since,e.until,e.source_id,e.row
  ), counted AS (
    SELECT m.*,count(*) OVER (PARTITION BY m.id,m.occurrence_id) AS claims FROM evidence m
  ), classified AS (
    SELECT e.*,
      CASE WHEN e.candidates=0 THEN 'unmatched' WHEN e.candidates>1 THEN 'ambiguous'
        WHEN e.claims>1 THEN 'source-coverage-conflict'
        WHEN e.book_currency IS DISTINCT FROM e.row->>'currency' THEN 'currency-difference'
        WHEN e.booked_on IS DISTINCT FROM (e.row->>'date')::date THEN 'date-difference'
        WHEN e.book IS DISTINCT FROM (e.row->>'amount')::numeric THEN 'amount-difference'
        ELSE 'matched' END AS outcome,
      CASE WHEN e.candidates=1 AND e.claims=1 AND e.book_currency=e.row->>'currency'
        THEN ((e.row->>'amount')::numeric-e.book)::text END AS difference
    FROM counted e
  ), current_events AS (
    -- Identical cross-statement overlap is allowed by ingestion. Retain one case per event.
    -- Any outstanding coverage conflict takes precedence over an otherwise matched copy.
    SELECT DISTINCT ON (m.source_id)
      m.source_id,m.id,m.row,m.outcome,m.difference,m.book
    FROM classified m
    ORDER BY m.source_id,(m.outcome<>'matched') DESC,m.at DESC,m.id DESC
  )
  SELECT e.source_id,e.id::text||':'||md5(concat_ws(':',e.outcome,e.difference,e.book)),
    CASE e.outcome
      WHEN 'unmatched' THEN 'BSP sale without a comparable posted ticket'
      WHEN 'ambiguous' THEN 'Multiple posted ticket matches for BSP sale'
      WHEN 'source-coverage-conflict' THEN 'BSP rows claim the same posted ticket'
      WHEN 'currency-difference' THEN 'BSP sale currency differs from booked currency'
      WHEN 'date-difference' THEN 'BSP sale date differs from booked date'
      WHEN 'amount-difference' THEN 'BSP sale amount differs from booked cost'
      ELSE 'BSP sale matches posted ticket'
    END,
    'Compare the current billing revision with the posted ticket on the BSP evidence desk.',
    'high',e.difference,CASE WHEN e.difference IS NOT NULL THEN e.row->>'currency' END,
    CASE WHEN e.difference IS NOT NULL THEN e.book::text END,
    CASE WHEN e.difference IS NOT NULL THEN e.row->>'amount' END,
    CASE WHEN e.outcome='matched' THEN 'cleared' ELSE 'active' END
  FROM current_events e
  WHERE accounting.journal_company_scope(t,c)
    AND (requested_source IS NULL OR e.source_id=requested_source)
    AND (requested_source IS NOT NULL OR e.outcome<>'matched')
    AND (after_event IS NULL OR e.source_id COLLATE "C" > after_event COLLATE "C")
  ORDER BY e.source_id COLLATE "C"
  LIMIT 101
$$;

REVOKE ALL ON FUNCTION business.exception_bsp_sale_facts(text,uuid,uuid,text,text) FROM PUBLIC,erp_app_runtime;

CREATE FUNCTION business.exception_candidates_bound(
  subject text, requested_rule text, requested_source text, after_source text
) RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog AS $$
  WITH scope AS MATERIALIZED (
    SELECT c.tenant_id AS t,c.id AS c,platform.current_actor_id() AS actor,
      (statement_timestamp() AT TIME ZONE c.timezone)::date AS today,c.timezone,btrim(c.base_currency) AS currency,
      business.exception_provider_subject_scope(subject) AS provider
    FROM platform.companies c
    WHERE accounting.journal_company_scope(c.tenant_id,c.id)
      AND platform.current_actor_id() IS NOT NULL AND subject IS NOT NULL
  ), allowed AS MATERIALIZED (
    SELECT d.*,s.*
    FROM scope s CROSS JOIN business.exception_definitions() d
    WHERE (requested_rule IS NULL OR requested_rule=d.rule)
      AND (after_source IS NULL OR d.rule COLLATE "C" >= split_part(after_source,':',1) COLLATE "C")
      AND NOT EXISTS (SELECT 1 FROM unnest(d.permissions) p
        WHERE NOT accounting.workflow_actor_has(s.t,s.c,s.actor,subject,p))
  ), debt AS MATERIALIZED (
    SELECT a.rule,o.id,o.party_id,o.due_date,d.document_number,
      a.currency, a.today, o.amount AS original,
      travel.ticket_remaining(a.t,a.c,o.id,o.amount,a.today) AS balance
    FROM allowed a
    JOIN finance.ticket_open_items o ON (o.tenant_id,o.company_id,o.kind)=(a.t,a.c,
      CASE WHEN a.rule='customer-debt-due' THEN 'receivable' ELSE 'payable' END)
    JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.id,d.status)=(a.t,a.c,o.document_id,'posted')
    WHERE a.rule IN ('customer-debt-due','supplier-debt-due')
      AND (requested_source IS NULL OR requested_source=o.id::text)
      AND (after_source IS NULL OR (a.rule||':'||o.id) COLLATE "C" > after_source COLLATE "C")
      AND (o.accounting_date <= a.today OR requested_source IS NOT NULL)
      AND (o.due_date <= a.today+7 OR requested_source IS NOT NULL)
  ), reconciliation AS MATERIALIZED (
    SELECT s.*,travel.ticket_dashboard(s.t,s.c,s.today,s.today,s.today,true) AS report
    FROM scope s WHERE EXISTS (SELECT 1 FROM allowed a WHERE a.rule IN ('control-mapping-missing','control-reconciliation'))
  ), facts AS (
    SELECT d.rule,d.id::text AS source_id,d.balance::text AS revision,
      (CASE WHEN d.rule='customer-debt-due' THEN 'Customer balance' ELSE 'Supplier balance' END)||
      (CASE WHEN d.due_date<d.today THEN ' overdue' WHEN d.due_date=d.today THEN ' due today' ELSE ' due soon' END) AS title,
      d.document_number AS reference,
      CASE WHEN d.rule='customer-debt-due' THEN 'Review posted receipts and follow up on the outstanding amount.'
        ELSE 'Review posted supplier allocations and confirm settlement arrangements.' END AS recommendation,
      '/ticket-dashboard/'||d.party_id AS href, CASE WHEN d.due_date<=d.today THEN 'high' ELSE 'medium' END AS severity,
      d.balance::text AS amount,d.currency,d.original::text AS expected,(d.original-d.balance)::text AS observed,d.due_date AS due_on,
      NULL::uuid AS owner,
      CASE WHEN d.balance>0 AND d.due_date<=d.today+7 THEN 'active' ELSE 'cleared' END AS condition
    FROM debt d

    UNION ALL
    SELECT a.rule,d.id::text,d.revision::text||':'||d.version,
      CASE a.rule WHEN 'ticket-approval' THEN 'Ticketing document awaiting approval' ELSE 'Ticketing document returned to draft' END,
      coalesce(d.document_number,'Ticketing document'),
      CASE a.rule WHEN 'ticket-approval' THEN 'Review the submitted document in its source workflow.'
        ELSE 'Review the return event and update the draft before resubmitting.' END,
      '/ticketing/'||d.id,CASE a.rule WHEN 'ticket-approval' THEN 'medium' ELSE 'low' END,
      NULL,NULL,NULL,NULL,NULL,d.prepared_by,
      CASE WHEN (a.rule='ticket-approval' AND d.status='submitted')
        OR (a.rule='ticket-withdrawn' AND d.status='draft' AND EXISTS (
          SELECT 1 FROM audit.ticketing_events e
          WHERE (e.tenant_id,e.company_id,e.document_id,e.action)=(a.t,a.c,d.id,'withdraw')
        )) THEN 'active' ELSE 'cleared' END
    FROM allowed a
    JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id)=(a.t,a.c)
    WHERE a.rule IN ('ticket-approval','ticket-withdrawn')
      AND (requested_source IS NULL OR requested_source=d.id::text)
      AND (after_source IS NULL OR (a.rule||':'||d.id) COLLATE "C" > after_source COLLATE "C")
      AND (a.rule<>'ticket-withdrawn' OR d.prepared_by=a.actor)
      AND (requested_source IS NOT NULL OR (a.rule='ticket-approval' AND d.status='submitted')
        OR (a.rule='ticket-withdrawn' AND d.status='draft'))
      AND (a.rule<>'ticket-approval' OR travel.ticket_visible(d,subject,NULL,true,NULL))
      AND (requested_source IS NOT NULL OR a.rule<>'ticket-approval' OR d.prepared_by<>a.actor)

    UNION ALL
    SELECT a.rule,d.id::text,d.revision::text||':'||d.version,
      CASE WHEN d.kind='supplier_correction' THEN 'Supplier correction needs review' ELSE a.label END,
      'Saved ticketing draft',
      CASE WHEN d.kind='receipt' THEN 'Inspect planned allocations and complete the receipt through its normal workflow.'
        ELSE 'Review the original payable or allocation before submitting the draft for approval.' END,
      '/ticketing/'||d.id,'medium',NULL,NULL,NULL,NULL,NULL,d.prepared_by,
      CASE WHEN d.status='draft' AND (d.kind='supplier_correction'
        OR (r.created_at AT TIME ZONE a.timezone)::date <= a.today-7) THEN 'active' ELSE 'cleared' END
    FROM allowed a
    JOIN travel.ticket_documents d ON (d.tenant_id,d.company_id,d.prepared_by)=(a.t,a.c,a.actor)
    JOIN travel.ticket_revisions r ON (r.tenant_id,r.company_id,r.document_id,r.revision)=(a.t,a.c,d.id,d.revision)
    WHERE ((a.rule='receipt-draft-stale' AND d.kind='receipt')
      OR (a.rule='supplier-draft-review' AND d.kind IN ('supplier_payment','supplier_correction')))
      AND (requested_source IS NULL OR requested_source=d.id::text)
      AND (after_source IS NULL OR (a.rule||':'||d.id) COLLATE "C" > after_source COLLATE "C")

    UNION ALL
    SELECT a.rule,w.id::text,w.revision::text||':'||w.version||
      CASE WHEN a.rule='journal-posting-recovery' AND w.status='posting' AND p.expires_at<=statement_timestamp()
        THEN ':authorization-expired' ELSE '' END,a.label,'Journal workflow',
      CASE a.rule WHEN 'journal-approval' THEN 'Review the pending journal and its accounting evidence.'
        WHEN 'journal-rejected' THEN 'Open the journal and review recorded rejection reasons before revising it.'
        ELSE 'Open the journal and reconcile its posting outcome before retrying.' END,
      CASE r.draft->>'voucherKind' WHEN 'contra' THEN '/contra-vouchers/'
        WHEN 'payment' THEN '/payment-vouchers/' WHEN 'receive' THEN '/receive-vouchers/' ELSE '/journals/' END||w.id,
      CASE
        WHEN a.rule='journal-posting-recovery' AND p.expires_at<=statement_timestamp() THEN 'critical'
        WHEN a.rule='journal-posting-recovery' THEN 'high' WHEN a.rule='journal-rejected' THEN 'low' ELSE 'medium' END,
      NULL,NULL,NULL,NULL,NULL,
      CASE a.rule WHEN 'journal-approval' THEN NULL
        WHEN 'journal-posting-recovery' THEN coalesce(p.executor_id,p.prepared_by_id) ELSE r.prepared_by_id END,
      CASE WHEN (a.rule='journal-approval' AND w.status='submitted')
        OR (a.rule='journal-rejected' AND w.status='rejected')
        OR (a.rule='journal-posting-recovery' AND w.status='posting') THEN 'active' ELSE 'cleared' END
    FROM allowed a
    JOIN accounting.journal_workflows w ON (w.tenant_id,w.company_id)=(a.t,a.c)
    JOIN accounting.journal_workflow_revisions r ON (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(a.t,a.c,w.id,w.revision)
    LEFT JOIN accounting.posting_authorizations p ON (p.tenant_id,p.company_id,p.id)=(a.t,a.c,w.authorization_id)
    WHERE a.rule IN ('journal-approval','journal-rejected','journal-posting-recovery')
      AND (requested_source IS NULL OR requested_source=w.id::text)
      AND (after_source IS NULL OR (a.rule||':'||w.id) COLLATE "C" > after_source COLLATE "C")
      AND accounting.journal_workflow_visible(w.id,subject)
      AND (requested_source IS NOT NULL OR a.rule<>'journal-approval' OR r.prepared_by_id<>a.actor)
      AND (a.rule<>'journal-rejected' OR r.prepared_by_id=a.actor)
      AND (a.rule<>'journal-posting-recovery' OR coalesce(p.executor_id,p.prepared_by_id)=a.actor)

    UNION ALL
    SELECT a.rule,latest.refund_id::text,latest.revision::text,a.label,'Refund draft',
      'Review or discard the saved refund draft in the source workflow.',
      '/ticketing/refund-'||latest.refund_id,'low',
      NULL,NULL,NULL,NULL,NULL,first.actor_id,
      CASE WHEN latest.status='draft' THEN 'active' ELSE 'cleared' END
    FROM allowed a
    JOIN travel.ticket_refund_revisions first ON (first.tenant_id,first.company_id,first.revision,first.actor_id)=(a.t,a.c,1,a.actor)
    JOIN LATERAL (
      SELECT r.refund_id,r.revision,r.status FROM travel.ticket_refund_revisions r
      WHERE (r.tenant_id,r.company_id,r.refund_id)=(a.t,a.c,first.refund_id)
      ORDER BY r.revision DESC LIMIT 1
    ) latest ON true
    WHERE a.rule='refund-draft'
      AND (requested_source IS NULL OR requested_source=first.refund_id::text)
      AND (after_source IS NULL OR (a.rule||':'||first.refund_id) COLLATE "C" > after_source COLLATE "C")

    UNION ALL
    SELECT a.rule,e.id::text,coalesce(deposit.id::text,e.id::text),a.label,'Cheque receipt',
      'Confirm custody and record the linked deposit in the cheque register.',
      '/cheque-deposit','medium',e.amount::text,btrim(e.currency),NULL,NULL,e.cheque_date,e.actor_id,
      CASE WHEN deposit.id IS NULL THEN 'active' ELSE 'cleared' END
    FROM allowed a
    JOIN finance.cheque_entries e ON (e.tenant_id,e.company_id,e.kind)=(a.t,a.c,'receive')
    LEFT JOIN finance.cheque_entries deposit ON (deposit.tenant_id,deposit.company_id,deposit.received_cheque_id,deposit.kind)
      =(a.t,a.c,e.id,'deposit')
    WHERE a.rule='cheque-deposit-due' AND (requested_source IS NULL OR requested_source=e.id::text)
      AND (after_source IS NULL OR (a.rule||':'||e.id) COLLATE "C" > after_source COLLATE "C")
      AND (e.actor_id=a.actor OR accounting.workflow_actor_has(a.t,a.c,a.actor,subject,'finance.cheque.deposit_company'))

    UNION ALL
    SELECT a.rule,e.id::text,coalesce(o.id::text,e.id::text)||':'||e.attempts,a.label,'Sabre ENS observation',
      CASE a.rule WHEN 'sabre-processing-failed' THEN 'Review the verified source queue and restore its processing before retrying.'
        ELSE 'Review the confirmed ticket and its sale link before creating or posting a sale.' END,
      '/ticketing/sabre',CASE a.rule WHEN 'sabre-processing-failed' THEN 'high' ELSE 'medium' END,
      NULL,NULL,NULL,NULL,NULL,NULL,
      CASE WHEN (a.rule='sabre-processing-failed' AND e.status='failed') OR
        (a.rule='sabre-verified-unlinked' AND e.status='confirmed' AND e.evidence IS NOT NULL
          AND o.auth_verified AND o.kind='booking' AND NOT business.exception_ens_sale_linked(o))
      THEN 'active'
      WHEN a.rule='sabre-processing-failed' AND e.status='pending' THEN 'unavailable'
      ELSE 'cleared' END
    FROM allowed a
    JOIN integration.sabre_ens_events e ON (e.tenant_id,e.company_id)=(a.t,a.c)
    LEFT JOIN integration.sabre_observations o ON (o.tenant_id,o.company_id,o.id)=(a.t,a.c,e.observation_id)
    WHERE a.rule IN ('sabre-verified-unlinked','sabre-processing-failed')
      AND business.exception_ens_bound(e,a.provider->'sabre')
      AND (requested_source IS NULL OR requested_source=e.id::text)
      AND (after_source IS NULL OR (a.rule||':'||e.id) COLLATE "C" > after_source COLLATE "C")

    UNION ALL
    SELECT a.rule,f.id::text,coalesce(f.sale_id::text,f.id::text),CASE WHEN NOT preparation.eligible THEN 'IUR import needs review'
        WHEN f.sale_id IS NULL AND integration.iur_view(f)->'customer'='null'::jsonb THEN 'IUR sale needs billed-party identification'
        ELSE a.label END,
      'Sabre IUR source',
      CASE WHEN NOT preparation.eligible THEN 'Review the archived IUR warnings and confirm the original source record.'
        WHEN f.sale_id IS NULL THEN 'Review the original ticket and confirm the billed party before preparing a sale.'
        ELSE 'Retrieve the linked sale in ticketing and complete its ordinary approval and posting.' END,
      '/ticketing/iur-'||f.id,'medium',NULL,NULL,NULL,NULL,NULL,NULL,
      CASE WHEN business.exception_sale_is_posted(a.t,a.c,f.sale_id) THEN 'cleared' ELSE 'active' END
    FROM allowed a JOIN integration.sabre_iur_files f ON (f.tenant_id,f.company_id,f.environment,btrim(f.pcc))
      =(a.t,a.c,a.provider#>>'{iur,environment}',a.provider#>>'{iur,pcc}')
    CROSS JOIN LATERAL (SELECT coalesce(f.record->>'transaction'='1'
      AND f.record->>'pcc'=btrim(f.pcc) AND f.record->>'reference' IS NOT NULL
      AND jsonb_array_length(f.record->'tickets') BETWEEN 1 AND 60
      AND (f.record->'warnings')-'customer'='[]'::jsonb,false) AS eligible) preparation
    WHERE a.rule='iur-verified-unlinked'
      AND (f.sale_id IS NULL OR EXISTS (SELECT 1 FROM travel.ticket_documents d
        WHERE (d.tenant_id,d.company_id,d.id,d.prepared_by)=(a.t,a.c,f.sale_id,a.actor)))
      AND (requested_source IS NULL OR requested_source=f.id::text)
      AND (after_source IS NULL OR (a.rule||':'||f.id) COLLATE "C" > after_source COLLATE "C")

    UNION ALL
    SELECT a.rule,rs.id::text,rs.config_version::text||':'||rs.failure_count,a.label,'BSP receiver',
      'Check the source configuration and retry using the authorized receiver controls.',
      '/airline-review','high',NULL,NULL,NULL,NULL,NULL,NULL,
      CASE WHEN rs.pause_reason IS NOT NULL THEN 'active' ELSE 'cleared' END
    FROM allowed a JOIN integration.bsp_receiver_states rs ON (rs.tenant_id,rs.company_id)=(a.t,a.c)
    WHERE a.rule='bsp-receiver-paused'

    UNION ALL
    SELECT a.rule,at.id::text,at.status,a.label,'BSP import attempt',
      'Review accepted report format, revision order and quarantine evidence on the BSP desk.',
      '/airline-review','high',NULL,NULL,NULL,NULL,NULL,NULL,
      CASE at.status WHEN 'quarantined' THEN 'active'
        WHEN 'parsed' THEN 'cleared' WHEN 'duplicate' THEN 'cleared' ELSE 'unavailable' END
    FROM allowed a JOIN integration.bsp_attempts at ON (at.tenant_id,at.company_id)=(a.t,a.c)
    WHERE a.rule='bsp-ingestion-quarantined'
      AND (requested_source IS NULL OR requested_source=at.id::text)
      AND (after_source IS NULL OR (a.rule||':'||at.id) COLLATE "C" > after_source COLLATE "C")

    UNION ALL
    SELECT a.rule,x->>'id',md5(x::text),
      CASE WHEN x->>'side'='conflict' THEN 'Conflicting trade control classification' ELSE 'Trade control reconciliation difference' END,
      x->>'code',
      'Review the booked control balance, ticket allocations and origin of unsupported movements.',
      '/ticket-dashboard','high',x->>'difference',
      CASE WHEN x->>'side'<>'conflict' THEN a.currency END,x->>'ticket',
      CASE WHEN x->>'side'<>'conflict' THEN x->>'closing' END,NULL,NULL,
      CASE WHEN coalesce((x->>'matched')::boolean,false) THEN 'cleared' ELSE 'active' END
    FROM allowed a CROSS JOIN reconciliation r CROSS JOIN LATERAL jsonb_array_elements(r.report->'debtAccounts') x
    WHERE a.rule='control-reconciliation'

    UNION ALL
    SELECT a.rule,'default-trade-controls',r.report->>'missing',a.label,'Default trade controls',
      'Review the effective default receivable, agent receivable and payable mappings in Settings.',
      '/settings','high',NULL,NULL,NULL,NULL,NULL,NULL,
      CASE WHEN r.report->'missing' ? 'receivable or payable controls' THEN 'active' ELSE 'cleared' END
    FROM allowed a CROSS JOIN reconciliation r WHERE a.rule='control-mapping-missing'

    UNION ALL
    SELECT a.rule,m.source_id,m.revision,m.title,'BSP billing evidence',m.recommendation,
      '/airline-review',m.severity,m.difference,m.currency,m.expected,m.observed,NULL,NULL,m.condition
    FROM allowed a
    CROSS JOIN LATERAL business.exception_bsp_sale_facts(subject,a.t,a.c,requested_source,
      CASE WHEN split_part(after_source,':',1)=a.rule THEN split_part(after_source,':',2) END) m
    WHERE a.rule='bsp-sale-variance'
  )
  SELECT jsonb_build_object(
    'rule',f.rule,'category',a.category,'sourceModule',a.source_module,'sourceId',f.source_id,
    'sourceRevision',f.revision,'title',f.title,'reference',f.reference,'department',a.department,
    'recommendation',f.recommendation,'href',f.href,'severity',f.severity,'amount',f.amount,
    'currency',f.currency,'expectedAmount',f.expected,'observedAmount',f.observed,'sourceDueOn',f.due_on,
    'ownerId',f.owner,'sourcePermissions',a.permissions,'crossOwnerPermission',a.cross_owner,'condition',f.condition
  )
  FROM facts f JOIN allowed a ON a.rule=f.rule
  WHERE (requested_source IS NULL OR requested_source=f.source_id)
    AND (requested_source IS NOT NULL OR f.condition='active')
    AND (after_source IS NULL OR (f.rule||':'||f.source_id) COLLATE "C" > after_source COLLATE "C")
  ORDER BY (f.rule||':'||f.source_id) COLLATE "C"
  LIMIT 101
$$;

CREATE FUNCTION business.exception_detector_status_bound(subject text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog AS $$
  WITH scope AS MATERIALIZED (
    SELECT platform.current_tenant_id() AS t,platform.current_company_id() AS c,
      platform.current_actor_id() AS actor,business.exception_provider_subject_scope(subject) AS provider
  ), permitted AS (
    SELECT d.rule,d.label,
      CASE
        WHEN d.rule IN ('sabre-verified-unlinked','sabre-processing-failed') AND s.provider#>>'{sabre,connectionId}' IS NULL
          THEN 'unavailable'
        WHEN d.rule='iur-verified-unlinked' AND s.provider#>>'{iur,pcc}' IS NULL THEN 'unavailable'
        WHEN d.rule IN ('bsp-receiver-paused','bsp-sale-variance','bsp-ingestion-quarantined')
          AND NOT EXISTS (SELECT 1 FROM integration.bsp_feeds f WHERE (f.tenant_id,f.company_id)=(s.t,s.c))
          THEN 'unavailable'
        WHEN marker.available IS FALSE THEN 'unavailable'
        WHEN marker.last_success_at IS NULL THEN 'not_scanned'
        ELSE 'current'
      END AS state,marker.last_success_at
    FROM scope s
    CROSS JOIN business.exception_definitions() d
    LEFT JOIN business.exception_scans marker ON (marker.tenant_id,marker.company_id,marker.actor_id)=(s.t,s.c,s.actor)
    WHERE accounting.journal_company_scope(s.t,s.c) AND s.actor IS NOT NULL AND subject IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM unnest(d.permissions) p
        WHERE NOT accounting.workflow_actor_has(s.t,s.c,s.actor,subject,p))
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',rule,'label',label,'state',state,'lastSuccessAt',last_success_at)
    ORDER BY rule),'[]'::jsonb) FROM permitted
$$;

-- Bind RLS context dynamically like the existing source gateways. These invoker
-- wrappers remain private to the verified company-scoped Exception Inbox gateway.
CREATE FUNCTION business.exception_source_visible(subject text,rule text,source_id text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  previous_gate text := coalesce(current_setting('app.journal_gateway',true),'');
  visible boolean;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  visible := business.exception_source_visible_bound(subject,rule,source_id);
  PERFORM set_config('app.journal_gateway',previous_gate,true);
  RETURN visible;
END $$;

CREATE FUNCTION business.exception_candidates(
  subject text, requested_rule text DEFAULT NULL, requested_source text DEFAULT NULL, after_source text DEFAULT NULL
) RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  previous_gate text := coalesce(current_setting('app.journal_gateway',true),'');
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  RETURN QUERY SELECT business.exception_candidates_bound(subject,requested_rule,requested_source,after_source);
  PERFORM set_config('app.journal_gateway',previous_gate,true);
END $$;

CREATE FUNCTION business.exception_detector_status(subject text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  previous_gate text := coalesce(current_setting('app.journal_gateway',true),'');
  states jsonb;
BEGIN
  PERFORM set_config('app.journal_gateway','on',true);
  states := business.exception_detector_status_bound(subject);
  PERFORM set_config('app.journal_gateway',previous_gate,true);
  RETURN states;
END $$;

REVOKE ALL ON FUNCTION business.exception_candidates_bound(text,text,text,text),business.exception_detector_status_bound(text),
  business.exception_source_visible(text,text,text),business.exception_candidates(text,text,text,text),
  business.exception_detector_status(text)
FROM PUBLIC,erp_app_runtime;
COMMIT;
