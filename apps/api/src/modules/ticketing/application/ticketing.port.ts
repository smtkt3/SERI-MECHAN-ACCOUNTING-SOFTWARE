import type {
  IurFeed,
  PartyProfileRecord,
  TicketPartyInput,
  CashCustomerQuery,
  TicketCompareDates,
  TicketCompareQuery,
  TicketIssuanceQuery,
  TicketSaleRegisterQuery,
  WalkInSaleCreate,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../accounting';
import type {
  SabreConnectionRef,
  SabreEnsBinding,
  SabreEnsOperation,
  SabreOperation,
} from './sabre.port';

export const TICKET_REPOSITORY = Symbol('TICKET_REPOSITORY');
export type TicketMasterMode =
  | 'list'
  | 'receipt-options'
  | 'create'
  | 'edit'
  | 'operation'
  | 'routine-status'
  | 'routine-save'
  | 'routine-operation';
export type CommercialVoucherMode = 'list' | 'detail' | 'save';
export type TicketCompareMode = 'sources' | 'rows';
export type TicketRefundAction =
  | 'list'
  | 'sources'
  | 'source'
  | 'options'
  | 'detail'
  | 'save'
  | 'discard'
  | 'operation'
  | 'rule'
  | 'save-rule'
  | 'submit'
  | 'approve'
  | 'post'
  | 'withdraw';
export type TicketWrite =
  | 'card-action'
  | 'party-credit'
  | 'receipt-control'
  | 'party-transfer'
  | 'receiving-account'
  | 'collection-policy'
  | 'party-create'
  | 'party-edit'
  | 'party-disable'
  | 'create'
  | 'revise'
  | 'correct-receipt'
  | 'post-change'
  | 'check'
  | 'submit'
  | 'approve'
  | 'post'
  | 'withdraw'
  | 'cancel';
export type TicketRead =
  | 'party-transfers'
  | 'card-options'
  | 'card-settings'
  | 'card-register'
  | 'card-operation'
  | 'credits'
  | 'receipt-controls'
  | 'document'
  | 'documents'
  | 'operation'
  | 'lookups'
  | 'supplier-items'
  | 'collection-source'
  | 'collection-sources'
  | 'open-items'
  | 'dashboard'
  | 'receivables'
  | 'payables'
  | 'statement';

export interface TicketMutationResult {
  id: string;
  documentNumber?: string;
  journalId?: string;
  approvalRequestId?: string;
  replayed?: boolean;
}
export interface TicketingRepository {
  commercialVoucher(
    scope: ResolvedCompanyAccountingContext,
    mode: CommercialVoucherMode,
    input: object,
  ): Promise<unknown>;
  refund(
    scope: ResolvedCompanyAccountingContext,
    action: TicketRefundAction,
    id: string | null,
    input: object,
  ): Promise<unknown>;
  iur(
    scope: ResolvedCompanyAccountingContext,
    feed: IurFeed,
    operation: 'receive' | 'list' | 'detail' | 'draft',
    input: object,
  ): Promise<unknown>;
  sabreEns(
    scope: ResolvedCompanyAccountingContext,
    connection: SabreConnectionRef,
    binding: SabreEnsBinding,
    action: SabreEnsOperation,
    input: object,
  ): Promise<unknown>;
  sabre(
    scope: ResolvedCompanyAccountingContext,
    connection: SabreConnectionRef,
    action: SabreOperation,
    input: object,
  ): Promise<unknown>;
  salesRegister(
    scope: ResolvedCompanyAccountingContext,
    query: TicketSaleRegisterQuery,
  ): Promise<unknown>;
  findCashCustomers(
    scope: ResolvedCompanyAccountingContext,
    text: string,
    byPhone: boolean,
  ): Promise<unknown>;
  cashCustomerProfile(
    scope: ResolvedCompanyAccountingContext,
    customerId: string,
    cursor?: string,
  ): Promise<unknown>;
  cashCustomers(
    scope: ResolvedCompanyAccountingContext,
    query: CashCustomerQuery,
  ): Promise<unknown>;
  ticketIssuance(
    scope: ResolvedCompanyAccountingContext,
    query: TicketIssuanceQuery,
  ): Promise<unknown>;
  receiptPermissions(
    scope: ResolvedCompanyAccountingContext,
    mode: 'save' | 'read' | 'report' | 'ack',
    input: object,
  ): Promise<unknown>;
  ticketPricing(
    scope: ResolvedCompanyAccountingContext,
    mode: 'save' | 'read' | 'statement',
    input: object,
  ): Promise<unknown>;
  reportDefaults(scope: ResolvedCompanyAccountingContext): Promise<unknown>;
  compare(
    scope: ResolvedCompanyAccountingContext,
    mode: TicketCompareMode,
    query: TicketCompareQuery,
  ): Promise<unknown>;
  compareRefunds(
    scope: ResolvedCompanyAccountingContext,
    dates: TicketCompareDates,
  ): Promise<unknown>;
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
  createWalkInSale(
    scope: ResolvedCompanyAccountingContext,
    input: WalkInSaleCreate,
  ): Promise<TicketMutationResult>;
  writeParty(
    scope: ResolvedCompanyAccountingContext,
    id: string | null,
    input: TicketPartyInput,
    masterEntry: boolean,
  ): Promise<TicketMutationResult>;
  readPartyProfile(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    masterEntry: boolean,
  ): Promise<PartyProfileRecord>;
  read(
    scope: ResolvedCompanyAccountingContext,
    view: TicketRead,
    id: string | null,
    input: object,
  ): Promise<unknown>;
}
