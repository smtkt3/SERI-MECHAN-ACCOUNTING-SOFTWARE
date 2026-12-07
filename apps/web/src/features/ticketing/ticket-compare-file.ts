import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import {
  extractSourceRows,
  maxSourceBytes,
  readSourceText,
  type CompareKind,
  type SourceLine,
} from './ticket-compare-data';

const maxPdfPages = 50;
interface PdfRange {
  from: string;
  to: string;
}
interface PdfText {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

function pageLines(items: TextItem[], page: number): SourceLine[] {
  const text: PdfText[] = items
    .filter((item) => item.str.trim())
    .map((item) => {
      const position: unknown[] = item.transform;
      const [, , , , x, y] = position;
      return {
        x: typeof x === 'number' ? x : 0,
        y: typeof y === 'number' ? y : 0,
        width: item.width,
        height: item.height,
        text: item.str.trim(),
      };
    })
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfText[][] = [];
  for (const item of text) {
    const line = lines.at(-1);
    if (line?.[0] && Math.abs(line[0].y - item.y) <= 2) line.push(item);
    else lines.push([item]);
  }
  return lines.map((line, index) => {
    const cells: string[] = [];
    let end: number | undefined;
    for (const item of line.sort((a, b) => a.x - b.x)) {
      const last = cells.at(-1);
      if (last && end !== undefined && item.x - end <= Math.max(7, item.height * 0.65))
        cells[cells.length - 1] = last + ' ' + item.text;
      else cells.push(item.text);
      end = item.x + item.width;
    }
    return { cells, location: 'Page ' + String(page) + ', row ' + String(index + 1) };
  });
}

async function readPdf(file: File, range: PdfRange) {
  if ([range.from, range.to].some((value) => value !== '' && !/^[1-9][0-9]{0,5}$/.test(value)))
    throw new Error('Enter positive whole PDF page numbers.');
  const { getDocument, PDFWorker } = await import('pdfjs-dist');
  const data = new Uint8Array(await file.arrayBuffer());
  const workerPort = new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), {
    type: 'module',
  });
  const worker = PDFWorker.create({ port: workerPort });
  const task = getDocument({
    data,
    worker,
    useWasm: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const from = range.from ? parseInt(range.from, 10) : 1;
    const to = range.to ? parseInt(range.to, 10) : pdf.numPages;
    if (from > to || to > pdf.numPages)
      throw new Error('Enter a page range within this ' + String(pdf.numPages) + '-page PDF.');
    if (to - from + 1 > maxPdfPages)
      throw new Error('Select up to ' + String(maxPdfPages) + ' PDF pages at a time.');
    const lines: SourceLine[] = [];
    for (let page = from; page <= to; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      const items = content.items.filter((item): item is TextItem => 'str' in item);
      if (items.length > 50_000)
        throw new Error(
          'Page ' + String(page) + ' contains too much text. Export the ticket table to CSV.',
        );
      const rows = pageLines(items, page);
      if (!rows.length)
        throw new Error(
          'Page ' +
            String(page) +
            ' has no selectable text. Choose the ticket pages or use an Excel or CSV export.',
        );
      lines.push(
        ...rows.filter(({ cells }) => cells.length > 1 || /\d{8,18}/.test(cells[0] ?? '')),
      );
    }
    return lines;
  } finally {
    try {
      await task.destroy();
    } finally {
      worker.destroy();
      workerPort.terminate();
    }
  }
}

export const sourceExtension = (file?: File) => file?.name.toLowerCase().split('.').at(-1);

export async function readSourceFile(
  file: File,
  currency: string,
  range: PdfRange,
  sheet: string,
  kind: CompareKind = 'sale',
) {
  if (!file.size || file.size > maxSourceBytes)
    throw new Error('Choose a file between 1 byte and 10 MB.');
  const extension = sourceExtension(file);
  switch (extension) {
    case 'csv':
    case 'tsv':
    case 'txt':
      return readSourceText(await file.text(), currency, kind);
    case 'xlsx': {
      const { readSheet } = await import('read-excel-file/browser');
      const data = await readSheet(file, sheet.trim() || 1, { parseNumber: (value) => value });
      return extractSourceRows(
        data.map((row, index) => ({
          cells: row.map((cell) => (typeof cell === 'string' ? cell.trim() : '')),
          location: 'Excel row ' + String(index + 1),
        })),
        currency,
        true,
        kind,
      );
    }
    case 'pdf':
      return extractSourceRows(await readPdf(file, range), currency, true, kind);
    default:
      throw new Error('Choose a text-based PDF, Excel (.xlsx), CSV, TSV or text file.');
  }
}
