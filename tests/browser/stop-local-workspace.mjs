export default async function stopLocalWorkspace() {
  const key = process.env.ERP_BROWSER_CONTROL_KEY;
  if (!key) throw new Error('Missing local fixture control key');
  const port = parseInt(process.env.ERP_DEMO_PORT ?? '3417', 10) + 1;
  const response = await fetch('http://127.0.0.1:' + String(port) + '/stop-database', {
    method: 'POST',
    headers: { 'x-local-fixture-key': key },
    signal: AbortSignal.timeout(30000),
  });
  if (response.status !== 204)
    throw new Error('Owned PostgreSQL fixture did not acknowledge teardown');
}
