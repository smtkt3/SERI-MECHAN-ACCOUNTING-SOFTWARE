import type { TicketSaleRegister } from '@erp/contracts';

type Sale = TicketSaleRegister['items'][number];
type PrintMode = 'list' | 'details';

// Bound both the number of rendered rows and the amount of retained ticket data.
// Split at receipt boundaries so every ticket for one receipt stays in the same batch.
export const receiptPrintLimit = 1000;
const pageSize = 100;
const changed = 'The register changed during printing. Refresh and restart from the first receipt.';
const incomplete = 'The receipt list is incomplete. Refresh and restart printing.';

export interface ReceiptPrintPosition {
  mode: PrintMode;
  offset: number;
  lastKey: string;
  snapshot: string;
  total: number;
}

export async function prepareReceiptPrint({
  mode,
  total,
  oldest,
  signal,
  resume,
  load,
  onProgress,
}: {
  mode: PrintMode;
  total: number;
  oldest: boolean;
  signal: AbortSignal;
  resume?: ReceiptPrintPosition;
  load: (page: number) => Promise<TicketSaleRegister>;
  onProgress: (count: number) => void;
}) {
  if (resume && (resume.mode !== mode || resume.total !== total)) throw new Error(changed);
  if (total > 99999 * pageSize)
    throw new Error('Choose a shorter date range to print all matching receipts.');
  const start = resume?.offset ?? 0;
  let lastKey = resume?.lastKey;
  let snapshot = resume?.snapshot;
  let lineCount = 0;
  const rows: Sale[] = [];

  pages: while (start + rows.length < total && lineCount < receiptPrintLimit) {
    signal.throwIfAborted();
    const offset = start + rows.length;
    const page = Math.floor(offset / pageSize) + 1;
    const batch = await load(page);
    signal.throwIfAborted();
    if (!batch.snapshot || batch.total !== total || (snapshot && snapshot !== batch.snapshot))
      throw new Error(changed);
    snapshot = batch.snapshot;
    const expected = Math.min(pageSize, total - (page - 1) * pageSize);
    if (batch.page !== page || batch.pageSize !== pageSize || batch.items.length !== expected)
      throw new Error(incomplete);

    for (const sale of batch.items.slice(offset % pageSize)) {
      const key = sale.accountingDate + ':' + sale.id;
      if (lastKey && (oldest ? key <= lastKey : key >= lastKey)) throw new Error(changed);
      const lines = mode === 'details' ? sale.tickets.length : 1;
      if (lines < 1) throw new Error(incomplete);
      // A large group stays together on one print job, even when it fills the batch alone.
      if (rows.length && lineCount + lines > receiptPrintLimit) break pages;
      rows.push(sale);
      lastKey = key;
      lineCount += lines;
    }
    onProgress(start + rows.length);
  }

  if (!rows.length || !snapshot || !lastKey) throw new Error(incomplete);
  const offset = start + rows.length;
  const next: ReceiptPrintPosition | undefined =
    offset < total ? { mode, offset, lastKey, snapshot, total } : undefined;
  return { rows, start, next };
}
