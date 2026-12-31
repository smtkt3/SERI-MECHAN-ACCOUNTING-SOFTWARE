// Only for a checkout with its matching disconnected database copies. Capture
// browser writes and run the exact form command inside a rolled-back SQL session.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paymentApprovalSaveSchema } from '../../packages/contracts/dist/payment-approvals.js';

export async function previewOwnerSave(page, edition, origin, expect) {
  const tag = edition.toLowerCase();
  assert(['my', 'bd'].includes(tag));
  const id = readFileSync(join(process.env.PAY_QA, tag + '-qa.id'), 'utf8').trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  const template = readFileSync(
    new URL('../integration/company-owner.sql', import.meta.url),
    'utf8',
  );
  const prefix = template.slice(0, template.indexOf('SET LOCAL ROLE erp_app_runtime;'));
  assert(prefix.includes('Isolated company fixture required') && prefix.includes('BEGIN;'));
  const db = tag === 'my' ? 'erp_phase07_browser' : 'seri_bd_development';
  const invoke = (...args) =>
    execFileSync('docker', args, { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(invoke('inspect', '-f', '{{.HostConfig.NetworkMode}}', id), 'none');
  let snapshot;
  let progress = 'waiting for submit';
  let staff;
  const capture = async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const settings = url.pathname === '/api/erp/accounting/payment-approvals/settings';
    if (req.method() === 'GET')
      return settings && snapshot ? route.fulfill({ json: snapshot }) : route.fallback();
    if (req.method() !== 'POST') return route.abort();
    // BD transports both reads and commands as Next server actions. Never
    // forward an action with a command or an unrecognised request envelope.
    const bd = tag === 'bd' && req.headers()['next-action'];
    const path = 'accounting/payment-approvals/settings';
    let payload;
    const respond = () => {
      if (!bd) return route.fulfill({ json: snapshot });
      const build = readFileSync(
        new URL('../../apps/web/bangladesh/.next/BUILD_ID', import.meta.url),
        'utf8',
      ).trim();
      const data = { ok: true, data: snapshot };
      const result = Array.isArray(payload) ? [data] : data;
      return route.fulfill({
        contentType: 'text/x-component',
        body:
          '0:' +
          JSON.stringify({ a: '$@1', f: '', b: build }) +
          '\n1:' +
          JSON.stringify(result) +
          '\n',
      });
    };
    if (bd) {
      const args = JSON.parse(req.postData() ?? 'null');
      if (!Array.isArray(args) || args.length !== 2) return route.abort();
      payload = args[1];
      const items = Array.isArray(payload) ? payload : [payload];
      if (
        items.length &&
        items.every((item) => item?.method === 'GET' && (!item.body || item.body === '$undefined'))
      ) {
        if (snapshot && items.length === 1 && items[0].path === path) return respond();
        return route.fallback();
      }
      if (payload?.method !== 'POST' || payload.path !== path) return route.abort();
    } else if (!settings) return route.abort();
    if (snapshot) return route.abort();
    try {
      progress = 'validating the submitted values';
      const command = paymentApprovalSaveSchema.parse(bd ? payload.body : req.postDataJSON());
      assert.equal(command.action, 'notification_rules');
      assert.equal(command.staffId, staff);
      assert.deepEqual(command.choices.refund, { email: 'instant', inbox: true, minimum: '25.00' });
      const b64 = Buffer.from(JSON.stringify(command)).toString('base64');
      const script =
        prefix +
        "SET LOCAL ROLE erp_app_runtime; SELECT finance.approval_settings(:'sub','aal2',convert_from(decode('" +
        b64 +
        "','base64'),'UTF8')::jsonb);ROLLBACK;";
      progress = 'saving on the isolated database';
      snapshot = JSON.parse(
        execFileSync(
          'docker',
          ['exec', '-i', id, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db],
          { encoding: 'utf8', input: script, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
        ),
      );
      progress = 'checking saved minimum';
      assert.equal(snapshot.offAlerts.matrix[staff ?? 'default'].refund.minimum, '25.00');
      progress = 'refreshing browser after save';
      return respond();
    } catch (error) {
      const reason = String(error.stderr ?? '').match(/ERROR:\s+([A-Z_]{5,})\b/)?.[1];
      process.stderr.write(
        edition + ' failed while ' + progress + ' ' + (reason ?? error.name) + '\n',
      );
      return route.fulfill({ status: 400, json: { title: 'Isolated profile check failed' } });
    }
  };
  await page.route('**/*', capture);
  try {
    await page.getByRole('button', { name: 'Manage rules', exact: true }).click();
    staff = await page.getByLabel('Staff member', { exact: true }).inputValue();
    if (staff === 'default') staff = null;
    await page.getByLabel('Ticket refunds in-app', { exact: true }).check();
    await page.getByLabel('Ticket refunds email frequency').selectOption('instant');
    await page.getByLabel('Ticket refunds notification minimum').fill('25.00');
    await page.getByRole('button', { name: 'Save notifications' }).click();
    await expect(page.getByText('Notification settings saved', { exact: true })).toBeVisible({
      timeout: 45000,
    });
    await expect(page.getByLabel('Ticket refunds email frequency')).toHaveValue('instant');
    assert(snapshot);
    process.stdout.write(edition + ' isolated browser notification save and rollback verified\n');
  } catch (error) {
    process.stderr.write(edition + ' browser stage ' + progress + '\n');
    throw error;
  } finally {
    await page.unroute('**/*', capture);
  }
}
