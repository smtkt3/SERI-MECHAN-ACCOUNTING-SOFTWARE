import { describe, expect, it, vi } from 'vitest';
import type { ApiConfigService } from '../src/config/api-config.service';
import type { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../src/modules/accounting';
import { PrismaTicketingRepository } from '../src/modules/ticketing/infrastructure/prisma-ticketing.repository';

const companyScope: ResolvedCompanyAccountingContext = {
  tenantId: '01937000-0000-7000-8000-000000000001',
  companyId: '01937000-0000-7000-8000-000000000002',
  actorUserId: '01937000-0000-7000-8000-000000000003',
  actorSubject: 'synthetic-catalog-reader',
  correlationId: 'catalog-retry-test',
  mfaLevel: 'aal1',
  roleCodes: [],
};
const timeout = Object.assign(new Error('Transaction start timed out'), { code: 'P2028' });
const result = { sources: [], routes: [], carriers: [], sectors: [] };
function repository() {
  const runInTenantTransaction = vi.fn();
  const db = { runInTenantTransaction } as unknown as DatabaseLifecycleService;
  return {
    runInTenantTransaction,
    repo: new PrismaTicketingRepository(db, {} as ApiConfigService),
  };
}

describe('receipt catalog timeouts', () => {
  it('retries a short read timeout once with a smaller budget', async () => {
    const { runInTenantTransaction, repo } = repository();
    runInTenantTransaction.mockRejectedValueOnce(timeout).mockResolvedValueOnce(result);

    await expect(repo.master(companyScope, 'receipt-options', {})).resolves.toEqual(result);
    expect(runInTenantTransaction).toHaveBeenCalledTimes(2);
    expect(runInTenantTransaction.mock.calls[1]?.[2]).toEqual({
      isolationLevel: 'ReadCommitted',
      maxWaitMs: 2_000,
      timeoutMs: 8_000,
    });
  });

  it('returns a temporary-unavailability error when both catalog reads time out', async () => {
    const { runInTenantTransaction, repo } = repository();
    runInTenantTransaction.mockRejectedValue(timeout);

    await expect(repo.master(companyScope, 'list', { kind: 'source' })).rejects.toMatchObject({
      statusCode: 503,
      code: 'TICKET_CATALOG_BUSY',
    });
    expect(runInTenantTransaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry a master entry save', async () => {
    const { runInTenantTransaction, repo } = repository();
    runInTenantTransaction.mockRejectedValue(timeout);

    await expect(repo.master(companyScope, 'edit', {})).rejects.toThrow();
    expect(runInTenantTransaction).toHaveBeenCalledTimes(1);
  });
});
