import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export async function startFinancialControls({
  port,
  key,
  admin,
  tenant,
  company,
  reader,
  restartWeb,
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
      process.stderr.write(
        'Disposable fixture control failed ' + (error.code ?? error.name) + '\n',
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
