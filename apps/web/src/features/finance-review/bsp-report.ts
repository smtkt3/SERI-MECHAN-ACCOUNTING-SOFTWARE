import Papa from 'papaparse';
import { airlineRow, sha256, type AirlineRow, type Statement } from './statement-files';

export const bspFields = {
  kind: {
    label: 'Transaction type',
    headers: ['transaction type', 'document type', 'tran type', 'type', 'trnc'],
  },
  document: {
    label: 'Ticket or memo number',
    headers: ['document number', 'document no', 'ticket number', 'ticket no', 'document'],
  },
  originalTicket: {
    label: 'Original ticket for refunds (optional)',
    headers: ['original ticket number', 'related ticket number', 'related document number'],
  },
  carrier: {
    label: 'Numeric airline code',
    headers: ['airline code', 'airline', 'issuer code', 'carrier'],
  },
  date: {
    label: 'Transaction date',
    headers: ['transaction date', 'issue date', 'document date', 'date'],
  },
  currency: { label: 'Currency', headers: ['currency', 'currency code', 'curr'] },
  amount: { label: 'Billing amount to compare', headers: [] },
  commission: {
    label: 'Billed commission (optional)',
    headers: ['commission amount', 'billed commission'],
  },
  deadline: { label: 'Dispute deadline (optional)', headers: ['dispute deadline', 'dispute by'] },
};

export type BspField = keyof typeof bspFields;
export type BspColumns = Partial<Record<BspField, number>>;
export const requiredBspFields = [
  'kind',
  'document',
  'carrier',
  'date',
  'currency',
  'amount',
] as const;

export interface BspReport {
  name: string;
  sha256: string;
  sheet: string | null;
  rows: string[][];
}

export interface BspSelection {
  heading: number;
  last: number;
  columns: BspColumns;
  dateStyle: 'iso' | 'day-first';
  ticketStyle: 'full' | 'serial' | 'serial-check';
}

export interface AirlineStatement extends Statement<AirlineRow> {
  bsp?: {
    sheet: string | null;
    selection: BspSelection;
    mappingDigest: string;
    unmapped: { location: string; reference: string; kind: string }[];
  };
}

export async function readBspReport(file: File, sheetName: string): Promise<BspReport> {
  if (!file.size || file.size > 1_000_000) throw new Error('Choose a report under 1 MB.');
  const extension = file.name.toLowerCase().split('.').at(-1);
  const bytes = await file.arrayBuffer();
  let rows: string[][];
  let sheet: string | null = null;
  if (extension === 'xlsx') {
    const { readSheet } = await import('read-excel-file/browser');
    sheet = sheetName.trim() || '1';
    const workbook = await readSheet(file, sheetName.trim() || 1, {
      parseNumber: (value) => value,
    });
    rows = workbook.map((row) =>
      row.map((cell) => {
        if (typeof cell === 'string') return cell.trim();
        if (cell instanceof Date) return cell.toISOString().slice(0, 10);
        return '';
      }),
    );
  } else if (extension === 'csv' || extension === 'tsv') {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = Papa.parse<string[]>(source, { delimiter: extension === 'tsv' ? '\t' : ',' });
    if (parsed.errors.length) throw new Error('The report contains malformed delimited text.');
    rows = parsed.data.map((row) => row.map((cell) => cell.trim()));
  } else {
    throw new Error('Choose an Excel (.xlsx), CSV or TSV report. Extract a downloaded ZIP first.');
  }
  if (!rows.length || rows.length > 2050 || rows.some((row) => row.length > 80)) {
    throw new Error('Choose a worksheet with up to 2,050 rows and 80 columns.');
  }
  return { name: file.name, sha256: await sha256(bytes), sheet, rows };
}

export function suggestBspColumns(heading: string[]): BspColumns {
  const labels = heading.map((cell) =>
    cell
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim(),
  );
  const suggestions: BspColumns = {};
  for (const field of Object.keys(bspFields) as BspField[]) {
    const recognized: readonly string[] = bspFields[field].headers;
    const matches = labels.flatMap((label, index) => (recognized.includes(label) ? [index] : []));
    if (matches.length === 1 && matches[0] !== undefined) suggestions[field] = matches[0];
  }
  return suggestions;
}

const kinds = new Map<string, AirlineRow['kind']>([
  ['TKTT', 'sale'],
  ['SALE', 'sale'],
  ['RFND', 'refund'],
  ['REFUND', 'refund'],
  ['ADM', 'debit_memo'],
  ['ADMM', 'debit_memo'],
]);

function reportDate(value: string, style: BspSelection['dateStyle']) {
  const dayFirst = style === 'day-first' && /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  return dayFirst ? `${dayFirst[3] ?? ''}-${dayFirst[2] ?? ''}-${dayFirst[1] ?? ''}` : value;
}

function reportAmount(value: string, allowNegative: boolean) {
  const exact = /^\(\d[\d,.]*\)$/.test(value) ? '-' + value.slice(1, -1) : value;
  const normalized = /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(exact)
    ? exact.replaceAll(',', '')
    : exact;
  if (/^-0(?:\.0+)?$/.test(normalized)) return '0';
  if (allowNegative && normalized.startsWith('-')) return normalized.slice(1);
  return normalized;
}

export async function mapBspReport(
  report: BspReport,
  selection: BspSelection,
): Promise<AirlineStatement> {
  const { heading, last, columns, dateStyle, ticketStyle } = selection;
  const headers = report.rows[heading - 1];
  if (
    !headers ||
    heading < 1 ||
    last <= heading ||
    last > report.rows.length ||
    last - heading > 2000
  ) {
    throw new Error('Choose the header and final data row for up to 2,000 transactions.');
  }
  const assigned = Object.values(columns).filter((column) => typeof column === 'number');
  if (
    requiredBspFields.some((field) => columns[field] === undefined) ||
    assigned.some((column) => !headers[column]?.trim()) ||
    new Set(assigned).size !== assigned.length
  ) {
    throw new Error('Map each required field to a different report column with a header.');
  }
  const rows: AirlineRow[] = [];
  const unmapped: NonNullable<AirlineStatement['bsp']>['unmapped'] = [];
  for (const [index, row] of report.rows.slice(heading, last).entries()) {
    if (!row.some(Boolean)) continue;
    const get = (field: BspField) => row[columns[field] ?? -1] ?? '';
    const typeCode = get('kind').toUpperCase();
    const kind = kinds.get(typeCode);
    const reference = get('document');
    const rowNumber = String(heading + index + 1);
    const location = `${report.sheet ? 'Sheet ' + report.sheet.slice(0, 50) + ', ' : ''}row ${rowNumber}`;
    if (!kind) {
      unmapped.push({ location, reference: reference.slice(0, 80), kind: typeCode.slice(0, 40) });
      continue;
    }
    if (!reference || reference.length > 100)
      throw new Error(`Enter a document number for row ${rowNumber}.`);
    const rawCarrier = get('carrier');
    const carrier = /^\d{1,3}$/.test(rawCarrier) ? rawCarrier.padStart(3, '0') : '';
    const originalTicket = kind === 'refund' ? get('originalTicket') : '';
    const document = (originalTicket || reference).replace(/[\s-]/g, '');
    const ticket =
      ticketStyle === 'full'
        ? document
        : ticketStyle === 'serial' && /^\d{10}$/.test(document)
          ? carrier + document
          : ticketStyle === 'serial-check' && /^\d{11}$/.test(document)
            ? carrier + document.slice(0, 10)
            : '';
    const parsed = airlineRow.safeParse({
      reference: `${reference} · ${rowNumber}`,
      date: reportDate(get('date'), dateStyle),
      kind,
      ticket: kind === 'debit_memo' ? '' : ticket,
      carrier,
      currency: get('currency').toUpperCase(),
      amount: reportAmount(get('amount'), kind === 'refund'),
      expected_commission: '',
      billed_commission: reportAmount(get('commission'), true),
      expected_override: '',
      billed_override: '',
      dispute_deadline: reportDate(get('deadline'), dateStyle),
      evidence: location,
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join('.');
      throw new Error(`Check the ${field ?? 'data'} column in report row ${rowNumber}.`);
    }
    rows.push(parsed.data);
  }
  if (!rows.length)
    throw new Error('No ticket sales, refunds or debit memos were found in the selected rows.');
  const mappingDigest = await sha256(
    new TextEncoder().encode(JSON.stringify({ sheet: report.sheet, selection })),
  );
  return {
    name: report.name,
    sha256: report.sha256,
    rows,
    bsp: { sheet: report.sheet, selection, mappingDigest, unmapped },
  };
}
