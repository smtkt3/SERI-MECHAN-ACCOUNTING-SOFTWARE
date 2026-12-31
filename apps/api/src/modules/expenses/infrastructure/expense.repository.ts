import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { expenseListSchema } from '@erp/contracts';
import { Prisma } from '@erp/database';
import { z } from 'zod';
import { ApiConfigService } from '../../../config/api-config.service';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import {
  expenseError,
  type ExpensePort,
  type ExpenseScope,
  type ExpenseRequest,
} from '../application/expense.service';

@Injectable()
export class ExpenseRepository implements ExpensePort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly config: ApiConfigService,
  ) {}
  private async call(s: ExpenseScope, args: object) {
    try {
      return await this.db.runInTenantTransaction(
        { scopeLevel: 'company', tenantId: s.tenantId, companyId: s.companyId, actorId: s.actorId },
        async (tx) => {
          const [row] = await tx.$queryRaw<{ data: unknown }[]>(
            Prisma.sql`SELECT business.expense_access(${s.subject},${JSON.stringify(args)}::jsonb) AS data`,
          );
          return row?.data;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (reason.includes('EXPENSE_DENIED'))
        throw expenseError('Expense access is unavailable.', 403);
      if (reason.includes('EXPENSE_DUPLICATE'))
        throw expenseError('This schedule or bill reference already exists.');
      if (reason.includes('EXPENSE_INVALID') || reason.includes('EXPENSE_RANGE'))
        throw expenseError(
          'Check dates, active accounts, branches and the reminder recipient.',
          422,
        );
      if (reason.includes('EXPENSE_CHANGED'))
        throw expenseError(
          'Check for pending payments or updated bills and refresh before retrying.',
        );
      throw error;
    }
  }
  async run(s: ExpenseScope, input: ExpenseRequest) {
    const base = this.config.supabaseUrl,
      key = this.config.supabaseServiceRoleKey,
      bucket = this.config.supabaseStorageBucket;
    const storage = !!base?.startsWith('https://') && !!key && !!bucket;
    if (input.action === 'list')
      return { ...expenseListSchema.parse(await this.call(s, input)), storage };
    if (input.action !== 'upload' && input.action !== 'download')
      return z.object({ id: z.uuid() }).parse(await this.call(s, input));
    if (!storage || !base || !key)
      throw expenseError('Private document storage is unavailable.', 503);
    const root = new URL('/storage/v1/', base);
    const headers = { apikey: key, Authorization: 'Bearer ' + key };
    const object = encodeURIComponent(bucket) + '/expenses/' + s.tenantId + '/' + s.companyId + '/';
    const options = { headers, signal: AbortSignal.timeout(12000), redirect: 'error' as const };
    const bucketInfo = await fetch(new URL('bucket/' + encodeURIComponent(bucket), root), options);
    if (
      !bucketInfo.ok ||
      !z.object({ public: z.literal(false) }).safeParse(await bucketInfo.json()).success
    )
      throw expenseError('Private document storage could not be verified.', 503);
    if (input.action === 'upload') {
      const { data, ...metadata } = input;
      const bytes = Buffer.from(data, 'base64');
      const mime =
        bytes.subarray(0, 5).toString() === '%PDF-'
          ? 'application/pdf'
          : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
            ? 'image/jpeg'
            : bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
              ? 'image/png'
              : '';
      if (!mime) throw expenseError('Choose a PDF, JPEG or PNG.', 422);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const path = object + input.operationId + '-' + digest;
      const response = await fetch(new URL('object/' + path, root), {
        ...options,
        method: 'POST',
        headers: { ...headers, 'Content-Type': mime },
        body: bytes,
      });
      if (!response.ok)
        throw expenseError('Private upload failed. Refresh the attachments before retrying.', 502);
      return this.call(s, { ...metadata, digest, mime, size: bytes.length });
    }
    const file = z
      .object({ key: z.string().regex(/^[a-f0-9-]{36}-[a-f0-9]{64}$/) })
      .parse(await this.call(s, input));
    const response = await fetch(new URL('object/sign/' + object + file.key, root), {
      ...options,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: 60 }),
    });
    if (!response.ok) throw expenseError('This attachment is unavailable.', 502);
    const signed = z
      .object({ signedURL: z.string().startsWith('/object/sign/') })
      .parse(await response.json());
    return { url: new URL(signed.signedURL.slice(1), root).href };
  }
}
