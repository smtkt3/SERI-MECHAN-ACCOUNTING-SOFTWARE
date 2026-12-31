import { playFeedback } from '@/shared/sound-feedback';
import Papa from 'papaparse';
import { z } from 'zod';
import { IsoDateStringSchema } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';

const reference = z.string().trim().min(1).max(120);
const optionalReference = z.union([reference, z.literal('')]);
const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.string().refine((value) => {
  try {
    parseFinancialDecimal(value);
    return true;
  } catch {
    return false;
  }
}, 'Use an exact decimal amount with up to four fractional digits.');
const optionalAmount = z.union([amount, z.literal('')]);

export const airlineRow = z
  .strictObject({
    reference,
    date: IsoDateStringSchema,
    kind: z.enum(['sale', 'refund', 'debit_memo']),
    ticket: z
      .string()
      .regex(/^\d{8,18}$/)
      .or(z.literal('')),
    carrier: z.string().regex(/^[A-Z0-9]{2,3}$/),
    currency,
    amount,
    expected_commission: optionalAmount,
    billed_commission: optionalAmount,
    expected_override: optionalAmount,
    billed_override: optionalAmount,
    dispute_deadline: IsoDateStringSchema.or(z.literal('')),
    evidence: reference,
  })
  .superRefine((row, context) => {
    if (row.kind !== 'debit_memo' && !row.ticket) {
      context.addIssue({ code: 'custom', path: ['ticket'], message: 'Enter the ticket number.' });
    }
    for (const field of [
      'amount',
      'expected_commission',
      'billed_commission',
      'expected_override',
      'billed_override',
    ] as const) {
      if (row[field].startsWith('-')) {
        context.addIssue({ code: 'custom', path: [field], message: 'Enter the unsigned amount.' });
      }
    }
  });

export const bankRow = z.strictObject({
  reference,
  date: IsoDateStringSchema,
  currency,
  amount,
  ledger_references: z.string().max(1500),
  evidence: reference,
});

// The bank's credit is an inflow, and its debit is an outflow. Never infer
// direction from account names, amounts in unrelated columns or locale.
export const bankSignedColumns = Object.keys(bankRow.shape);
export const bankSplitColumns = bankSignedColumns.flatMap((key) =>
  key === 'amount' ? ['debit', 'credit'] : [key],
);

export function isBankStatement(schema: unknown) {
  return schema === bankRow;
}

function bankHeaders(raw: string[]) {
  const keys = raw.map((value) => value.trim().toLowerCase().replace(/\s+/g, '_'));
  if (new Set(keys).size !== keys.length)
    throw new Error('The bank CSV contains duplicate column headings.');
  const columns = keys.includes('amount') ? bankSignedColumns : bankSplitColumns;
  if (
    keys.some((key) => !columns.includes(key)) ||
    columns.some((key) => key !== 'ledger_references' && !keys.includes(key))
  )
    throw new Error(
      'Use reference, date, currency, evidence and either amount or both debit and credit. Only ledger_references is optional.',
    );
  return keys;
}

function bankValues(row: Record<string, string>, index: string) {
  const { debit, credit, ...rest } = row;
  const refs = row.ledger_references ?? '';
  if (refs) {
    const values = refs.split('|').map((v) => v.trim());
    if (values.some((v) => !v) || new Set(values).size !== values.length)
      throw new Error('Data row ' + index + ' has empty or duplicate ledger references.');
  }
  if (!IsoDateStringSchema.safeParse(row.date).success)
    throw new Error('Data row ' + index + ' needs a valid YYYY-MM-DD date.');
  if (!currency.safeParse(row.currency).success)
    throw new Error('Data row ' + index + ' needs a three-letter uppercase currency code.');
  let movement = row.amount;
  if (debit !== undefined && credit !== undefined) {
    for (const v of [debit, credit]) {
      if (v.startsWith('-') || !optionalAmount.safeParse(v).success)
        throw new Error(
          'Data row ' +
            index +
            ' requires unsigned debit and credit values with up to four decimal places.',
        );
    }
    const out = /[1-9]/.test(debit);
    const incoming = /[1-9]/.test(credit);
    if (out === incoming)
      throw new Error(
        'Data row ' +
          index +
          ' needs exactly one positive debit or credit. Leave the other blank or zero.',
      );
    movement = out ? '-' + debit : credit;
  }
  if (!movement || !amount.safeParse(movement).success || !/[1-9]/.test(movement))
    throw new Error(
      'Data row ' + index + ' needs a nonzero signed amount with up to four decimal places.',
    );
  return { ...rest, ledger_references: refs, amount: movement };
}

export const gatewayRow = z
  .strictObject({
    reference,
    payout_reference: reference,
    date: IsoDateStringSchema,
    currency,
    kind: z.enum(['capture', 'refund', 'fee', 'payout']),
    amount,
    bank_reference: optionalReference,
    evidence: reference,
  })
  .superRefine((row, context) => {
    const negative = row.kind === 'refund' || row.kind === 'fee';
    if (negative !== row.amount.startsWith('-') || /^0(?:\.0+)?$/.test(row.amount)) {
      context.addIssue({
        code: 'custom',
        path: ['amount'],
        message: negative ? 'Enter a negative movement.' : 'Enter a positive movement.',
      });
    }
    if (row.kind === 'payout' && !row.bank_reference) {
      context.addIssue({
        code: 'custom',
        path: ['bank_reference'],
        message: 'Enter the corresponding bank statement reference.',
      });
    }
  });

export type AirlineRow = z.infer<typeof airlineRow>;
export type BankRow = z.infer<typeof bankRow>;
export type GatewayRow = z.infer<typeof gatewayRow>;
export interface Statement<T> {
  name: string;
  sha256: string;
  rows: T[];
}

export async function sha256(data: BufferSource) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function importStatement<T extends { reference: string }>(
  file: File,
  schema: z.ZodType<T>,
  columns: readonly string[],
): Promise<Statement<T>> {
  if (file.size > 1_000_000) throw new Error('Use a CSV file under 1 MB.');
  const bytes = await file.arrayBuffer();
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const bank = isBankStatement(schema);
  const parsed = Papa.parse<string[]>(source, {
    delimiter: ',',
    skipEmptyLines: bank ? true : 'greedy',
  });
  if (parsed.errors.length) throw new Error('The CSV contains invalid quoting or line breaks.');
  const [rawHeading, ...rows] = parsed.data;
  const heading = bank ? bankHeaders(rawHeading ?? []) : rawHeading;
  if (
    !heading ||
    (!bank &&
      (heading.length !== columns.length ||
        new Set(heading).size !== columns.length ||
        columns.some((column) => !heading.includes(column))))
  ) {
    throw new Error('The CSV headers must match the downloadable template.');
  }
  if (!rows.length || rows.length > 2000) throw new Error('Use a CSV with 1 to 2,000 data rows.');
  const seen = new Set<string>();
  const verified = rows.map((cells, index) => {
    const rowNumber = String(index + 1);
    if (cells.length !== heading.length)
      throw new Error(`Data row ${rowNumber} has the wrong number of columns.`);
    const values = Object.fromEntries(heading.map((key, i) => [key, cells[i]?.trim() ?? '']));
    const result = schema.safeParse(bank ? bankValues(values, rowNumber) : values);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(
        `Data row ${rowNumber}, ${issue?.path.length ? issue.path.join('.') : 'record'}. ${issue?.message ?? 'Invalid record.'}`,
      );
    }
    const key = bank ? result.data.reference.toUpperCase() : result.data.reference;
    if (seen.has(key)) throw new Error(`Data row ${rowNumber} repeats an earlier reference.`);
    seen.add(key);
    return result.data;
  });
  return { name: file.name, sha256: await sha256(bytes), rows: verified };
}

export function downloadFile(name: string, data: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  playFeedback('exported');
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export async function exportEvidence(name: string, payload: object) {
  const digest = await sha256(new TextEncoder().encode(JSON.stringify(payload)));
  downloadFile(
    name + '.json',
    JSON.stringify({ format: 'erp-finance-review-v1', sha256: digest, payload }, null, 2),
  );
}

export const evidenceScope = z.object({
  tenantId: z.uuid(),
  companyId: z.uuid(),
  period: z.object({ from: IsoDateStringSchema, to: IsoDateStringSchema }),
  preparedBy: z.uuid(),
  exportedAt: z.iso.datetime(),
});

export async function readEvidence(file: File) {
  if (file.size > 25_000_000) throw new Error('Use an evidence file under 25 MB.');
  const envelope = z
    .strictObject({
      format: z.literal('erp-finance-review-v1'),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      payload: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(await file.text()));
  const expected = await sha256(new TextEncoder().encode(JSON.stringify(envelope.payload)));
  if (envelope.sha256 !== expected)
    throw new Error('The evidence file differs from its exported checksum.');
  return envelope;
}
