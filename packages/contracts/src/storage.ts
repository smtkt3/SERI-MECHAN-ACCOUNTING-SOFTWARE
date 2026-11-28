/**
 * Financial Document Storage architectural contracts (ADR-019).
 * Backed by private Supabase Storage buckets with authoritative metadata
 * and SHA-256 checksums stored in PostgreSQL (Module 27, Phase 02+).
 */

export const MAX_SIGNED_URL_TTL_SECONDS = 300;

export const ALLOWED_FINANCIAL_DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/json',
  'application/xml',
] as const;

export type AllowedFinancialDocumentMimeType =
  (typeof ALLOWED_FINANCIAL_DOCUMENT_MIME_TYPES)[number];

export interface DocumentStorageConfigContract {
  readonly supabaseUrl: string | undefined;
  readonly privateBucketName: string;
  readonly maxSignedUrlTtlSeconds: number;
  readonly isConfigured: boolean;
}

export interface DocumentEvidenceMetadata {
  readonly documentId: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly storageBucket: string;
  readonly objectKey: string;
  readonly sha256Hex: string;
  readonly mimeType: AllowedFinancialDocumentMimeType;
  readonly byteSize: number;
  readonly uploadedByUserId: string;
  readonly retentionUntilIsoDate: string;
  readonly legalHold: boolean;
}

export interface SignedUrlResult {
  readonly url: string;
  readonly expiresAtIso: string;
  readonly objectKey: string;
}

export interface DocumentStoragePort {
  createSignedUploadUrl(params: {
    readonly tenantId: string;
    readonly companyId: string;
    readonly objectKey: string;
    readonly mimeType: AllowedFinancialDocumentMimeType;
    readonly ttlSeconds: number;
  }): Promise<SignedUrlResult>;

  createSignedDownloadUrl(params: {
    readonly tenantId: string;
    readonly companyId: string;
    readonly objectKey: string;
    readonly ttlSeconds: number;
  }): Promise<SignedUrlResult>;
}
