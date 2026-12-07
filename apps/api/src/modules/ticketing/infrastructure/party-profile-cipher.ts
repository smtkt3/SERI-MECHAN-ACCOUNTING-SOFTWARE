import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { partyProfileSchema, type PartyProfile } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';

export class PartyProfileCipher {
  private readonly key: Buffer;

  constructor(hex: string | undefined) {
    if (!hex)
      throw new DomainRuleViolationError({
        statusCode: 503,
        code: 'MASTER_PROFILE_UNAVAILABLE',
        slug: 'master-profile-unavailable',
        message: 'Private profile encryption is unavailable.',
      });
    this.key = Buffer.from(hex, 'hex');
  }

  fingerprint(profile: PartyProfile) {
    return createHmac('sha256', this.key)
      .update('party-profile:v1\0')
      .update(JSON.stringify(profile))
      .digest('hex');
  }

  seal(profile: PartyProfile, binding: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(binding));
    const value = Buffer.concat([cipher.update(JSON.stringify(profile), 'utf8'), cipher.final()]);
    return 'v1.' + Buffer.concat([nonce, cipher.getAuthTag(), value]).toString('base64url');
  }

  open(sealed: string, binding: string) {
    try {
      if (!sealed.startsWith('v1.')) throw new Error('Unsupported profile envelope.');
      const value = Buffer.from(sealed.slice(3), 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', this.key, value.subarray(0, 12));
      cipher.setAAD(Buffer.from(binding));
      cipher.setAuthTag(value.subarray(12, 28));
      const decoded: unknown = JSON.parse(
        Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8'),
      );
      return partyProfileSchema.parse(decoded);
    } catch {
      throw new DomainRuleViolationError({
        statusCode: 503,
        code: 'MASTER_PROFILE_UNAVAILABLE',
        slug: 'master-profile-unavailable',
        message: 'Private profile details could not be opened.',
      });
    }
  }
}
