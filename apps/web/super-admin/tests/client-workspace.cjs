// Browser-only fixture. Owner choices come from a separate actor in the PostgreSQL test.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const defaults = {
  summary: false,
  csv: false,
  booking: false,
  payment: false,
  referenceLabel: 'Reference',
};
const state = {
  version: 0,
  live: defaults,
  active: true,
  plan: 'Agency',
  currency: 'MYR',
  seats: 10,
  branches: 2,
  sandbox: null,
  support: null,
  connectors: ['booking', 'payment'].map((kind) => ({
    kind,
    configured: false,
    checks: 0,
    uses: 0,
    errors: 0,
    last: 'untested',
  })),
  history: [],
};
function respond(request, tenant) {
  assert.equal(request.id, tenant);
  state.id = tenant;
  const cmd = request.change;
  const now = new Date().toISOString(),
    until = new Date(Date.now() + 900000).toISOString();
  delete state.diagnostics;
  if (cmd.type !== 'read') {
    assert.equal(request.version, state.version);
    state.version++;
    state.history.unshift({
      time: now,
      actor: tenant,
      side: 'operator',
      action: cmd.type,
      detail: 'Synthetic action',
    });
  }
  switch (cmd.type) {
    case 'read':
      break;
    case 'save':
      state.sandbox = {
        id: request.requestId,
        settings: cmd.settings,
        created: now,
        until,
        state: 'draft',
        tested: [],
      };
      break;
    case 'simulate':
      state.sandbox.tested.push(cmd.kind);
      break;
    case 'submit':
      state.sandbox.state = 'review';
      break;
    case 'publish':
      assert.equal(state.sandbox.state, 'approved');
      state.live = state.sandbox.settings;
      state.sandbox = null;
      break;
    case 'suspend':
      state.live[cmd.feature] = false;
      break;
    case 'request':
      state.support = {
        operator: tenant,
        reason: cmd.reason,
        id: request.requestId,
        status: 'pending',
        minutes: cmd.minutes,
        scope: cmd.scope,
        until,
      };
      break;
    case 'inspect':
      state.diagnostics = {
        scope: 'configuration',
        until,
        items: [{ label: 'Active members', value: '4' }],
      };
      break;
    case 'revoke':
      state.support.status = 'revoked';
      break;
    default:
      throw Error(cmd.type);
  }
  return state;
}
async function check({ page, side, button, dialog }) {
  await side('Businesses');
  await page.locator('.org').first().click();
  const click = async (name) => button(name, dialog).click();
  await click('Client workspace');
  await dialog.getByLabel('Usage summary').check();
  await dialog.getByLabel('Download usage CSV').check();
  await dialog.getByLabel('Booking status API').check();
  await dialog.getByLabel('Custom reference label').fill('Flight code');
  await click('Create sandbox');
  assert.equal(await button('Request owner review', dialog).isDisabled(), true);
  const download = page.waitForEvent('download');
  await click('Download developer fixtures');
  const kit = JSON.parse(require('node:fs').readFileSync(await (await download).path(), 'utf8'));
  assert.equal(kit.mode, 'synthetic');
  assert.equal(kit.features.referenceLabel, 'Flight code');
  assert(!JSON.stringify(kit).includes(state.id));
  await click('Run booking example');
  await dialog.getByText(/Flight code · DEMO-B01/).waitFor();
  await click('Request owner review');
  await dialog.getByText(/Waiting for the owner/).waitFor();
  assert.equal(await button('Activate release', dialog).count(), 0);
  state.sandbox.state = 'approved';
  await click('Refresh');
  await click('Activate release');
  await click('Features');
  await dialog.getByText('Live', { exact: true }).first().waitFor();
  await dialog.locator('summary').filter({ hasText: 'Immediate suspension' }).click();
  await click('Suspend Booking status API');
  await dialog.getByText('Off', { exact: true }).nth(1).waitFor();
  await click('APIs');
  await dialog.getByText('Setup needed').first().waitFor();
  assert.equal(await button('Test connection', dialog).first().isDisabled(), true);
  await click('Support');
  await dialog.getByLabel('Reason for access').fill('Review the staff limit');
  await click('Request support access');
  await button('Cancel request', dialog).waitFor();
  assert.equal(await button('View diagnostics', dialog).count(), 0);
  state.support.status = 'active';
  await click('Refresh');
  await click('View diagnostics');
  await dialog.getByText('Active members', { exact: true }).waitFor();
  await click('Revoke access');
  await dialog.getByText('revoked', { exact: true }).waitFor();
  assert.equal(await dialog.getByText('Active members', { exact: true }).count(), 0);
  await click('History');
  await dialog.getByText('inspect · operator').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await click('Features');
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click('Profile');
  await button('Edit subscription', dialog).waitFor();
  process.stdout.write(
    'Business profile, mobile layout, sandbox, reviews, suspension and temporary support passed.\n',
  );
}
module.exports = { respond, check };
