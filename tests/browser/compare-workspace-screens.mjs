import assert from 'node:assert/strict';
const log = (message) => process.stdout.write(message + '\n');
const unique = (items) => [...new Set(items)];
function difference(left, right) {
  const remaining = right.slice();
  return left.filter((key) => {
    const i = remaining.indexOf(key);
    if (i < 0) return true;
    remaining.splice(i, 1);
    return false;
  });
}

// Inspect structure and constraints only. Never collect field values or send commands.
export function scan(main, target) {
  const text = (el) => {
    if (!el) return '';
    const clone = el.cloneNode(true);
    for (const c of clone.querySelectorAll('select,input,textarea,button,option,svg,small'))
      c.remove();
    return clone.textContent.trim();
  };
  const clean = (s) =>
    s
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b(MYR|BDT)\b/g, 'CUR')
      .replace(/Dhaka time|Malaysia time/g, 'local time')
      .replace(/MyInvois|Bangladesh Tax & VAT|Tax & VAT|\bVAT\b/g, 'local tax')
      .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b(,?)/g, '$2 $1$3')
      .replace(/([a-z]), (\d{4})\b/g, '$1 $2')
      .replace(/^((1211|1212|2111) · )Test · /, '$1')
      .slice(0, 100);
  const controls = [],
    dataControls = [];
  // Stored rows and events differ between companies. Audit list controls separately
  // from the create forms, without serialising staff, appointment or account names.
  for (const el of main.querySelectorAll(
    'input:not([type=hidden]),select,textarea,button,a[href],summary,[role=button]',
  )) {
    if (
      target === '/calendar' &&
      el.closest(
        '.calendar-chip,.calendar-day-events,.calendar-day-count,.calendar-agenda-entry,.calendar-more',
      )
    ) {
      dataControls.push('calendar entry');
      continue;
    }
    if (
      el.closest('tbody tr') &&
      [
        '/master-entry/account',
        '/master-entry/agent',
        '/master-entry/customer',
        '/master-entry/source',
        '/settings/staff',
      ].includes(target.split('#')[0]) &&
      (target.startsWith('/master-entry/') || el.closest('#staff'))
    ) {
      dataControls.push(el.tagName);
      continue;
    }
    if (
      target === '/user-access/roles' &&
      el.matches('summary') &&
      /\d+ permissions/.test(text(el))
    ) {
      dataControls.push('role');
      continue;
    }
    if (target === '/settings/myinvois' && el.closest('#myinvois,.bd-vat')) {
      dataControls.push('tax');
      continue;
    }
    const taxLink =
      target === '/settings' &&
      el.matches('a[href$="/settings/myinvois"],a[href$="/settings/bd-vat"]');
    const name =
      (taxLink && 'Local tax settings') ||
      el.getAttribute('aria-label') ||
      text(el.labels?.[0]) ||
      el.title ||
      (el.matches('button,a,summary,[role=button]') ? text(el) : '') ||
      el.name ||
      el.placeholder ||
      '';
    const type = el.tagName.toLowerCase();
    const attrs = [
      'type',
      'role',
      'required',
      'aria-required',
      'readonly',
      'inputmode',
      'minlength',
      'maxlength',
      'pattern',
      'multiple',
      'step',
      'min',
      'max',
    ]
      .filter((key) => el.hasAttribute(key))
      .map((key) => key + '=' + el.getAttribute(key));
    const disabled = el.matches(':disabled,[aria-disabled=true]');
    const visible = el.getClientRects().length > 0;
    controls.push(
      [type, clean(name), ...attrs, disabled ? 'disabled' : '', visible ? '' : 'hidden']
        .filter(Boolean)
        .join(' '),
    );
  }
  const failed = main.innerText.match(
    /Service unavailable|Too many requests|Request could not be completed|Access restricted|Something went wrong|Application error|This page could not be found|Reload to check posting|Opening page/i,
  );
  return {
    controls,
    dataControls,
    error: failed?.[0],
    heading: !!main.querySelector('h1,h2,h3'),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  };
}

async function inspect(ctx, target, create) {
  const { bd, root, nav, page, origin } = ctx;
  const suffix = bd && target === '/settings/myinvois' ? '/settings/bd-vat' : target;
  const dest = root + (suffix === '/' ? '' : suffix);
  const url = origin + dest;
  const route = new URL(url);
  const issues = [];
  const pending = [];
  const response = (res) => {
    if (res.status() >= 400) issues.push('HTTP ' + res.status());
    if (!res.request().headers()['next-action']) return;
    pending.push(
      res
        .text()
        .then((body) => {
          const problem = body.match(/"ok":false,"status":(\d+),"code":"([A-Z_]+)"/);
          if (problem) issues.push(problem[1] + ' ' + problem[2]);
        })
        .catch(() => {}),
    );
  };
  page.on('response', response);
  try {
    if (create) await nav.getByRole('button', { name: 'Create', exact: true }).click();
    if (page.url() !== url || create) {
      const selector = create
        ? 'a[aria-label^="Create ·"][href="' + dest + '"]'
        : 'a[href="' + dest + '"]' + (route.hash ? ',a[href="' + route.hash + '"]' : '');
      const link = nav.locator(selector).first();
      const group = link.locator('xpath=ancestor::details[1]');
      if ((await group.count()) && !(await group.evaluate((el) => el.open)))
        await group.locator('summary').click();
      await link.click({ timeout: 5000 });
      await page.waitForURL(url, { timeout: 5500 });
    }
    await page.waitForTimeout(1950);
    const main = page.locator('main').first();
    await main.waitFor();
    await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
    // Insights and the receipt register finish independently of the workspace shell.
    if (target === '/' || target === '/ticket-dashboard') {
      await main.getByRole('button', { name: 'Weekly', exact: true }).waitFor({ timeout: 12000 });
    }
    if (target === '/ticketing') {
      await main.getByLabel('Receipts per page').waitFor({ timeout: 12000 });
    }
    if (route.hash && !(await main.locator(route.hash).count())) issues.push('missing anchor');
    const result = await main.evaluate(scan, target);
    if (target === '/settings' || target.startsWith('/settings/')) {
      const active = nav.locator('details a[aria-current="page"]');
      if ((await active.count()) !== 1 || (await active.first().getAttribute('href')) !== dest)
        issues.push('Incorrect active Settings page');
      const sections = await main
        .locator(
          '#settings-overview,#sign-in,#client-demo,#staff,#approval-rules,' +
            '#refund-rules,#refund-posting-policy,#myinvois,.bd-vat,#bsplink,#sabre',
        )
        .evaluateAll((items) =>
          items.map((item) => (item.matches('.bd-vat') ? 'bd-vat' : item.id)),
        );
      const expected = suffix === '/settings' ? 'settings-overview' : suffix.split('/')[2];
      if (sections.join(',') !== (expected === 'currencies' ? '' : expected))
        issues.push('Unexpected Settings sections ' + sections.join(','));
      if ((await main.locator('h1').count()) !== 1) issues.push('Missing unique Settings title');
      if (expected === 'bd-vat') {
        const sheets = main.getByRole('navigation', { name: 'Tax worksheets' });
        if ((await sheets.getByRole('button').count()) !== 8) issues.push('Missing VAT worksheets');
      } else if (expected === 'myinvois') {
        await main.getByLabel('MyInvois environment').waitFor({ timeout: 4000 });
      } else if (expected === 'settings-overview') {
        const tax = bd ? 'bd-vat' : 'myinvois';
        for (const slug of ['bsplink', 'sign-in', tax]) {
          if (!(await main.locator('a[href="' + root + '/settings/' + slug + '"]').count()))
            issues.push('Missing overview link ' + slug);
        }
      }
    }
    if (target === '/settings/sign-in') {
      const mode = main.locator('#sign-in section[aria-label="Workspace authenticator"] select');
      if ((await mode.inputValue({ timeout: 3500 })) !== 'off') issues.push('Test mode not Off');
      await main
        .getByText('Password-only access is active', { exact: true })
        .waitFor({ timeout: 3500 });
    }
    if (
      target === '/user-access/history' &&
      (await main.getByRole('button', { name: 'Verify to view activity log' }).count())
    )
      issues.push('Extra history challenge');
    if (
      create &&
      [
        '/contra-vouchers/new',
        '/payment-vouchers/new',
        '/receive-vouchers/new',
        '/journals/new',
        '/hotel-invoices/new',
        '/incentive-invoices/new',
        '/ticketing/new-receipt',
        '/payment-vouchers/supplier-new',
      ].includes(target)
    ) {
      const submit = main.getByRole('button', { name: /^Save & Post/ }).first();
      if (!(await submit.isVisible()) || !(await submit.isEnabled()))
        issues.push('Direct posting not offered');
    }
    if (target === '/ticketing/new-sale') {
      const source = main.getByRole('combobox', { name: 'Source', exact: true });
      await source.click({ timeout: 4000 });
      const testSource = page.getByRole('option', { name: /Dhaka ticket source/i });
      if (bd) await testSource.first().waitFor({ timeout: 4000 });
      await page.keyboard.press('Escape');
      if (
        !(await main.getByRole('combobox', { name: 'Receiving account', exact: true }).isEnabled())
      )
        issues.push('Receiving account unavailable');
    }
    const open = {
      '/master-entry/account': 'New account',
      '/master-entry/agent': 'Add agent',
      '/master-entry/customer': 'New customer',
      '/master-entry/carrier': 'Add carrier',
      '/master-entry/sector': 'Add sector',
      '/master-entry/route': 'Add route',
      '/master-entry/source': 'Add source',
      '/master-entry/hotel': 'Add hotel',
      '/master-entry/fiscal-year': 'New fiscal year',
      '/payroll/employees': 'Add employee',
      '/user-access/roles': 'New role',
      '/ticketing': 'More filters',
    }[target];
    if (open) {
      await main.getByRole('button', { name: open, exact: true }).click({ timeout: 4000 });
      await page.waitForTimeout(1000);
      const after = await main.evaluate(scan, target);
      if (after.error) issues.push(after.error);
      if (JSON.stringify(result.controls) === JSON.stringify(after.controls))
        issues.push('editor did not open');
      result.controls.push('OPEN ' + open, ...after.controls);
      if (['/master-entry/agent', '/master-entry/customer'].includes(target)) {
        await main
          .getByRole('button', { name: 'Save changes', exact: true })
          .waitFor({ timeout: 4000 });
        if (await main.getByRole('button', { name: 'Verify to save', exact: true }).count())
          issues.push('Extra directory challenge');
      }
    }
    await Promise.all(pending);
    if (result.error) issues.push(result.error);
    if (result.overflow > 1) issues.push('horizontal overflow');
    if (!result.controls.length && !result.heading) issues.push('empty page');
    return { controls: result.controls, rows: result.dataControls.length, issues: unique(issues) };
  } catch (e) {
    await page.keyboard.press('Escape').catch(() => {});
    return {
      controls: [],
      issues: [...issues, e.name + ' ' + e.message.split('\n')[0].slice(0, 70)],
    };
  } finally {
    page.off('response', response);
  }
}

export async function compareScreens(contexts, menu, only) {
  const failures = [];
  for (const ctx of contexts)
    ctx.page.on('pageerror', (e) => failures.push((ctx.bd ? 'BD' : 'MY') + ' browser ' + e.name));
  let checked = 0;
  for (const [create, paths] of [
    [false, menu.pages],
    [true, menu.create],
  ]) {
    for (const path of paths) {
      if (only.length && !only.includes(path)) continue;
      const label = (create ? 'Create ' : '') + path;
      const [my, bd] = await Promise.all(contexts.map((ctx) => inspect(ctx, path, create)));
      const notes = [];
      // Only the offline BSP provider controls can differ here.
      for (const [local, which] of [
        [my, 'MY'],
        [bd, 'BD'],
      ]) {
        if (local.rows) notes.push(which + ' row/local tax controls ' + local.rows);
        local.controls = local.controls.flatMap((control) => {
          if (path === '/settings/bsplink') {
            if (
              which === 'BD' &&
              /^(input Authentication secret reference|input Enable retrieval|select Parser version)/.test(
                control,
              )
            ) {
              notes.push('offline BSP');
              return [control.replace(' readonly=', '').replace(' disabled', '')];
            }
          }
          return [control];
        });
      }
      const missing = difference(my.controls, bd.controls);
      const extra = difference(bd.controls, my.controls);
      const ordered = JSON.stringify(my.controls) === JSON.stringify(bd.controls);
      const actions = unique(
        my.controls.filter((c) =>
          /^button (Save|Submit|Post|Check posting|Verify|Create draft)/i.test(c),
        ),
      );
      log(
        label +
          ' ' +
          my.controls.length +
          '/' +
          bd.controls.length +
          ' ' +
          (ordered ? 'same' : 'DIFF') +
          ' ' +
          actions.join(', ') +
          ' ' +
          unique(notes).join(', '),
      );
      if (my.issues.length || bd.issues.length) {
        log(JSON.stringify({ MY: my.issues, BD: bd.issues }));
        failures.push(label + ' page issue');
      }
      if (!ordered) {
        log(JSON.stringify({ missing: missing.slice(0, 8), extra: extra.slice(0, 8) }));
        failures.push(label + ' controls');
      }
      checked++;
    }
  }
  assert.ok(checked > 0);
  if (!only.length) assert.equal(checked, menu.pages.length + menu.create.length);
  log('Compared ' + checked + ' pairs, issues ' + JSON.stringify(failures));
  assert.deepEqual(failures, []);
}
