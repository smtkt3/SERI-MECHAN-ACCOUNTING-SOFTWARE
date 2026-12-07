import type {
  ExceptionAction,
  ExceptionDetail,
  ExceptionListQuery,
  ExceptionPage,
  ExceptionPolicy,
  ExceptionPolicyUpdate,
  ExceptionRow,
  ExceptionScanResult,
  ExceptionSummary,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const EXCEPTION_REPOSITORY = Symbol('EXCEPTION_REPOSITORY');

export interface ExceptionPort {
  page(ctx: AuthenticatedRequestContext, query: ExceptionListQuery): Promise<ExceptionPage>;
  summary(ctx: AuthenticatedRequestContext): Promise<ExceptionSummary>;
  detail(ctx: AuthenticatedRequestContext, id: string): Promise<ExceptionDetail>;
  exportRows(ctx: AuthenticatedRequestContext, query: ExceptionListQuery): Promise<ExceptionRow[]>;
  edit(
    ctx: AuthenticatedRequestContext,
    id: string,
    action: ExceptionAction,
  ): Promise<ExceptionDetail>;
  scan(ctx: AuthenticatedRequestContext): Promise<ExceptionScanResult>;
  policy(
    ctx: AuthenticatedRequestContext,
    update?: ExceptionPolicyUpdate,
  ): Promise<ExceptionPolicy>;
}
