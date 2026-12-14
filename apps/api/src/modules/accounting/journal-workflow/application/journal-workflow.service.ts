import { Inject, Injectable } from '@nestjs/common';
import { PostingOutcomeUnknownError } from '@erp/accounting-engine';
import type {
  ContraAccountQuery,
  DirectVoucherInput,
  JournalMutation,
  ReceiveVoucherQuery,
} from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { JournalPostingService } from '../../journal-posting/application/journal-posting.service';
import { requireJournalCompany } from '../../shared/application/company-scope.guard';
import {
  JOURNAL_WORKFLOW_REPOSITORY,
  type JournalWorkflowRepository,
  type WorkflowAction,
  type WorkflowPageQuery,
} from './journal-workflow.port';

const mutationPermissions: Readonly<Record<WorkflowAction, PermissionCode>> = {
  create: 'accounting.journal.create',
  create_reverse: 'accounting.journal.create',
  revise: 'accounting.journal.create',
  review: 'accounting.ledger.read',
  submit: 'accounting.journal.create',
  approve: 'accounting.journal.approve',
  reject: 'accounting.journal.approve',
  withdraw: 'accounting.ledger.read',
  cancel: 'accounting.ledger.read',
  start_post: 'accounting.journal.post',
  reconcile: 'accounting.journal.post',
};

function requireResource<T>(value: T | null): T {
  if (value === null) {
    throw new DomainRuleViolationError({
      code: 'JOURNAL_WORKFLOW_NOT_FOUND',
      statusCode: 404,
      slug: 'journal-workflow-not-found',
      message: 'The requested journal workflow or evidence was not found in this company.',
    });
  }
  return value;
}

function outcomeUnknown() {
  return new DomainRuleViolationError({
    code: 'WORKFLOW_POSTING_UNRESOLVED',
    statusCode: 409,
    slug: 'workflow-posting-unresolved',
    message: 'Reconcile with the authoritative ledger before making another posting attempt.',
  });
}

@Injectable()
export class JournalWorkflowService {
  constructor(
    @Inject(JOURNAL_WORKFLOW_REPOSITORY) private readonly repository: JournalWorkflowRepository,
    private readonly posting: JournalPostingService,
  ) {}

  directOptions(ctx: AuthenticatedRequestContext) {
    return this.repository.directOptions(requireJournalCompany(ctx, 'accounting.ledger.read'));
  }

  postConfirmed(ctx: AuthenticatedRequestContext, input: DirectVoucherInput) {
    requireJournalCompany(ctx, 'accounting.ledger.read');
    requireJournalCompany(ctx, 'accounting.journal.create');
    if ('invoice' in input) {
      requireJournalCompany(ctx, 'travel.ticketing.read');
      requireJournalCompany(ctx, 'travel.ticketing.cost');
      requireJournalCompany(ctx, 'travel.ticketing.draft');
    }
    return this.repository.postConfirmed(
      requireJournalCompany(ctx, 'accounting.journal.post', true),
      input,
    );
  }

  async mutate(
    ctx: AuthenticatedRequestContext,
    action: Exclude<WorkflowAction, 'start_post' | 'reconcile'>,
    id: string | null,
    input: object,
  ) {
    const scope = requireJournalCompany(
      ctx,
      mutationPermissions[action],
      action === 'approve' || action === 'reject',
    );
    if (id) requireResource(await this.repository.find(scope, id));
    const result = await this.repository.mutate(scope, action, id, input);
    return {
      workflow: result.workflow,
      ...(result.reviewId
        ? {
            review: requireResource(
              await this.repository.review(scope, result.workflow.id, result.reviewId),
            ),
          }
        : {}),
    };
  }

  async post(ctx: AuthenticatedRequestContext, id: string, input: JournalMutation) {
    const scope = requireJournalCompany(ctx, mutationPermissions.start_post, true);
    requireResource(await this.repository.find(scope, id));
    const result = await this.repository.mutate(scope, 'start_post', id, input);
    if (!result.command) throw outcomeUnknown();
    try {
      const receipt = result.shouldPost
        ? await this.posting.execute(ctx, result.command)
        : await this.posting.reconcile(ctx, result.command);
      if (!receipt) throw outcomeUnknown();
      return { workflow: requireResource(await this.repository.find(scope, id)), receipt };
    } catch (error) {
      if (error instanceof PostingOutcomeUnknownError) throw outcomeUnknown();
      throw error;
    }
  }

  async reconcile(ctx: AuthenticatedRequestContext, id: string, operationId: string) {
    const scope = requireJournalCompany(ctx, mutationPermissions.reconcile, true);
    const result = await this.repository.mutate(scope, 'reconcile', id, { operationId });
    if (!result.receipt && result.workflow.status === 'posting') throw outcomeUnknown();
    return {
      workflow: result.workflow,
      outcome: result.receipt ? ('committed' as const) : ('absent' as const),
      receipt: result.receipt ?? null,
    };
  }

  list(ctx: AuthenticatedRequestContext, page: WorkflowPageQuery) {
    return this.repository.list(requireJournalCompany(ctx, 'accounting.ledger.read'), page);
  }

  receiveRegister(ctx: AuthenticatedRequestContext, query: ReceiveVoucherQuery) {
    return this.repository.receiveRegister(
      requireJournalCompany(ctx, 'accounting.ledger.read'),
      query,
    );
  }

  receiveOptions(ctx: AuthenticatedRequestContext) {
    return this.repository.receiveOptions(requireJournalCompany(ctx, 'accounting.ledger.read'));
  }

  contraAccounts(ctx: AuthenticatedRequestContext, query: ContraAccountQuery) {
    requireJournalCompany(ctx, 'accounting.journal.create');
    return this.repository.contraAccounts(
      requireJournalCompany(ctx, 'accounting.account.read'),
      query,
    );
  }

  async approvalContext(ctx: AuthenticatedRequestContext, id: string) {
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    return requireResource(await this.repository.approvalContext(scope, id));
  }

  async detail(ctx: AuthenticatedRequestContext, id: string) {
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    const workflow = requireResource(await this.repository.find(scope, id));
    return {
      workflow,
      currentRevision: requireResource(
        await this.repository.revision(scope, id, workflow.revision),
      ),
    };
  }

  async revision(ctx: AuthenticatedRequestContext, id: string, number: number) {
    return requireResource(
      await this.repository.revision(
        requireJournalCompany(ctx, 'accounting.ledger.read'),
        id,
        number,
      ),
    );
  }

  async review(ctx: AuthenticatedRequestContext, id: string, reviewId: string) {
    return requireResource(
      await this.repository.review(
        requireJournalCompany(ctx, 'accounting.ledger.read'),
        id,
        reviewId,
      ),
    );
  }

  async history(ctx: AuthenticatedRequestContext, id: string, page: WorkflowPageQuery) {
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    requireResource(await this.repository.find(scope, id));
    return this.repository.history(scope, id, page);
  }
}
