import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';

const { chromium } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const bd = process.argv[2] === 'BD';
const releaseCheck = process.argv.includes('--release-check');
const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  ignoreHTTPSErrors: !bd,
  viewport: { width: 1440, height: 900 },
});
const page = await context.newPage();
const errors = [];
const responses = new Map();
page.on('response', (response) => {
  if (response.status() >= 400 && response.url().startsWith(origin + '/')) {
    const route = new URL(response.url()).pathname.replace(/[0-9a-f-]{24,}/gi, '[id]');
    process.stdout.write(
      process.argv[2] +
        ' HTTP ' +
        response.status() +
        ' ' +
        response.request().method() +
        ' ' +
        route +
        '\n',
    );
    responses.set(response.status(), (responses.get(response.status()) ?? 0) + 1);
  }
});
page.on('pageerror', (e) => errors.push(e.name + ' ' + e.message.slice(0, 80)));
page.setDefaultTimeout(12000);
const button = (name) => page.getByRole('button', { name, exact: true });
const out = (message) => process.stdout.write(message + '\n');
const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
async function followSidebar(link) {
  if (page.url() === link) return;
  const { pathname, hash } = new URL(link);
  const target = nav
    .locator('a[href="' + pathname + hash + '"]' + (hash ? ',a[href="' + hash + '"]' : ''))
    .first();
  const group = target.locator('xpath=ancestor::details[1]');
  if ((await group.count()) && !(await group.evaluate((element) => element.open))) {
    await group.locator('summary').click();
  }
  await target.click();
  await page.waitForURL(link);
  await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
}
const checkFits = async (width) => {
  await page.setViewportSize({ width, height: 880 });
  await page.waitForTimeout(180);
  const result = await page.evaluate(() => {
    const header = document.querySelector('.topbar');
    const rect = header.getBoundingClientRect();
    return {
      width: innerWidth,
      overflow: Math.max(
        document.documentElement.scrollWidth - innerWidth,
        header.scrollWidth - header.clientWidth,
      ),
      outside: [...header.querySelectorAll('button,select,a')].filter(
        (el) => el.getBoundingClientRect().right > rect.right + 1,
      ).length,
    };
  });
  if (result.overflow > 1 || result.outside)
    errors.push(
      'Header or page overflow at ' +
        new URL(page.url()).pathname.split('/').pop() +
        ' ' +
        JSON.stringify(result),
    );
};
try {
  if (!['BD', 'MY'].includes(process.argv[2])) throw Error('Supply local MY or BD edition');
  await page.goto(origin + '/sign-in', { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.equal(new URL(page.url()).origin, origin);
  await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await page
    .getByLabel('Password', { exact: true })
    .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await button('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
  if (bd) {
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    await page.getByText('BD test company', { exact: true }).waitFor();
    await button('UI walkthrough').waitFor();
  }
  const root = page.url();
  const primary = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--primary'),
  );
  out(process.argv[2] + ' signed in, primary colour ' + primary);
  assert.equal(await page.locator('html').getAttribute('lang'), bd ? 'en-BD' : 'en-MY');
  assert.match(
    await page.getByLabel('Legal company').locator('option:checked').innerText(),
    bd ? /BDT/ : /MYR/,
  );
  if (process.argv.includes('--history-check')) {
    const title =
      'Where is Calendar QA' +
      Date.now().toString(36).replace(/[0-9]/g, 'z') +
      Math.random().toString(36).slice(2, 7).replace(/[0-9]/g, 'w');
    const panel = page.getByRole('region', { name: 'Staff chat' }),
      assistant = panel.getByRole('region', { name: 'Seri AI', exact: true });
    const b = (name) => assistant.getByRole('button', { name, exact: true });
    const open = async () => {
      await page.getByRole('button', { name: /Open staff chat/ }).click();
      await panel.getByRole('button', { name: /^Seri AI/ }).click();
      await b('History').waitFor({ timeout: 30000 });
    };
    const ask = async (q, marker) => {
      await assistant.getByLabel('Ask Seri AI').fill(q);
      const t = Date.now();
      await b('Ask').click();
      await assistant.locator('.sc-answer').getByText(marker).first().waitFor({ timeout: 18000 });
      return Date.now() - t;
    };
    const matching = async (name) => {
      await b('History').click();
      await assistant.getByLabel('Search all chats').fill(name);
      await b('Manage ' + name).waitFor({ timeout: 15000 });
    };
    await open();
    await b('New chat').click();
    await b('Expand chat').click();
    assert.ok((await panel.boundingBox()).width > 630);
    await b('Collapse chat').press('Escape');
    await b('Expand chat').waitFor();

    const time = await ask(title + '?', /Select a date or hour/);
    out('QA app help ' + time);
    await matching(title);
    await b('Manage ' + title).click();
    await b('Rename').click();
    const renamed = 'Review ' + title;
    await assistant.getByLabel('Conversation title').fill(renamed);
    await b('Save title').click();
    await assistant.getByLabel('Search all chats').fill(renamed);
    await b('Manage ' + renamed).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
    await open();
    await matching(renamed);
    await assistant.getByText(renamed, { exact: true }).click();
    await assistant
      .locator('[data-seri-history]')
      .getByText(title + '?', { exact: false })
      .first()
      .waitFor();
    out(process.argv[2] + ' history survived reload');
    const t = await ask("TODAY'S CASH SELL", /Cash customer sales/);
    out(process.argv[2] + ' cash sales ' + t + 'ms');
    await ask('and yesterday?', /Cash customer sales/);
    await ask("Why can't I save?", /No visible field|highlighted fields/);
    await page.setViewportSize({ width: 375, height: 742 });
    await b('Expand chat').click();
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 376 && box.y >= 0);
    assert.ok(await assistant.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await matching(renamed);
    await b('Manage ' + renamed).click();
    await b('Delete').click();
    await b('Confirm delete').click();
    await b('Manage ' + renamed).waitFor({ state: 'detached' });
    await b('History').click();
    await b('History').click();
    await assistant.getByLabel('Search all chats').fill(renamed);
    await assistant.getByText('No matching chats').waitFor();
    out(process.argv[2] + ' resume, follow-up, form help, mobile width and delete passed');
  } else {
    if (process.argv.includes('--chat-check')) {
      const launcher = page.getByRole('button', { name: /Open staff chat/ });
      await launcher.waitFor();
      assert.equal(await launcher.count(), 1);
      assert.equal(await nav.locator('a[href$="/chat"]').count(), 0);
      assert.equal(
        await nav.getByRole('button', { name: /staff chat/i, includeHidden: true }).count(),
        0,
      );
      assert.ok(
        await launcher.evaluate((button) => {
          const header = button.closest('.topbar')?.getBoundingClientRect();
          const bounds = button.getBoundingClientRect();
          return (
            header &&
            bounds.top >= header.top &&
            bounds.bottom <= header.bottom &&
            bounds.right <= header.right
          );
        }),
        'Staff chat must be inside the top bar, clear of workspace controls',
      );
      await launcher.click();
      const panel = page.getByRole('region', { name: 'Staff chat' });
      await panel.getByText(/^\d+ online$/).waitFor({ timeout: 30000 });
      assert.equal(page.url(), root, 'Opening Staff Chat must keep the current workspace page');
      const staff = panel.locator('.sc-list button');
      const people = await staff.count();
      assert.ok(people > 0, 'Expected test staff directory');
      out(process.argv[2] + ' Chat connected · ' + people + ' conversations available');
      await panel.getByRole('searchbox').fill('no such test staff 00000');
      await panel.getByText('No matching staff.').waitFor();
      await panel.getByRole('searchbox').fill('');
      if (process.env.CHAT_VISUAL)
        await panel.screenshot({ path: process.env.CHAT_VISUAL + '.png' });
      await panel.getByRole('button', { name: /^Groups/ }).click();
      await panel.getByPlaceholder('Search groups').waitFor();
      if (process.argv.includes('--support-check')) {
        await panel.getByRole('button', { name: 'Support' }).click();
        await panel.getByRole('button', { name: 'New request' }).click();
        await panel.getByLabel('Subject').fill('Unsent trial');
        await panel.getByLabel('Describe the issue').fill('Do not submit');
        await panel.getByRole('button', { name: 'All requests' }).click();
        await panel.getByRole('button', { name: 'New request' }).waitFor();
        out(process.argv[2] + ' Local queue opened and unsent form discarded');
        await panel.getByRole('button', { name: /^Seri AI/ }).click();
        const assistant = panel.getByRole('region', { name: 'Seri AI' });
        const active = assistant.locator('.sc-answer');
        const submitText = async (text, marker) => {
          await assistant.getByLabel('Ask Seri AI').fill(text);
          const started = Date.now();
          await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
          await active.getByText(marker).first().waitFor({ timeout: 15000 });
          return Date.now() - started;
        };
        const firstTime = await submitText("TODAY'S CASH SELL", /Cash customer sales/);
        out(process.argv[2] + ' first cash sell question ' + firstTime + ' ms');
        assert.match(await active.innerText(), /Posted sales/);
        await active.getByRole('button', { name: 'Payment split today', exact: true }).click();
        await active.getByText('Cash received', { exact: true }).waitFor({ timeout: 20000 });
        await active.getByText('Bank received', { exact: true }).waitFor();
        await assistant
          .locator('[data-seri-history]')
          .getByText('Posted sales', { exact: true })
          .waitFor();
        await panel.getByRole('button', { name: 'Minimize chat' }).click();
        await launcher.click();
        if (!(await assistant.count()))
          await panel.getByRole('button', { name: /^Seri AI/ }).click();
        await assistant
          .locator('[data-seri-history]')
          .getByText('Posted sales', { exact: true })
          .waitFor();
        await assistant.locator('summary').filter({ hasText: 'Conversation ·' }).click();
        await assistant.getByLabel('Find previous messages').fill('cash sell');
        assert.equal(await assistant.locator('[data-seri-history] article').count(), 1);
        await assistant.getByRole('button', { name: 'Clear conversation', exact: true }).click();
        assert.equal(await assistant.locator('[data-seri-history] article').count(), 0);
        out(
          process.argv[2] +
            ' direct sales, tender split, history, minimize, search and clear passed',
        );
        await assistant.getByRole('button', { name: 'Tickets today' }).click();
        await assistant
          .getByText(/Distinct direct customers/)
          .filter({ visible: true })
          .waitFor({ timeout: 30000 });
        assert.equal(await assistant.getByRole('link').count(), 1);
        await assistant.getByText('Recent reports · this session', { exact: true }).click();
        const previous = assistant.locator('details details').filter({ hasText: 'Tickets today' });
        await previous.locator('summary').click();
        const activeAnswer = assistant.locator('.sc-answer');
        const answerBody = await activeAnswer.locator('[data-seri-answer]').innerText();
        assert.match(answerBody, /Distinct direct customers/);
        assert.equal(await activeAnswer.locator('[data-figure]').count(), 4);
        const archivedTitle = await previous.locator('summary').innerText();
        assert.equal(archivedTitle, 'Tickets today');
        assert.ok(answerBody.startsWith(archivedTitle));
        assert.equal(
          await previous.locator('[data-seri-answer]').innerText(),
          answerBody.slice(archivedTitle.length).trimStart(),
        );
        await activeAnswer.getByRole('button', { name: 'What changed this month?' }).waitFor();
        await activeAnswer.getByRole('link', { name: /Sales report/ }).waitFor();
        await assistant.getByText('Recent reports · this session', { exact: true }).click();
        await assistant.getByLabel('Ask Seri AI').fill('আজ কত টিকিট বিক্রি হয়েছে?');
        await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
        await assistant
          .getByText(/সরাসরি গ্রাহক/)
          .filter({ visible: true })
          .waitFor({ timeout: 30000 });
        await assistant.getByRole('button', { name: 'Compare with last month' }).click();
        await assistant
          .getByText(/Gross sales change/)
          .filter({ visible: true })
          .waitFor({ timeout: 30000 });
        assert.equal(await assistant.getByRole('link').count(), 2);
        await assistant.getByRole('button', { name: 'Sales forecast' }).click();
        await assistant
          .getByText(/Estimated month-end|A projection needs|No complete days/)
          .filter({ visible: true })
          .waitFor({ timeout: 30000 });
        await assistant.getByText('Daily gross sales', { exact: true }).click();
        assert.ok((await assistant.locator('[aria-pressed]').count()) > 0);
        await assistant.getByText('Daily gross sales', { exact: true }).click();
        await assistant.getByRole('button', { name: 'Financial overview', exact: true }).click();
        await assistant
          .getByText(/Ticket receivables/)
          .filter({ visible: true })
          .waitFor({ timeout: 30000 });
        await assistant.getByLabel('Ask Seri AI').fill('cash on hand please');
        await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
        await assistant.getByRole('button', { name: 'Cash balance', exact: true }).waitFor();
        if (process.argv.includes('--qwen-check')) {
          const answer = assistant.locator('.sc-answer');
          const model = answer.getByText(/Qwen3 1.7B/);
          // Deterministic cash questions must not wait on Qwen.
          await answer.getByRole('button', { name: 'Cash balance', exact: true }).waitFor();
          assert.equal(await model.count(), 0);
          await assistant.getByRole('button', { name: 'Tickets today', exact: true }).click();
          await answer.getByText(/Distinct direct customers/).waitFor();
          await assistant.getByLabel('Ask Seri AI').fill('And yesterday?');
          await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
          await answer
            .getByText(/Distinct direct customers/)
            .first()
            .waitFor();
          await answer.getByText(/Ticket change/).waitFor();
          assert.equal(await model.count(), 0);
          await assistant.getByLabel('Ask Seri AI').fill('how much cash is available?');
          await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
          await answer.getByRole('button', { name: 'Cash balance', exact: true }).waitFor();
          assert.equal(await model.count(), 0);
          await assistant.getByRole('button', { name: 'Sales investigation', exact: true }).click();
          await answer.getByText(/Average per ticket/).waitFor();
          await assistant.getByRole('button', { name: 'Profit and expenses', exact: true }).click();
          await answer.getByText(/Checked against Trial Balance/).waitFor({ timeout: 20000 });
          if (process.env.CHAT_VISUAL)
            await panel.screenshot({ path: process.env.CHAT_VISUAL + '-profit.png' });
          assert.equal(
            await answer
              .locator('[data-seri-answer]')
              .evaluate((el) => el.scrollWidth - el.clientWidth),
            0,
          );
          assert.ok((await answer.locator('[data-emphasis]').count()) >= 2);
          assert.equal(await assistant.getByRole('link').count(), 2);
          out(
            process.argv[2] +
              ' sales drivers, direct follow-up and Qwen classification and verified profit passed',
          );
          const question = async (text, marker) => {
            await assistant.getByLabel('Ask Seri AI').fill(text);
            await assistant.getByRole('button', { name: 'Ask', exact: true }).click();
            await answer.getByText(marker).first().waitFor({ timeout: 30000 });
          };
          await question('Top routes today', /Top routes by posted ticket sales/);
          await answer.getByRole('button', { name: 'Helpful', exact: true }).click();
          await answer.getByText('Marked helpful for this answer.').waitFor();
          await answer.getByRole('button', { name: 'Refine answer' }).click();
          assert.equal(await assistant.getByLabel('Ask Seri AI').inputValue(), 'Top routes today');
          await question('Show me top agents this month', /Top agents by posted ticket sales/);
          for (const group of ['airlines', 'customers', 'staff']) {
            await question(
              'Top ' + group + ' this month',
              new RegExp('Top ' + group + ' by posted ticket sales'),
            );
          }
          await assistant.getByText('Rankings and receipt review', { exact: true }).click();
          const branches = assistant.getByRole('button', { name: 'Top branches', exact: true });
          if (await branches.isVisible()) {
            await branches.click();
            await answer
              .getByText(/Top branches by posted ticket sales|Select a branch in the workspace/)
              .first()
              .waitFor({ timeout: 30000 });
            out(
              process.argv[2] +
                ' branch ' +
                ((await answer.getByText(/Top branches by posted ticket sales/).count())
                  ? 'ranking verified'
                  : 'selection required'),
            );
          } else out(process.argv[2] + ' branch ranking hidden by workspace');
          await assistant.getByText('Rankings and receipt review', { exact: true }).click();
          await question('Berapa pelanggan hari ini?', /Distinct direct customers/);
          out(process.argv[2] + ' airline, staff, customer and Malay checks passed');
          await question('Receipt review today', /flagged out of/);
          await question(
            'Can we pay suppliers?',
            /Ticket bills due through today|Coverage unavailable|Cash coverage unavailable/,
          );
          await question('What should I focus on today?', /^Daily priorities$/);
          await question('Where is Calendar?', /Select a date or hour/);
          await question('Which route sold most yesterday?', /Top routes by posted ticket sales/);
          await question('How many tikets yday?', /Distinct direct customers/);
          await question('What are we owed?', /Ticket receivables/);
          await question('cash on hand please', /Cash balance/);
          assert.equal(await model.count(), 0);
          // Exercise the classifier and the topic cache with language that needs inference.
          const ambiguous = 'how much have we earned?';
          const askModel = () =>
            question(ambiguous, /Qwen3 1.7B|Local report rules · Qwen (?:unavailable|warming up)/);
          await askModel();
          if (!(await model.count())) {
            await answer.getByText(/Local report rules/).waitFor();
            await page.waitForTimeout(2800);
            await askModel();
          }
          await model.waitFor({ timeout: 5000 });
          await question(ambiguous, /cached topic/);
          await question('Route margins this month', /Gross margin by name/);
          await question('Repeat buyers', /Distinct billed names/);
          // BD uses the workspace's Next server action. MY has a separate URL per operation.
          const refundPath = 'travel/ticketing/refunds/search';
          await Promise.all([
            page.waitForRequest(
              (request) => {
                if (request.method() !== 'POST' || new URL(request.url()).origin !== origin)
                  return false;
                if (!bd) return new URL(request.url()).pathname.endsWith('/' + refundPath);
                if (!request.headers()['next-action']) return false;
                const payload = request.postData() ?? '';
                return (
                  payload.includes('"path":"' + refundPath + '"') &&
                  payload.includes('"method":"POST"')
                );
              },
              { timeout: 30000 },
            ),
            question('Refund trends', /Posted refunds/),
          ]);
          await question('Show unpaid customers', /Direct customers due by/);
          out(process.argv[2] + ' authenticated refund search and customer balances verified');
          await question('Remind me to check sales tomorrow', /Task draft/);
          await answer.getByRole('button', { name: 'Review in Calendar' }).click();
          await panel.getByRole('button', { name: 'Save to Calendar' }).waitFor();
          assert.equal(
            await panel.getByLabel('Title', { exact: true }).inputValue(),
            'check sales',
          );
          await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
          await question('Draft a management summary', /Management summary/);
          await question('How can I create a receipt?', /Use New Receipt/);
          await question('tickets today', /Distinct direct customers/);
          await answer.getByText('Teach this question', { exact: true }).click();
          await answer.getByLabel('Remember this answer').selectOption('Customers today');
          await answer.getByText(/Using your session shortcut/).waitFor();
          await answer
            .locator('[data-seri-answer]')
            .getByText('Customers today', { exact: true })
            .waitFor();
          out(
            process.argv[2] +
              ' margin, retention estimate, refunds, unpaid customers, Calendar cancel, management report, help, local correction passed',
          );
          await question('Clear conversation', /Conversation cleared/);
          assert.equal(
            await assistant.getByText('Recent reports · this session', { exact: true }).count(),
            0,
          );
          await question('balance', /Which balance do you mean/);
          await answer.getByRole('button', { name: 'Receivables', exact: true }).click();
          await answer
            .getByText(/Ticket receivables/)
            .first()
            .waitFor({ timeout: 30000 });
          out(
            process.argv[2] +
              ' rankings, feedback, review, cash, daily priorities, help, typos, receivables and topic cache passed',
          );
        }
        await assistant.getByText('Assistant settings', { exact: true }).click();
        await assistant.getByText(/questions this session/).waitFor();
        await assistant.getByText('Assistant settings', { exact: true }).click();
        await assistant.getByText('Daily schedule').click();
        assert.equal(await assistant.getByRole('checkbox').count(), 2);
        await assistant.getByText('Daily schedule').click();
        await assistant.getByRole('button', { name: /briefing/i }).click();
        await assistant.getByText('EMAIL PREVIEW · LOCAL ONLY').waitFor({ timeout: 30000 });
        await page.setViewportSize({ width: 375, height: 680 });
        const overflow = await assistant.evaluate((el) => el.scrollWidth - el.clientWidth);
        assert.ok(overflow <= 1, 'Assistant horizontal overflow');
        if (process.env.CHAT_VISUAL)
          await panel.screenshot({ path: process.env.CHAT_VISUAL + '-ai.png' });
        assert.equal(
          await assistant
            .locator('.sc-answer [data-seri-answer]')
            .evaluate((el) => el.scrollWidth - el.clientWidth),
          0,
        );
        assert.ok((await assistant.locator('.sc-answer [data-figure]').count()) >= 8);
        await page.setViewportSize({ width: 1400, height: 850 });
        out(
          process.argv[2] +
            ' Seri AI reports, comparison, preview, languages and mobile width passed',
        );
      }
      await panel.getByRole('button', { name: /^Staff/ }).click();
      await staff.first().click();
      const text = panel.getByRole('textbox', { name: 'Message' });
      await text.fill('Local unsent draft');
      await panel.getByRole('button', { name: 'Minimize chat' }).click();
      await launcher.click();
      assert.equal(await text.inputValue(), 'Local unsent draft');
      await text.fill('');
      await page.setViewportSize({ width: 375, height: 680 });
      const bounds = await panel.boundingBox();
      assert.ok(
        bounds &&
          bounds.x >= 0 &&
          bounds.x + bounds.width <= 375 &&
          bounds.y >= 0 &&
          bounds.y + bounds.height <= 680,
      );
      await panel.getByRole('button', { name: 'Back to staff' }).click();
      await panel.getByRole('searchbox').press('Escape');
      await launcher.waitFor();
      await page.setViewportSize({ width: 1440, height: 900 });
      out(process.argv[2] + ' Chat search, mobile panel and unsent draft verified');
    }
    if (releaseCheck || process.argv.includes('--all-links')) {
      const links = await nav
        .locator('a')
        .evaluateAll((items) => [...new Set(items.map((a) => a.href))]);
      assert.ok(links.length > 0);
      if (releaseCheck) {
        for (const path of ['/ticketing', '/cash-flow', '/settings', '/payroll']) {
          assert.ok(links.includes(root + path), 'Required section missing ' + path);
        }
      }
      for (const link of links) {
        assert.ok(link === root || link.startsWith(root + '/'));
        const route = link.slice(root.length) || '/';
        await followSidebar(link);
        await page.locator('main').first().waitFor();
        await page.waitForTimeout(2100);
        await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
        const text = await page.locator('main').first().innerText();
        const failure = text.match(
          /Service unavailable|Too many requests|Request could not be completed|Access restricted|Something went wrong|Application error|This page could not be found/i,
        );
        if (failure) {
          const code = await page
            .locator('main details .mono')
            .first()
            .textContent({ timeout: 500 })
            .catch(() => '');
          errors.push(route + ' ' + failure[0] + ' ' + (code?.match(/^[A-Z0-9_]+/)?.[0] ?? ''));
        }
        if (links.indexOf(link) % 10 === 9)
          out(
            'Checked ' +
              (links.indexOf(link) + 1) +
              ' targets ' +
              JSON.stringify({ errors, http: [...responses] }),
          );
      }
      out('Opened ' + links.length + ' distinct sidebar targets.');
      assert.deepEqual(errors, []);
      assert.deepEqual([...responses], []);
      await followSidebar(root);
      await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
    }
    for (const width of [1440, 1280, 1080, 1024, 768, 390, 360, 1440]) await checkFits(width);
    if (releaseCheck || process.argv.includes('--support-check')) {
      // Open a protected editor, leave it untouched and confirm that a fresh
      // request for it no longer succeeds after signing out of the same tab.
      const receipt = root + '/ticketing/new-sale';
      await page.goto(receipt);
      await page.getByRole('heading', { name: 'New Receipt', exact: true }).waitFor();
      await button('Submit').waitFor();
      out(process.argv[2] + ' signing out');
      await button('Sign out').click();
      const signedOut = (url) => url.origin === origin && url.pathname === '/sign-in';
      await page.waitForURL(signedOut);
      await page.goto(receipt);
      await page.waitForURL(signedOut);
      await button('Sign in').waitFor();
      assert.equal(await nav.count(), 0);
      out('Signed out from New Receipt and confirmed protected navigation requires sign-in.');
    } else {
      await button('Workspace appearance').click();
      await button('Dark').click();
      await button('Compact').click();
      await page.keyboard.press('Escape');
      await page.reload();
      await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
      await page.waitForSelector(
        'html[data-workspace-theme="dark"][data-workspace-density="compact"]',
      );
      await nav.getByRole('button', { name: 'Create', exact: true }).click();
      await nav.getByRole('link', { name: 'Create · New Receipt' }).waitFor();
      await page.keyboard.press('Escape');
      const star = nav.getByRole('button', { name: 'Add to favorites · Dashboard', exact: true });
      await star.click();
      await page.reload();
      await button('Favorites').click();
      await nav.getByRole('link', { name: 'Favorites · Dashboard' }).waitFor();
      await page.keyboard.press('Escape');
      out('Appearance, shortcuts and favorite persistence passed.');
      for (const route of [
        '/cash-flow',
        '/settings',
        '/payroll',
        '/voucher-builder',
        '/ticketing',
      ]) {
        if (!(await nav.locator('a[href="' + new URL(root).pathname + route + '"]').count())) {
          out('Role omits ' + route);
          continue;
        }
        await followSidebar(root + route);
        await page.locator('main h1,main h2').first().waitFor();
        await page.waitForTimeout(700);
        const screen = await page.locator('main').innerText();
        const failure =
          screen.match(
            /Service unavailable|Too many requests|Request could not be completed|Access restricted|Something went wrong|Opening page/i,
          ) ||
          (bd && screen.match(/MyInvois|MPERS|MFRS|Kuala Lumpur/i));
        if (failure) errors.push(route + ' ' + failure[0]);
        if (route === '/settings') {
          const home = page.locator('main #settings-overview');
          await home.locator('a[href$="/settings/' + (bd ? 'bd-vat' : 'myinvois') + '"]').waitFor();
          assert.equal(
            await page.locator('main #bsplink, main #myinvois, main .bd-vat').count(),
            0,
          );
        }
        out(route + ' checked.');
      }
      await button('View options').click();
      await page.getByRole('checkbox', { name: 'Show PNR column' }).uncheck();
      await button('Save current view').click();
      await page.reload();
      await page.getByRole('columnheader', { name: 'PNR', exact: true }).waitFor();
      await button('View options').click();
      await button('Load saved view').click();
      await button('View options').click();
      assert.equal(
        await page.getByRole('checkbox', { name: 'Show PNR column' }).isChecked(),
        false,
      );
      await page
        .getByRole('columnheader', { name: 'PNR', exact: true })
        .waitFor({ state: 'hidden' });
      await button('Show all columns').click();
      await page.getByRole('columnheader', { name: 'PNR', exact: true }).waitFor();
      for (const width of [1280, 390]) await checkFits(width);
      out('Saved receipt columns and reset passed.');
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual([...responses], []);
} catch (e) {
  out('HTTP errors ' + JSON.stringify([...responses]));
  out(
    'Stage ' + (new URL(page.url()).pathname.split('/').pop() ?? '') + ' ' + JSON.stringify(errors),
  );
  throw e;
} finally {
  await browser.close();
}
