import { createHash, randomBytes } from 'node:crypto';

/**
 * Pure domain helpers for single-use onboarding invitation tokens (Phase 03 Section 21).
 * Raw opaque tokens are NEVER persisted in PostgreSQL — only their SHA-256 hex digest is stored.
 */
export function generateOpaqueInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
}

export function normalizeInvitationEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function computeInvitationExpiry(expiresInHours: number, now: Date = new Date()): Date {
  return new Date(now.getTime() + expiresInHours * 3_600_000);
}
