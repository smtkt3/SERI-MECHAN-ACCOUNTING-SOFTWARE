import { Controller, Get, Header } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { RuntimeDiagnostics } from '@erp/contracts';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { DiagnosticsService } from '../application/diagnostics.service';

@ApiTags('Company operations')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'operations/diagnostics', version: '1' })
export class DiagnosticsController {
  constructor(private readonly diagnostics: DiagnosticsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('security.audit.read')
  @ApiOperation({
    summary:
      'Read bounded, company-scoped API and database timings, failures and reminder activity',
    description:
      'Requires company audit read and Developer Hub permissions. Journal checks require additional ledger read access.',
  })
  read(@CurrentAuth() ctx: AuthenticatedRequestContext): Promise<RuntimeDiagnostics> {
    return this.diagnostics.read(ctx);
  }
}
