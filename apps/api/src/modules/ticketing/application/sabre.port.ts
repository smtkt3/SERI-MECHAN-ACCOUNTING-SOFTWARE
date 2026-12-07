import type { SabreBooking, SabreCapabilities, SabreErrorCode } from '@erp/contracts';

export const SABRE_PROVIDER = Symbol('SABRE_PROVIDER');
export type SabreConnectionRef = NonNullable<SabreCapabilities['connection']> & {
  credentialVersion: string;
  companyId: string;
  matchDkToPartyCode: boolean;
};
export type SabreConfiguration =
  | { state: 'disabled' }
  | { state: 'invalid'; fields: readonly string[] }
  | { state: 'configured'; connection: SabreConnectionRef };

export interface SabreReadResult {
  booking: SabreBooking | null;
  response: unknown;
  digest: string | null;
  providerCode: string | null;
  error: SabreErrorCode | null;
  authVerified: boolean;
}
export interface SabreProvider {
  readonly configuration: SabreConfiguration;
  booking(tenant: string, confirmationId: string): Promise<SabreReadResult>;
}
export type SabreOperation = 'list' | 'stage' | 'review' | 'diagnostic' | 'create' | 'link';
export type SabreEnsOperation = 'enqueue' | 'status' | 'party' | 'claim' | 'complete';
export interface SabreEnsBinding {
  actor: string;
  subscriptionId: string;
  aliases: Record<string, string>;
}
