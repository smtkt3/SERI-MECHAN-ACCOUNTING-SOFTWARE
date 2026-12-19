import { z } from 'zod';
import { OffsetPaginationQuerySchema } from './pagination';
import type { RoleAssignmentDto } from './iam';

export const workspaceWorkflows = [
  'account',
  'agent',
  'agent-statement',
  'asset',
  'balance-sheet',
  'carrier',
  'cash-book',
  'cash-customer',
  'cash-flow',
  'cheque-deposit',
  'cheque-payment',
  'cheque-receive',
  'compare',
  'contra',
  'customer',
  'events',
  'fiscal-year',
  'dashboard',
  'hotel',
  'hotel-invoice',
  'incentive-invoice',
  'profit-loss',
  'journal',
  'payment',
  'quotation',
  'receipt',
  'receipt-voucher',
  'receipts-payments',
  'receive',
  'refund',
  'refund-compare',
  'register',
  'route',
  'sector',
  'source',
  'supplier',
  'source-statement',
  'tax-invoice',
  'accessibility',
  'general-statement',
  'setting',
  'trial-balance',
] as const;
export const workspaceWorkflowSchema = z.enum(workspaceWorkflows);
export type WorkspaceWorkflow = z.infer<typeof workspaceWorkflowSchema>;

export const workspaceEventFieldsSchema = z.strictObject({
  name: z.string().trim().min(2).max(120),
  workflow: workspaceWorkflowSchema.nullable(),
});
export const workspaceEventUpdateSchema = workspaceEventFieldsSchema.extend({
  version: z.number().int().positive(),
});
export const workspaceEventQuerySchema = OffsetPaginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  linked: z.enum(['true', 'false']).optional(),
});
export type WorkspaceEventFields = z.infer<typeof workspaceEventFieldsSchema>;
export type WorkspaceEventUpdate = z.infer<typeof workspaceEventUpdateSchema>;
export type WorkspaceEventQuery = z.infer<typeof workspaceEventQuerySchema>;
export interface WorkspaceEvent {
  id: string;
  name: string;
  workflow: WorkspaceWorkflow | null;
  version: number;
}
export interface CompanyUserAccess {
  permissions?: readonly string[];
  membershipStatus: 'invited' | 'active' | 'suspended' | 'revoked';
  assignments: readonly RoleAssignmentDto[];
}
