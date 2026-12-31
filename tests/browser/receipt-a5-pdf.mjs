// Consume receipt-booking.mjs --ancillaries outputs for FIT, Group and optionally --multi.
// This reads local test artefacts only and needs no database or user session.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const output = process.env.RECEIPT_TEST_OUTPUT;
assert(output, 'Set RECEIPT_TEST_OUTPUT to the synthetic print rehearsal directory.');
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { getDocument } = await import(
  pathToFileURL(web.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href
);

async function checkReceipt(market, variant) {
  const file = market + '-' + variant + '.pdf';
  const paid = ['sample', 'direct', 'marks'].includes(variant);
  const group = variant === 'group';
  const multi = variant === 'two-bookings';
  const money = paid ? '1,227.50' : group ? '3,510.00' : multi ? '316.00' : '136.00';
  const data = new Uint8Array(await readFile(join(output, file)));
  const task = getDocument({ data, useSystemFonts: true });
  try {
    const doc = await task.promise;
    if (paid) assert.equal(doc.numPages, 1, file);
    const layout = [];
    let text = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      const label = file + ' page ' + i;
      assert(
        Math.abs(width - 595.28) < 1.5 && Math.abs(height - 419.53) < 1.5,
        label + ' expected landscape A5',
      );
      const { items } = await page.getTextContent();
      // Compare the printed coordinates, independent of local issuer, tax and currency text.
      const anchors = ['Passenger / Service', 'Amount', 'Total', 'Net Total', 'Advance', 'Balance'];
      if (paid) anchors.push('Ticket no.', 'Reissue');
      layout.push(
        anchors.map((name) => {
          const item = items.find((part) => part.str?.trim() === name);
          assert(item, label + ' missing print label ' + name);
          return { name, x: item.transform[4], y: item.transform[5] };
        }),
      );
      const value = items
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ');
      for (const item of items) {
        if (!item.str?.trim()) continue;
        const [, , , , x, y] = item.transform;
        assert(
          x >= 14 && x + item.width <= width - 14 && y >= 13 && y <= height - 13,
          label + ' content outside print margins',
        );
      }
      for (const phrase of [
        'Page ' + i + ' of ' + doc.numPages,
        'Net Total',
        'Advance',
        'Balance',
        money,
        market === 'MY' ? 'MYR' : 'BDT',
        market === 'MY' ? 'GST' : 'VAT',
      ]) {
        assert(value.includes(phrase), label + ' missing ' + phrase);
      }
      text += ' ' + value;
    }
    assert.doesNotMatch(
      text,
      /supplier cost|posted journal|Edit Receipt|Print preview|payment (date|method|breakdown)|selling amount|Grand Total|Ticket cash|QA split|bank|KUL\/|DAC\/|route|profit|sector|Save PDF|Collections/i,
      file,
    );
    if (paid) {
      for (const phrase of [
        '2320000000001',
        'FIT009',
        'ALEX EXAMPLE',
        'Reissue',
        '18.50',
        '1,200.00',
        '0.00',
        market === 'MY' ? 'fifty sen' : 'fifty poisha',
      ]) {
        assert(text.includes(phrase), file + ' missing ' + phrase);
      }
    } else {
      assert.doesNotMatch(text, /2320000000|FIT009|GRP250|PNR|Ticket no\./i, file);
      const passengers = Array.from(text.matchAll(/EXAMPLE\s+(\d+)/g), (m) => m[1]);
      const expected = Array.from({ length: group ? 250 : 9 }, (_, i) => String(i + 1));
      assert.deepEqual(passengers, multi ? [...expected, ...expected] : expected, file);
      if (multi) {
        assert.doesNotMatch(text, /NEW456|purchase source/i, file);
        assert.equal(text.match(/Adult · MH/g)?.length, 9, file);
        assert.equal(text.match(/Adult · BS/g)?.length, 9, file);
      }
    }
    process.stdout.write(file + ' passed · ' + doc.numPages + ' A5 landscape page(s)\n');
    return layout;
  } finally {
    await task.destroy();
  }
}
const reference = new Map();
const variants = ['sample', 'marks', 'direct', 'receipt', 'group'];
if (process.argv.includes('--multi')) variants.push('two-bookings');
for (const market of ['MY', 'BD']) {
  if (process.argv.includes(market === 'MY' ? '--bd-only' : '--my-only')) continue;
  for (const variant of variants) {
    const pages = await checkReceipt(market, variant);
    if (market === 'MY') reference.set(variant, pages);
    else if (reference.has(variant)) {
      const my = reference.get(variant);
      assert.equal(pages.length, my.length, variant + ' pagination mismatch');
      for (const [i, page] of pages.entries()) {
        for (const [j, point] of page.entries()) {
          const at = my[i][j];
          assert(
            Math.abs(point.x - at.x) <= 1 && Math.abs(point.y - at.y) <= 1,
            variant + ' page ' + (i + 1) + ' ' + point.name + ' shifted by more than one point',
          );
        }
      }
      process.stdout.write(variant + ' matched MY pagination and placement\n');
    }
  }
}
