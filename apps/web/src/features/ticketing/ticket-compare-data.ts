import type { TicketCompareDatabaseRow, TicketRefundCompareRow } from '@erp/contracts';
import {
  decimalsEqual,
  formatFixedDecimal,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';

export const maxSourceRows = 5000;
export const maxSourceBytes = 10 * 1024 * 1024;
export const maxPastedCharacters = 500_000;

export interface SourceTicket {
  ticketNumber: string;
  cost: string;
  location: string;
}
export interface SourceLine {
  cells: string[];
  location: string;
}
export type CompareKind = 'sale' | 'refund';
export type DatabaseTicket = TicketCompareDatabaseRow | TicketRefundCompareRow;
export type CompareStatus =
  'matched' | 'cost-difference' | 'database-only' | 'source-only' | 'duplicate' | 'amount-review';
export interface ComparedTicket {
  ticketNumber: string;
  database: DatabaseTicket[];
  source: SourceTicket[];
  status: CompareStatus;
  difference?: string;
}

const ticketHeaders = new Set([
  'ticket',
  'ticketno',
  'ticketnumber',
  'ticketdocumentnumber',
  'documentno',
  'documentnumber',
  'ticketfromdb',
  'eticketnumber',
  'eticketno',
  'tktno',
  'tktnumber',
]);
const costHeaders = new Set([
  'cost',
  'costprice',
  'suppliercost',
  'netcost',
  'ticketcost',
  'totalcost',
]);
const refundHeaders = new Set([
  'refundamount',
  'supplierrefund',
  'supplierrefundamount',
  'refundcost',
]);
const currencyHeaders = new Set(['currency', 'currencycode', 'ccy']);
const headerKey = (value: string) => value.toLowerCase().replace(/[^a-z]/g, '');
const ticketNumber = (value: string) => value.replace(/[\s-]/g, '');
const validTicket = /^\d{8,18}$/;
const validCost = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/;
const normalCurrency = (value: string) =>
  value.toUpperCase() === 'RM' ? 'MYR' : value.toUpperCase() === 'TK' ? 'BDT' : value.toUpperCase();

function sourceCost(value: string, declaredCurrency: string | undefined, base: string) {
  if (value.length > 64) throw new Error('Enter a valid supplier cost.');
  const prefix = /^\s*([A-Z]{2,3})\s*(?=\d)/i.exec(value);
  const amount = prefix ? value.slice(prefix[0].length).trim() : value.trim();
  for (const currency of [prefix?.[1], declaredCurrency]) {
    if (currency && normalCurrency(currency) !== base)
      throw new Error('The source cost must be in ' + base + '.');
  }
  if (!validCost.test(amount))
    throw new Error(
      'Enter a non-negative cost with a decimal point and up to four decimal places.',
    );
  const canonical = amount.replaceAll(',', '').replace(/^0+(?=\d)/, '');
  try {
    return formatFixedDecimal(parseFinancialDecimal(canonical), 4);
  } catch {
    throw new Error('The source cost exceeds the supported amount precision.');
  }
}

export function extractSourceRows(
  lines: SourceLine[],
  currency: string,
  requireHeader = false,
  kind: CompareKind = 'sale',
) {
  const isAmountHeader = (header: string) =>
    costHeaders.has(header) || (kind === 'refund' && refundHeaders.has(header));
  let columns: { ticket: number; cost: number; currency: number; width: number } | undefined;
  const tickets: SourceTicket[] = [];
  const issues: string[] = [];
  let invalid = 0;
  for (const { cells, location } of lines) {
    if (!cells.some(Boolean)) continue;
    const headers = cells.map(headerKey);
    const ticket = headers.findIndex((key) => ticketHeaders.has(key));
    const cost = headers.findIndex(isAmountHeader);
    if (ticket !== -1 && cost !== -1) {
      if (
        headers.filter((key) => ticketHeaders.has(key)).length !== 1 ||
        headers.filter(isAmountHeader).length !== 1
      )
        throw new Error(location + ' has multiple ticket or cost columns. Keep one of each.');
      columns = {
        ticket,
        cost,
        currency: headers.findIndex((key) => currencyHeaders.has(key)),
        width: cells.length,
      };
      continue;
    }
    if (!columns && requireHeader) continue;
    try {
      if (cells.length !== (columns?.width ?? 2))
        throw new Error(
          'Match the columns in the header and quote amounts that contain a delimiter.',
        );
      const original = cells[columns?.ticket ?? 0] ?? '';
      const ticket = ticketNumber(original);
      if (!validTicket.test(ticket))
        throw new Error('Enter an 8–18 digit ticket number and a supplier cost.');
      const cost = sourceCost(
        cells[columns?.cost ?? 1] ?? '',
        cells[columns?.currency ?? -1],
        currency,
      );
      tickets.push({ ticketNumber: ticket, cost, location });
    } catch (error) {
      invalid++;
      if (issues.length < 5) issues.push(location + ' — ' + (error as Error).message);
    }
    if (tickets.length > maxSourceRows)
      throw new Error('Import up to 5,000 source rows at a time.');
  }
  if (invalid > 0)
    throw new Error(
      [
        String(invalid) +
          (invalid === 1 ? ' source row needs correction.' : ' source rows need correction.'),
        ...issues,
      ].join('\n'),
    );
  if (!tickets.length)
    throw new Error(
      kind === 'refund'
        ? 'No refund amounts were found. Use Ticket Number and Supplier Refund Amount columns.'
        : 'No ticket costs were found. Use Ticket Number and Cost Price columns or paste one ticket and cost per line.',
    );
  return tickets;
}

export async function readSourceText(input: string, currency: string, kind: CompareKind = 'sale') {
  const { parse } = await import('papaparse');
  const clean = input.replace(/^\uFEFF/, '');
  const first =
    clean
      .split(/\r\n|\r|\n/)
      .find((line) => line.trim())
      ?.trim() ?? '';
  const spaceRow = /^([\d-]+)\s+(.+)$/;
  const delimited = parse<string[]>(clean, {
    skipEmptyLines: false,
    delimitersToGuess: ['\t', ',', ';', '|'],
  });
  const parseError = delimited.errors.find((error) => error.type !== 'Delimiter');
  const spaced = spaceRow.test(first) && !/[\t;|]/.test(first);
  if (parseError && !spaced)
    throw new Error('Check the quoted fields or delimiters in the source text.');
  const rows =
    spaced || delimited.errors.length
      ? clean.split(/\r\n|\r|\n/).map((line) => {
          const match = spaceRow.exec(line.trim());
          return match ? [match[1] ?? '', match[2] ?? ''] : line.trim().split(/\s{2,}/);
        })
      : delimited.data;
  return extractSourceRows(
    rows.map((row, index) => ({
      cells: row.map((cell) => cell.trim()),
      location: 'Row ' + String(index + 1),
    })),
    currency,
    false,
    kind,
  );
}

export function compareTicketCosts(database: DatabaseTicket[], source: SourceTicket[]) {
  const groups = new Map<string, { database: DatabaseTicket[]; source: SourceTicket[] }>();
  function group(number: string) {
    const key = ticketNumber(number);
    const present = groups.get(key);
    if (present) return present;
    const created = { database: [], source: [] };
    groups.set(key, created);
    return created;
  }
  for (const row of database) group(row.ticketNumber).database.push(row);
  for (const row of source) group(row.ticketNumber).source.push(row);
  const results: ComparedTicket[] = [];
  for (const [ticketNumber, rows] of groups) {
    const [db] = rows.database;
    const [source] = rows.source;
    const result = { ticketNumber, ...rows };
    if (rows.database.length > 1 || rows.source.length > 1)
      results.push({ ...result, status: 'duplicate' });
    else if (!db) results.push({ ...result, status: 'source-only' });
    else if (!source) results.push({ ...result, status: 'database-only' });
    else if (db.cost === null) results.push({ ...result, status: 'amount-review' });
    else
      results.push({
        ...result,
        status: decimalsEqual(db.cost, source.cost) ? 'matched' : 'cost-difference',
        difference: formatFixedDecimal(subtractFinancialDecimals(source.cost, db.cost), 4),
      });
  }
  return results.sort((a, b) => a.ticketNumber.localeCompare(b.ticketNumber, 'en'));
}
