import type { ResolvedCompanyAccountingContext } from '../../accounting';

export const TICKET_REPOSITORY = Symbol('TICKET_REPOSITORY');
export type TicketMasterMode = 'list' | 'create' | 'operation';
export type TicketWrite =
  | 'party-create'
  | 'party-edit'
  | 'party-disable'
  | 'create'
  | 'revise'
  | 'check'
  | 'submit'
  | 'approve'
  | 'post'
  | 'cancel';
export type TicketRead =
  | 'document'
  | 'documents'
  | 'operation'
  | 'lookups'
  | 'open-items'
  | 'dashboard'
  | 'receivables'
  | 'payables'
  | 'statement';

export interface TicketMutationResult {
  id: string;
  journalId?: string;
  replayed?: boolean;
}
export interface TicketingRepository {
  master(
    scope: ResolvedCompanyAccountingContext,
    mode: TicketMasterMode,
    input: object,
  ): Promise<unknown>;
  write(
    scope: ResolvedCompanyAccountingContext,
    action: TicketWrite,
    id: string | null,
    input: object,
  ): Promise<TicketMutationResult>;
  read(
    scope: ResolvedCompanyAccountingContext,
    view: TicketRead,
    id: string | null,
    input: object,
  ): Promise<unknown>;
}
