import { Injectable } from '@nestjs/common';
import type {
  CapturedInvitationEmail,
  InvitationDeliveryPort,
} from '../application/identity-repository.port';

/**
 * Local in-memory invitation capture adapter (Phase 03 Section 21).
 * Never transmits real emails and never exposes raw invitation tokens in Pino logs.
 * Hosted Supabase / transactional email delivery activates only after explicit approval (Phase 03A+).
 */
@Injectable()
export class LocalInvitationEmailAdapter implements InvitationDeliveryPort {
  private readonly captured: CapturedInvitationEmail[] = [];

  async deliverLocalInvitation(message: CapturedInvitationEmail): Promise<void> {
    this.captured.push(message);
    await Promise.resolve();
  }

  getCapturedInvitations(): readonly CapturedInvitationEmail[] {
    return [...this.captured];
  }

  clearCaptured(): void {
    this.captured.length = 0;
  }
}
