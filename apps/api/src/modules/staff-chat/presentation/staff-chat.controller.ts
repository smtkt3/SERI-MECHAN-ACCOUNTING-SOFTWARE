import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { staffChatRequestSchema, type StaffChatRequest } from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { StaffChatService } from '../application/staff-chat.service';

@ApiTags('Staff chat')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'operations/chat', version: '1' })
export class StaffChatController {
  constructor(private readonly chat: StaffChatService) {}
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary: 'Refresh private staff conversations or send a message',
    description:
      'Private messages, groups, replies, reactions, inline image or text download. Group recipients are fixed. Sync returns the visible directory and up to 50 messages before the optional sequence. Seen acknowledges only displayed messages. Retry a send with the same client ID and payload.',
  })
  exchange(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(staffChatRequestSchema)) input: StaffChatRequest,
  ) {
    return this.chat.exchange(ctx, input);
  }
}
