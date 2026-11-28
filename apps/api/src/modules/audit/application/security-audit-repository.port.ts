import type {
  OffsetPaginatedResult,
  SecurityAuditEventDto,
  SecurityAuditQuery,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const SECURITY_AUDIT_REPOSITORY = Symbol('SECURITY_AUDIT_REPOSITORY');

export interface SecurityAuditRepositoryPort {
  listSecurityEvents(
    ctx: AuthenticatedRequestContext,
    query: SecurityAuditQuery,
  ): Promise<OffsetPaginatedResult<SecurityAuditEventDto>>;
}
