import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export async function startFinancialControls({
  port,
  key,
  admin,
  readTicketWitness,
  tenant,
  company,
  reader,
  reliability,
  exceptionProbe,
  restartWeb,
  stopDatabase,
  auth,
}) {
  if (!key) return null;
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid isolated test control key.');
  const server = createServer((request, response) => {
    void (async () => {
      const given = String(request.headers['x-local-fixture-key'] ?? '');
      if (
        request.method !== 'POST' ||
        given.length !== key.length ||
        !timingSafeEqual(Buffer.from(given), Buffer.from(key))
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      const probe = request.url?.match(
        /^\/exception-probe\/(source|inbox|membership)\/(revoke|restore)$|^\/exception-probe\/(session)\/(expire)$/,
      );
      if (exceptionProbe && probe) {
        await exceptionProbe(probe[1] ?? probe[3], probe[2] ?? probe[4]);
        response.writeHead(204).end();
        return;
      }
      if (reliability && request.url === '/reliability/expire-reader') {
        auth.expireReaderSessions();
        response.writeHead(204).end();
        return;
      }
      const fault = request.url?.match(
        /^\/reliability\/(auth|database|api|pool|report-lock)\/(pause|resume)$/,
      );
      if (reliability && (fault || request.url === '/reliability/observe')) {
        const result = await reliability(fault?.[1] ?? 'observe', fault?.[2]);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
        return;
      }
      if (request.url === '/stop-database') {
        await stopDatabase();
        response.writeHead(204).end();
        return;
      }
      const journal = request.url?.match(/^\/journal-witness\/([a-f0-9-]{36})$/);
      if (journal) {
        const { rows } = await admin.query(
          `SELECT j.id AS "journalId", j.journal_number AS "journalNumber",
                   j.idempotency_key AS "ledgerKey", j.authorization_id AS "authorizationId",
                   e.action, e.operation_id AS "operationId", e.actor_id AS "actorId"
            FROM accounting.journal_entries j
            JOIN audit.journal_workflow_events e
              ON (e.tenant_id,e.company_id,e.workflow_id::text,e.authorization_id) =
                 (j.tenant_id,j.company_id,j.source_document_id,j.authorization_id)
            WHERE (j.tenant_id,j.company_id,j.source_module,j.source_document_id) =
                  ($1,$2,'manual_journal',$3)
              AND e.action IN ('start_post','reconcile')
            ORDER BY e.action`,
          [tenant, company, journal[1]],
        );
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows));
        return;
      }
      const ticket = request.url?.match(/^\/ticket-witness\/([a-f0-9-]{36})$/);
      if (ticket) {
        // Read-only witness for the sale and the receipts allocated to it in this disposable company.
        const result = await readTicketWitness(
          `WITH docs AS (
             SELECT d.* FROM travel.ticket_documents d
             WHERE (d.tenant_id,d.company_id)=($1,$2) AND (d.id=$3 OR d.id IN (
               SELECT document_id FROM finance.ticket_receipt_allocations
               WHERE (tenant_id,company_id,item_id)=($1,$2,$3)))
           ), lines AS (
             SELECT l.*,a.code FROM accounting.journal_lines l JOIN docs d ON d.journal_id=l.journal_id
             JOIN accounting.accounts a ON a.id=l.account_id
           )
           SELECT jsonb_build_object(
             'database',current_database(),'company',$2::uuid,
             'migrationCount',(SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
             'journals',(SELECT jsonb_agg(jsonb_build_object('journal',j.id,'number',j.journal_number,'line',l.id,'account',l.account_id,'code',a.code,
                'date',j.accounting_date,'debit',l.base_debit::text,'credit',l.base_credit::text,'source',j.source_document_id,'kind',j.source_document_type,
                'approval',j.authorization_id,'audit',(SELECT e.id FROM audit.financial_posting_events e WHERE e.journal_id=j.id LIMIT 1),
                'outbox',(SELECT e.id FROM integration.outbox_events e WHERE e.journal_id=j.id LIMIT 1)) ORDER BY j.accounting_date,j.id,l.line_number)
                FROM accounting.journal_entries j JOIN accounting.journal_lines l ON l.journal_id=j.id JOIN accounting.accounts a ON a.id=l.account_id
                WHERE (j.tenant_id,j.company_id)=($1,$2)),
             'items',(SELECT jsonb_agg(jsonb_build_object('id',i.id,'source',i.document_id,'party',i.party_id,'date',i.accounting_date,
                'kind',i.kind,'number',d.document_number,'amount',i.amount::text) ORDER BY i.accounting_date,i.id)
                FROM finance.ticket_open_items i JOIN travel.ticket_documents d ON d.id=i.document_id WHERE (i.tenant_id,i.company_id)=($1,$2)),
             'allocated',(SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day,x.id) FROM (
                SELECT id,item_id AS item,document_id AS source,accounting_date AS day,amount::text AS amount,'collection' AS kind FROM finance.ticket_receipt_allocations WHERE (tenant_id,company_id)=($1,$2)
                UNION ALL SELECT id,item_id,document_id,accounting_date,amount::text,'payment' FROM finance.ticket_supplier_allocations WHERE (tenant_id,company_id)=($1,$2)) x),
             'documents',(SELECT jsonb_agg(jsonb_build_object('number',d.document_number,'id',d.id,
               'journal',d.journal_id,'day',d.accounting_date,'kind',d.kind,'amount',d.amount::text,
               'approved',d.approved_by<>d.prepared_by,'linked',j.source_document_id=d.id::text,
               'audited',EXISTS(SELECT 1 FROM audit.financial_posting_events e WHERE e.journal_id=j.id),
               'outbox',EXISTS(SELECT 1 FROM integration.outbox_events e WHERE e.journal_id=j.id),
               'balanced',(SELECT sum(base_debit)=sum(base_credit) FROM lines WHERE journal_id=j.id))
               ORDER BY d.accounting_date) FROM docs d JOIN accounting.journal_entries j ON j.id=d.journal_id),
             'ledger',(SELECT jsonb_object_agg(code,balance) FROM (SELECT code,sum(base_debit-base_credit)::text balance
               FROM lines GROUP BY code) x),
             'tenders',(SELECT jsonb_agg(jsonb_build_array(p.method,p.amount::text) ORDER BY d.accounting_date,p.line_number)
               FROM finance.ticket_receipt_payments p JOIN docs d ON d.id=p.document_id),
             'allocations',(SELECT jsonb_agg(a.amount::text ORDER BY a.accounting_date)
               FROM finance.ticket_receipt_allocations a WHERE (a.tenant_id,a.company_id,a.item_id)=($1,$2,$3)),
             'payments',(SELECT coalesce(jsonb_agg(jsonb_build_object('itemId',a.item_id,'source',w.id,'number',w.document_number,
               'journal',j.id,'amount',a.amount::text,'date',a.accounting_date,'approved',w.prepared_by<>w.approved_by,
               'linked',w.id::text=j.source_document_id,'audited',EXISTS(SELECT 1 FROM audit.financial_posting_events e WHERE e.journal_id=j.id),
               'outbox',EXISTS(SELECT 1 FROM integration.outbox_events e WHERE e.journal_id=j.id),
               'balanced',(SELECT sum(base_debit)=sum(base_credit) FROM accounting.journal_lines WHERE journal_id=j.id)) ORDER BY a.accounting_date),'[]')
               FROM finance.ticket_supplier_allocations a JOIN finance.ticket_open_items i ON i.id=a.item_id
               JOIN travel.ticket_documents w ON w.id=a.document_id JOIN accounting.journal_entries j ON j.id=w.journal_id
               WHERE (i.tenant_id,i.company_id,i.document_id)=($1,$2,$3)),
             'corrections',(SELECT coalesce(jsonb_agg(jsonb_build_object('number',d.document_number,'document',d.id,'journal',d.journal_id,
               'originalPayment',p.id,'originalNumber',p.document_number,'originalJournal',p.journal_id,'originalAllocation',a.id,
               'allocation',x.id,'item',i.id,'face',i.amount::text,'originalAmount',a.amount::text,'amount',x.amount::text,'date',x.accounting_date,
               'approved',d.approved_by<>d.prepared_by,'linked',j.source_document_id=d.id::text AND d.original_payment_id=p.id,
               'audited',EXISTS(SELECT 1 FROM audit.financial_posting_events e WHERE e.journal_id=j.id),
               'outbox',EXISTS(SELECT 1 FROM integration.outbox_events e WHERE e.journal_id=j.id),
               'lines',(SELECT jsonb_agg(jsonb_build_object('code',coa.code,'debit',l.base_debit::text,'credit',l.base_credit::text) ORDER BY l.line_number)
                FROM accounting.journal_lines l JOIN accounting.accounts coa ON coa.id=l.account_id WHERE l.journal_id=j.id)) ORDER BY d.id),'[]'::jsonb)
               FROM finance.ticket_supplier_corrections x JOIN finance.ticket_supplier_allocations a ON a.id=x.allocation_id
               JOIN finance.ticket_open_items i ON i.id=a.item_id JOIN travel.ticket_documents d ON d.id=x.document_id
               JOIN travel.ticket_documents p ON p.id=a.document_id JOIN accounting.journal_entries j ON j.id=d.journal_id
               WHERE (i.tenant_id,i.company_id,i.document_id)=($1,$2,$3)),
             'cutoffs',(SELECT jsonb_agg(jsonb_build_object('date',day,'ledger',balances) ORDER BY day)
               FROM (SELECT day,jsonb_object_agg(code,amount) balances FROM
                 (SELECT dates.day,a.code,sum(l.base_debit-l.base_credit)::text amount
                  FROM travel.ticket_documents sale CROSS JOIN LATERAL generate_series(sale.accounting_date+2,sale.accounting_date+CASE WHEN EXISTS (SELECT 1 FROM finance.ticket_supplier_corrections c WHERE (c.tenant_id,c.company_id)=(sale.tenant_id,sale.company_id)) THEN 7 ELSE 5 END,interval '1 day') dates(day)
                  JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id)=($1,$2) AND j.accounting_date<=dates.day::date
                  JOIN accounting.journal_lines l ON l.journal_id=j.id JOIN accounting.accounts a ON a.id=l.account_id
                  WHERE (sale.tenant_id,sale.company_id,sale.id)=($1,$2,$3) GROUP BY dates.day,a.code) amounts GROUP BY day) per_day),
             'book',(SELECT jsonb_object_agg(code,net) FROM (SELECT a.code,sum(l.base_debit-l.base_credit)::text net
               FROM accounting.journal_lines l JOIN accounting.accounts a ON a.id=l.account_id WHERE (l.tenant_id,l.company_id)=($1,$2) GROUP BY a.code) entries),
             'openItems',(SELECT jsonb_object_agg(kind,amount::text) FROM finance.ticket_open_items
               WHERE (tenant_id,company_id,document_id)=($1,$2,$3)),
             'tickets',(SELECT count(*) FROM travel.issued_ticket_occurrences WHERE (tenant_id,company_id,document_id)=($1,$2,$3))
           ) AS evidence`,
          [tenant, company, ticket[1]],
        );
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(result.rows[0].evidence));
        return;
      }
      if (request.url === '/restart-web') {
        await restartWeb();
        response.writeHead(204).end();
        return;
      }
      const hold = request.url?.match(/^\/auth-hold\/(refresh|verify)$/);
      if (hold) {
        response.writeHead(auth.hold(hold[1]) ? 204 : 409).end();
        return;
      }
      if (request.url === '/auth-pending') {
        response.writeHead(auth.pending() ? 204 : 409).end();
        return;
      }
      if (request.url === '/auth-release') {
        auth.release();
        response.writeHead(204).end();
        return;
      }
      if (request.url === '/revoke-ledger-reader') {
        const changed = await admin.query(
          `UPDATE platform.role_assignments SET status='revoked',revoked_at=now(),revoked_by_user_id=$1
            WHERE (tenant_id,company_id,user_id)=($2,$3,$1)
              AND role_id IN (SELECT id FROM platform.roles WHERE code='external_auditor') AND status='active'`,
          [reader, tenant, company],
        );
        response.writeHead(changed.rowCount === 1 ? 204 : 409);
        response.end();
        return;
      }
      const expiry = request.url?.match(/^\/expire-receipt\/([a-f0-9-]{36})$/);
      if (expiry) {
        const client = await admin.connect();
        try {
          await client.query('BEGIN');
          // Advance an actually issued local receipt past its validity window without a 24-hour test wait.
          await client.query("SET LOCAL session_replication_role='replica'");
          const changed = await client.query(
            `UPDATE accounting.posting_authorizations a SET
            approved_at=statement_timestamp()-interval '25 hours',expires_at=statement_timestamp()-interval '1 hour'
            FROM accounting.journal_workflows w WHERE (w.tenant_id,w.company_id,w.id)=($1,$2,$3)
            AND w.status='approved' AND (a.tenant_id,a.company_id,a.id)=(w.tenant_id,w.company_id,w.authorization_id)`,
            [tenant, company, expiry[1]],
          );
          if (changed.rowCount !== 1) {
            await client.query('ROLLBACK');
            response.writeHead(409);
            response.end();
            return;
          }
          await client.query('COMMIT');
          response.writeHead(204);
          response.end();
          return;
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      }
      response.writeHead(404);
      response.end();
    })().catch((error) => {
      const probe = request.url?.match(
        /^\/exception-probe\/(source|inbox|membership|session)\/(revoke|restore|expire)$/,
      );
      const operation = probe
        ? 'exception probe ' + probe[1] + '/' + probe[2]
        : request.url?.startsWith('/ticket-witness/')
          ? 'ticket witness'
          : 'control';
      const explanation =
        typeof error.message === 'string' &&
        /^(Disposable (?:access binding missing|financial witness unavailable)|Connection terminated(?: unexpectedly| due to connection timeout)?|timeout expired)$/i.test(
          error.message,
        )
          ? ' (' + error.message + ')'
          : '';
      process.stderr.write(
        'Disposable fixture ' +
          operation +
          ' failed ' +
          (error.code ?? error.name) +
          (error.position ? ' at SQL character ' + error.position : '') +
          explanation +
          '\n',
      );
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise((done, reject) => server.listen(port, '127.0.0.1', done).on('error', reject));
  return {
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}
