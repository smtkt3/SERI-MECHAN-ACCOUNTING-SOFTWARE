import { Injectable } from '@nestjs/common';
import type {
  PaymentApprovalDecision,
  ApprovalArchiveQuery,
  PaymentApprovalInvoice,
  PaymentApprovalSave,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import { translatePostingFailure } from '../../journal-posting/infrastructure/prisma-journal-posting.repository';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

@Injectable()
export class PaymentApprovalRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  private async execute(scope: ResolvedCompanyAccountingContext, query: Prisma.Sql) {
    try {
      return await this.db.runInTenantTransaction(
        {
          tenantId: scope.tenantId,
          companyId: scope.companyId,
          scopeLevel: 'company',
          actorId: scope.actorUserId,
        },
        async (tx) => {
          const [row] = await tx.$queryRaw<{ value: unknown }[]>(query);
          return row?.value ?? null;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw translatePostingFailure(error);
    }
  }

  services(
    scope: ResolvedCompanyAccountingContext,
    action: 'read' | 'template' | 'invoice' | 'activity',
    input: object,
  ) {
    return this.execute(
      scope,
      action === 'read'
        ? Prisma.sql`SELECT finance.service_read(${scope.actorSubject},${JSON.stringify(input)}::jsonb) AS value`
        : Prisma.sql`SELECT finance.service_write(${scope.actorSubject},${scope.mfaLevel},${scope.correlationId},${action},${JSON.stringify(input)}::jsonb) AS value`,
    );
  }

  settings(scope: ResolvedCompanyAccountingContext, input?: PaymentApprovalSave) {
    return this.execute(
      scope,
      Prisma.sql`SELECT finance.approval_settings(
      ${scope.actorSubject}, ${scope.mfaLevel}, ${input ? JSON.stringify(input) : null}::jsonb) AS value`,
    );
  }

  inbox(scope: ResolvedCompanyAccountingContext, id: string | null, query?: ApprovalArchiveQuery) {
    if (query?.view)
      return this.execute(
        scope,
        Prisma.sql`SELECT finance.approval_archive(${scope.actorSubject},${query.cursor ?? null}::uuid,${query.search ?? null},${query.view === 'mine'}::boolean,${query.status ?? 'all'}) AS value`,
      );
    return this.execute(
      scope,
      Prisma.sql`SELECT finance.service_approval_inbox(
      ${scope.actorSubject}, ${id}::uuid) AS value`,
    );
  }

  decide(scope: ResolvedCompanyAccountingContext, id: string, input: PaymentApprovalDecision) {
    return this.execute(
      scope,
      Prisma.sql`SELECT finance.decide_payment_approval(
      ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${id}::uuid, ${JSON.stringify(input)}::jsonb) AS value`,
    );
  }

  submitInvoice(scope: ResolvedCompanyAccountingContext, input: PaymentApprovalInvoice) {
    return this.execute(
      scope,
      Prisma.sql`SELECT finance.submit_invoice_for_approval(
      ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${JSON.stringify(input)}::jsonb) AS value`,
    );
  }

  mail(scope: ResolvedCompanyAccountingContext, action: 'claim' | 'finish', input: object = {}) {
    return this.execute(
      scope,
      Prisma.sql`SELECT finance.payment_approval_email(
      ${scope.actorSubject}, ${action}, ${JSON.stringify(input)}::jsonb) AS value`,
    );
  }
}
