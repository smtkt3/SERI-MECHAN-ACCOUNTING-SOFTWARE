import { Body, Controller, Patch } from '@nestjs/common';
import {
  updateWorkspaceAuthenticatorSchema,
  type UpdateWorkspaceAuthenticator,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  CheckMfaInUseCase,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import { WorkspaceAuthenticatorService } from '../../../core/authorization/workspace-authenticator.service';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';

@Controller({ path: 'workspace-authenticator', version: '1' })
export class WorkspaceAuthenticatorController {
  constructor(private readonly authenticator: WorkspaceAuthenticatorService) {}

  @Patch()
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @CheckMfaInUseCase()
  save(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(updateWorkspaceAuthenticatorSchema))
    input: UpdateWorkspaceAuthenticator,
  ) {
    return this.authenticator.save(ctx, input);
  }
}
