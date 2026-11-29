import { Inject, Injectable } from '@nestjs/common';
import {
  postingCommandSchema,
  type JournalPostingReceipt,
  type PostingCommandInput,
} from '@erp/accounting-engine';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { SecurityAuditWriterService } from '../../../../core/security/security-audit-writer.service';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import { JOURNAL_POSTING_REPOSITORY, type JournalPostingRepository } from './journal-posting.port';

@Injectable()
export class JournalPostingService {
  constructor(
    @Inject(JOURNAL_POSTING_REPOSITORY) private readonly repository: JournalPostingRepository,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  /** Trusted backend entry point. Scope, actor and MFA come from verified request context. */
  execute(ctx: AuthenticatedRequestContext, input: PostingCommandInput) {
    return this.executeCommand(ctx, input, false);
  }

  /** Resolve an interrupted posting without executing it again. */
  reconcile(ctx: AuthenticatedRequestContext, input: PostingCommandInput) {
    return this.executeCommand(ctx, input, true);
  }

  private executeCommand(
    ctx: AuthenticatedRequestContext,
    input: PostingCommandInput,
    reconcile: false,
  ): Promise<JournalPostingReceipt>;
  private executeCommand(
    ctx: AuthenticatedRequestContext,
    input: PostingCommandInput,
    reconcile: true,
  ): Promise<JournalPostingReceipt | null>;
  private async executeCommand(
    ctx: AuthenticatedRequestContext,
    input: PostingCommandInput,
    reconcile: boolean,
  ) {
    const parsed = postingCommandSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        slug: 'invalid-posting-command',
        code: 'INVALID_POSTING_COMMAND',
        message: 'The accounting posting command has invalid fields or amounts.',
      });
    }
    const command = parsed.data;
    try {
      if (ctx.scopeLevel !== 'company' || ctx.branchId !== null) {
        throw new DomainRuleViolationError({
          statusCode: 403,
          slug: 'insufficient-scope',
          code: 'INSUFFICIENT_SCOPE',
          message: 'Posting requires an explicitly verified company scope.',
        });
      }
      const scope = assertCompanyAccountingAccess(ctx, {
        requiredPermission: 'accounting.journal.post',
        requireMfa: true,
      });
      if (command.kind === 'reverse') {
        assertCompanyAccountingAccess(ctx, {
          requiredPermission: 'accounting.journal.reverse',
          requireMfa: true,
        });
      }
      return reconcile
        ? await this.repository.reconcile(scope, command)
        : await this.repository.post(scope, command);
    } catch (error) {
      if (error instanceof DomainRuleViolationError && error.statusCode === 403) {
        await this.securityAudit.recordStandalone({
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          branchId: ctx.branchId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          correlationId: ctx.correlationId,
          targetType: 'journal',
          action: reconcile ? 'accounting.reconcile.denied' : 'accounting.posting.denied',
          outcome: 'denied',
          reason: error.code,
        });
      }
      throw error;
    }
  }
}
