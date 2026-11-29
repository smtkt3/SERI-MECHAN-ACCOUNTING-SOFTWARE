import { Injectable } from '@nestjs/common';
import type {
  CapturedInvitationEmail,
  InvitationDeliveryOutcome,
  InvitationDeliveryPort,
} from '../application/identity-repository.port';

/**
 * Local in-memory invitation capture adapter (development/test ONLY; prohibited in staging/production).
 * Never transmits real emails and never exposes raw invitation tokens in Pino logs.
 */
@Injectable()
export class LocalInvitationEmailAdapter implements InvitationDeliveryPort {
  private readonly captured: CapturedInvitationEmail[] = [];

  async deliverInvitation(message: CapturedInvitationEmail): Promise<InvitationDeliveryOutcome> {
    this.captured.push(message);
    await Promise.resolve();
    return { providerSyncStatus: 'local_captured' };
  }

  getCapturedInvitations(): readonly CapturedInvitationEmail[] {
    return [...this.captured];
  }

  clearCaptured(): void {
    this.captured.length = 0;
  }
}
