import { Injectable } from '@nestjs/common';
import { assetRegisterSchema, type AssetRegisterQuery, type AssetRevision } from '@erp/contracts';
import { Prisma } from '@erp/database';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type { AssetRegisterPort, AssetScope } from '../application/asset-register.service';

const failures = {
  INSUFFICIENT_PERMISSIONS: [403, 'Your role cannot access the asset register.'],
  MFA_ASSURANCE_REQUIRED: [403, 'Verify your authenticator to save the asset.'],
  MASTER_ENTRY_CHANGED: [409, 'This asset changed. Reopen the latest version and try again.'],
  ASSET_ACCOUNT: [422, 'Choose eligible posting accounts in the company currency.'],
  TICKET_OPERATION_MISMATCH: [409, 'This save reference was already used.'],
  INVALID_TRANSACTION_CURRENCY_PRECISION: [
    422,
    'Enter a positive cost in the company currency precision.',
  ],
} as const;

@Injectable()
export class PrismaAssetRegister implements AssetRegisterPort {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async list(scope: AssetScope, query: AssetRegisterQuery) {
    return assetRegisterSchema.parse(await this.execute(scope, 'list', query));
  }

  async save(scope: AssetScope, input: AssetRevision) {
    return z
      .object({ id: z.uuid(), version: z.number().int().positive() })
      .parse(await this.execute(scope, 'save', input));
  }

  async operation(scope: AssetScope, operationId: string) {
    return z
      .discriminatedUnion('outcome', [
        z.object({ outcome: z.literal('committed'), id: z.uuid() }),
        z.object({ outcome: z.literal('absent') }),
      ])
      .parse(await this.execute(scope, 'operation', { operationId }));
  }

  private async execute(scope: AssetScope, mode: 'list' | 'save' | 'operation', payload: object) {
    const [row] = await this.db.runInTenantTransaction(
      {
        scopeLevel: 'company',
        tenantId: scope.tenantId,
        companyId: scope.companyId,
        actorId: scope.actorId,
      },
      (tx) =>
        tx.$queryRaw<{ data: unknown }[]>(Prisma.sql`
        SELECT assets.asset_draft_register(${scope.subject}, ${scope.aal}, ${scope.correlationId},
          ${mode}, ${JSON.stringify(payload)}::jsonb) AS data
      `),
      { isolationLevel: 'ReadCommitted' },
    );
    const error = z
      .object({ error: z.enum(Object.keys(failures) as (keyof typeof failures)[]) })
      .safeParse(row?.data);
    if (error.success) {
      const code = error.data.error;
      const [statusCode, message] = failures[code];
      throw new DomainRuleViolationError({
        statusCode,
        message,
        code,
        slug: code.toLowerCase().replaceAll('_', '-'),
      });
    }
    return row?.data;
  }
}
