import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mailbox } from './group-mailbox.mjs';
const resolve = createRequire(new URL('../../apps/web/package.json', import.meta.url)).resolve;
const { getDocument } = await import(
  pathToFileURL(resolve('pdfjs-dist/legacy/build/pdf.mjs')).href
);
const rows = [];
for await (const line of createInterface({ input: process.stdin })) rows.push(JSON.parse(line));
assert.equal(rows.length, 8);
const [first, next] = rows;
for (const row of rows) {
  assert.equal(row.data.draft.groupName, 'Winter tour');
  assert.doesNotMatch(JSON.stringify(row.data.draft), /supplier|cost|profit/i);
}
const box = await mailbox(first);
try {
  const message = {
    account: box.account,
    kind: 'receipt',
    document: first.data.document.id,
    copies: ['summary', 'manifest', 'detailed', 'payment'],
    repeat: 'once',
    to: ['group@example.test'],
    cc: ['lead@example.test'],
    bcc: ['audit@example.test'],
    subject: 'Winter tour',
    body: 'Your group travel documents',
  };
  const compose = (task, proof, token = randomUUID(), d = message) =>
    box.run({ action: 'compose', message: d, task, token, proof });
  for (const invalid of [
    { copies: [] },
    { copies: ['summary', 'summary'] },
    { kind: 'voucher' },
    { document: undefined },
    { repeat: 'daily' },
  ]) {
    await assert.rejects(compose('preview', undefined, randomUUID(), { ...message, ...invalid }));
  }
  box.switchTo({ ...first, ticket: false });
  await assert.rejects(compose('preview'), /access required/);
  box.switchTo({ ...first, data: { ...first.data, paymentHistory: [] } });
  await assert.rejects(compose('preview'), /No posted payment/);
  box.switchTo(first);
  const { preview } = await compose('preview');
  assert.equal(preview.files.length, 4);
  assert(preview.concealed);
  for (const [i, file] of preview.files.entries()) {
    const task = getDocument({
      data: new Uint8Array(Buffer.from(file.data, 'base64')),
      useSystemFonts: true,
    });
    try {
      const doc = await task.promise;
      if (!i) assert.equal(doc.numPages, 1);
      let content = '';
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const { width, height } = page.getViewport({ scale: 1 });
        assert(Math.abs(width - 595.28) < 1.5 && Math.abs(height - 419.53) < 1.5);
        content += (await page.getTextContent()).items.map((x) => x.str).join(' ');
      }
      assert.match(content, /Winter tour/);
      assert.doesNotMatch(content, /PNR|Ticket no\.|Supplier|Profit/i);
      for (const l of first.data.draft.lines) assert(!content.includes(l.ticketNumber));
      if (i === 1) {
        assert.doesNotMatch(content, /Net Total|Advance|Balance/);
        assert(content.includes(first.data.draft.lines[0].passenger));
      }
      if (i === 3) assert(content.includes(first.data.paymentHistory[0].reference));
    } finally {
      await task.destroy();
    }
  }
  await assert.rejects(compose('send'), /Preview/);
  await assert.rejects(
    compose('send', preview.proof, randomUUID(), { ...message, bcc: [] }),
    /Preview/,
  );
  box.switchTo(next);
  await assert.rejects(compose('send', preview.proof), /Preview/);
  box.switchTo(first);
  const token = randomUUID();
  const sent = await compose('send', preview.proof, token);
  await compose('send', preview.proof, token);
  await box.tick();
  const view = (await box.run({ action: 'view' })).view;
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].status, 'Delivered', view.items[0].reason);
  assert.deepEqual(box.delivered, [preview.files.map((f) => f.data)]);
  const archive = await box.run({ action: 'item', task: 'open', id: sent.view.items[0].id });
  assert.deepEqual(archive.preview.files, preview.files);
  const again = await compose('preview');
  await compose('send', again.preview.proof);
  box.switchTo(next);
  await box.tick();
  assert.equal((await box.run({ action: 'view' })).view.items[0].status, 'Cancelled');
  assert.equal(box.delivered.length, 1);
  for (const [provider, copies] of [
    ['google', ['summary']],
    ['microsoft', ['manifest']],
    ['domain', ['summary', 'manifest']],
  ]) {
    const local = await mailbox(next, provider);
    try {
      const d = { ...message, account: local.account, copies };
      const prepare = await local.run({
        action: 'compose',
        message: d,
        task: 'preview',
        token: randomUUID(),
      });
      assert.equal(prepare.preview.concealed, false);
      assert.equal(prepare.preview.files.length, copies.length);
      await local.run({
        action: 'compose',
        message: d,
        proof: prepare.preview.proof,
        task: 'send',
        token: randomUUID(),
      });
      await local.tick();
      assert.deepEqual(local.delivered, [prepare.preview.files.map((f) => f.data)]);
    } finally {
      local.close();
    }
  }
  process.stdout.write(
    'Four local provider encoders, attachment selection and paid group checks passed.\n',
  );
  process.stdout.write(
    'Group receipt, passenger list, detailed and payment PDFs verified in loopback SMTP. Stale preview, duplicate send, stale dispatch and archive checks passed.\n',
  );
} finally {
  box.close();
}
