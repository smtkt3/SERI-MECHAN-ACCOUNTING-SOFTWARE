import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import {
  receiptCopies,
  type MailDraft,
  type MailResult,
  type ReceiptMailFile,
  type MailAccount,
} from '@erp/contracts';
import type { Owner, Store } from './store.mts';
import { check, MailIssue } from './documents.mts';

interface Projection {
  company: string;
  data: {
    document: { id: string; documentNumber: string; status: string; outstanding: string };
    draft: { bookingType: string };
    paymentHistory: unknown[];
  };
}
type Preview = NonNullable<MailResult['preview']>;
export interface FrozenMail {
  stamp: string;
  preview: Preview;
}
interface Current {
  stamp: string;
  source: Projection;
  letter: Preview;
  copies: NonNullable<MailDraft['copies']>;
  concealed: boolean;
}
const changed = 'Receipt or mail conditions changed. Preview again before sending.';
function markup(current: Current) {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'apps/web/printing/render-receipt.tsx'],
      {
        env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/web/tsconfig.json' },
        windowsHide: true,
        timeout: 10000,
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      text += part;
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0) throw Error();
        const pages: unknown = JSON.parse(text);
        if (
          !Array.isArray(pages) ||
          pages.length !== current.copies.length ||
          !pages.every((p) => typeof p === 'string')
        )
          throw Error();
        resolve(pages);
      } catch {
        reject(
          new MailIssue('Cannot prepare the receipt. Check payment visibility and print settings.'),
        );
      }
    });
    child.stdin.end(
      JSON.stringify({
        source: current.source,
        copies: current.copies,
        concealed: current.concealed,
      }),
    );
  });
}
async function attachments(current: Current) {
  const pages = await markup(current);
  const style = await readFile('apps/web/src/features/ticketing/receipt-a5.css', 'utf8');
  const files: ReceiptMailFile[] = [];
  const number = current.source.data.document.documentNumber.replace(/[^a-zA-Z0-9_-]/g, '-');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.route('**/*', (route) => route.abort());
    await page.emulateMedia({ media: 'print' });
    let size = 0;
    for (const [index, kind] of current.copies.entries()) {
      const markupPage = pages[index];
      check(markupPage, 'Could not prepare this copy.');
      await page.setContent(
        '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0}table{border-collapse:collapse}' +
          style +
          '</style>' +
          markupPage,
        { timeout: 5000 },
      );
      const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      size += bytes.length;
      check(size < 3500000, 'Attachments too large. Select fewer copies and preview again.');
      files.push({
        name: number + '-' + receiptCopies[kind].replaceAll(' ', '-') + '.pdf',
        data: bytes.toString('base64'),
      });
    }
    return files;
  } finally {
    await browser.close();
  }
}

// Short-lived, owner-bound previews. Re-read authoritative data on Send and again
// at dispatch, but deliver the frozen bytes, never a second rendering.
export class GroupMail {
  private readonly cache = new Map<string, FrozenMail & { until: number }>();
  async current(
    store: Store,
    o: Owner,
    d: MailDraft,
    account: MailAccount,
    letter: Preview,
  ): Promise<Current> {
    check(d.copies && d.document && d.kind === 'receipt', 'Choose receipt attachments.');
    const source = await store.read<Projection>(o, 'group-receipt', undefined, d.document);
    const { document, draft, paymentHistory } = source.data;
    check(
      document.id === d.document && document.status === 'posted' && draft.bookingType === 'GROUP',
      'Choose a posted group receipt.',
    );
    check(
      !d.copies.includes('payment') || paymentHistory.length > 0,
      'No posted payment is available. Uncheck Payment receipt.',
    );
    const concealed =
      typeof document.outstanding !== 'string' || /[1-9]/.test(document.outstanding);
    const stamp = createHash('sha256')
      .update(
        JSON.stringify([
          o.company,
          o.tenant,
          o.subject,
          account.id,
          account.address,
          account.name,
          account.replyTo,
          d.to,
          d.cc,
          d.bcc,
          d.document,
          d.copies,
          letter,
          source,
        ]),
      )
      .digest('hex');
    return { stamp, source, copies: d.copies, letter, concealed };
  }
  async review(current: Current): Promise<Preview> {
    const files = await attachments(current);
    const proof = randomUUID();
    const preview = { ...current.letter, files, concealed: current.concealed };
    for (const [key, item] of this.cache)
      if (item.until <= Date.now() || this.cache.size >= 12) this.cache.delete(key);
    this.cache.set(proof, { preview, stamp: current.stamp, until: Date.now() + 600000 });
    const expiry = setTimeout(() => this.cache.delete(proof), 600000);
    expiry.unref();
    return { ...preview, proof };
  }
  take(current: Current, proof?: string): FrozenMail {
    const item = this.cache.get(proof ?? '');
    check(item && item.until > Date.now() && item.stamp === current.stamp, changed);
    this.cache.delete(proof ?? '');
    return { preview: item.preview, stamp: item.stamp };
  }
  async dispatch(store: Store, id: string, current: Current) {
    const item = await store.get<FrozenMail>('copy', id);
    check(
      item?.stamp === current.stamp && item.preview.files?.length === current.copies.length,
      changed,
    );
    return item.preview;
  }
}
