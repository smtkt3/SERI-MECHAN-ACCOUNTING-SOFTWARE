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
  const parsed = Papa.parse<string[]>(source, { delimiter: ',', skipEmptyLines: 'greedy' });
  if (parsed.errors.length) throw new Error('The CSV contains invalid quoting or line breaks.');
  const [heading, ...rows] = parsed.data;
  if (
    heading?.length !== columns.length ||
    new Set(heading).size !== columns.length ||
    columns.some((column) => !heading.includes(column))
  ) {
    throw new Error('The CSV headers must match the downloadable template.');
  }
  if (!rows.length || rows.length > 2000) throw new Error('Use a CSV with 1 to 2,000 data rows.');
  const seen = new Set<string>();
  const verified = rows.map((cells, index) => {
    const rowNumber = String(index + 1);
    if (cells.length !== heading.length)
      throw new Error(`Data row ${rowNumber} has the wrong number of columns.`);
    const result = schema.safeParse(
      Object.fromEntries(heading.map((key, i) => [key, cells[i]?.trim()])),
    );
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(
        `Data row ${rowNumber}, ${issue?.path.length ? issue.path.join('.') : 'record'}. ${issue?.message ?? 'Invalid record.'}`,
      );
    }
    if (seen.has(result.data.reference))
      throw new Error(`Data row ${rowNumber} repeats an earlier reference.`);
    seen.add(result.data.reference);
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
