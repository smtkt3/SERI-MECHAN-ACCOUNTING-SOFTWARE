import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type { MyInvoisStatusClient } from '../application/myinvois-status.service';

const sandboxOrigin = 'https://preprod-api.myinvois.hasil.gov.my';
const configuration = z.strictObject({
  tenantId: z.uuid(),
  companyId: z.uuid(),
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().min(1).max(512),
  issuerTin: z.string().regex(/^[A-Z0-9]{3,40}$/),
});
type Configuration = z.infer<typeof configuration>;

const access = z.object({
  access_token: z.string().min(1).max(8192),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(24 * 3600),
});
const submission = z.object({
  submissionUid: z.string(),
  documentSummary: z
    .array(
      z.object({
        uuid: z.string(),
        internalId: z.string(),
        issuerTin: z.string(),
        typeName: z.string(),
        status: z.enum(['Submitted', 'Valid', 'Invalid', 'Cancelled']),
      }),
    )
    .max(100),
});

function unavailable(code: string, message: string, statusCode = 503): never {
  throw new DomainRuleViolationError({
    code,
    message,
    statusCode,
    slug: code.toLowerCase().replaceAll('_', '-'),
  });
}

@Injectable()
export class MyInvoisSandboxClient implements MyInvoisStatusClient {
  private readonly binding?: Configuration;
  private token?: { value: string; expiresAt: number };
  private acquiring?: Promise<string>;
  private retryAfter = 0;

  constructor(
    config: ApiConfigService,
    private readonly db: DatabaseLifecycleService,
  ) {
    const raw = config.raw.MYINVOIS_SANDBOX_PROFILE;
    if (raw) {
      try {
        this.binding = configuration.parse(JSON.parse(raw));
      } catch {
        throw new Error('Invalid MYINVOIS_SANDBOX_PROFILE configuration.');
      }
    }
  }

  async status(input: {
    tenantId: string;
    companyId: string;
    actorId: string;
    invoiceNumber: string;
    submissionUid: string;
    documentUid: string;
  }) {
    const binding = this.binding;
    if (binding?.tenantId !== input.tenantId || binding.companyId !== input.companyId) {
      unavailable(
        'MYINVOIS_SANDBOX_UNCONFIGURED',
        'Connect sandbox credentials for this company to check the portal.',
      );
    }
    const scope = {
      tenantId: input.tenantId,
      companyId: input.companyId,
      actorId: input.actorId,
      scopeLevel: 'company' as const,
    };
    await this.db.runInTenantTransaction(scope, async (tx) => {
      const where = {
        tenantId_companyId: { tenantId: scope.tenantId, companyId: scope.companyId },
      };
      const edition = await tx.companyEdition.findUnique({ where, select: { edition: true } });
      const settings = await tx.companyPortalSettings.findUnique({
        where,
        select: { myInvoisEnvironment: true },
      });
      if (edition?.edition === 'BD' || settings?.myInvoisEnvironment === 'production')
        unavailable(
          'MYINVOIS_SANDBOX_ONLY',
          'Select MyInvois Sandbox for an eligible Malaysian company.',
          403,
        );
    });

    const token = await this.authorize(binding);
    const response = await this.fetchJson(
      sandboxOrigin +
        '/api/v1.0/documentsubmissions/' +
        encodeURIComponent(input.submissionUid) +
        '?pageNo=1&pageSize=100',
      { headers: { Authorization: 'Bearer ' + token } },
    );
    const result = submission.safeParse(response);
    if (!result.success)
      unavailable('MYINVOIS_INVALID_RESPONSE', 'MyInvois returned an unexpected response.');
    const match =
      result.data.submissionUid === input.submissionUid &&
      result.data.documentSummary.find(
        (document) =>
          document.uuid === input.documentUid &&
          document.internalId === input.invoiceNumber &&
          document.issuerTin === binding.issuerTin &&
          document.typeName.toLowerCase() === 'invoice',
      );
    if (!match) {
      unavailable(
        'MYINVOIS_DOCUMENT_MISMATCH',
        'The document does not match this invoice in the returned submission.',
        404,
      );
    }
    return {
      submissionUid: input.submissionUid,
      documentUid: input.documentUid,
      status: match.status,
      checkedAt: new Date().toISOString(),
    };
  }

  private async authorize(binding: Configuration) {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    if (this.acquiring) return this.acquiring;
    if (Date.now() < this.retryAfter)
      unavailable('MYINVOIS_TRY_LATER', 'Wait a minute before retrying MyInvois authentication.');
    this.acquiring = this.requestAccess(binding);
    try {
      return await this.acquiring;
    } catch (error) {
      this.retryAfter = Date.now() + 60_000;
      throw error;
    } finally {
      this.acquiring = undefined;
    }
  }

  private async requestAccess(binding: Configuration) {
    const response = await this.fetchJson(sandboxOrigin + '/connect/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: binding.clientId,
        client_secret: binding.clientSecret,
        grant_type: 'client_credentials',
      }),
    });
    const result = access.safeParse(response);
    if (!result.success)
      unavailable(
        'MYINVOIS_INVALID_RESPONSE',
        'MyInvois returned an unexpected authentication response.',
      );
    const { access_token, expires_in } = result.data;
    this.token = {
      value: access_token,
      expiresAt: Date.now() + Math.max(0, expires_in - 30) * 1000,
    };
    return this.token.value;
  }

  private async fetchJson(url: string, init: RequestInit) {
    try {
      const response = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      if (response.status === 401) this.token = undefined;
      if (response.ok) return await response.json();
    } catch {
      // Provider details can contain taxpayer identifiers and credentials.
    }
    unavailable(
      'MYINVOIS_REQUEST_FAILED',
      'MyInvois Sandbox could not complete this check. Verify the portal settings and try again.',
    );
  }
}
