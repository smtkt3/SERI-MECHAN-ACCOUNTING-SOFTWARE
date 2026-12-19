import type {
  CurrentUserProfileDto,
  CompanyLocale,
  SectionAccess,
  BranchView,
  WorkspaceAuthenticatorState,
} from '@erp/contracts';
import type { CompanyScope } from '@/shared/api';
export type Profile = CurrentUserProfileDto;
export interface Company {
  id: string;
  tenantId: string;
  legalName: string;
  code: string;
  baseCurrency: string;
  status: string;
}
export interface Capabilities {
  companyLocale?: CompanyLocale;
  branchView?: BranchView;
  sectionAccess?: SectionAccess;
  activeScope: Profile['activeScope'];
  mfaLevel: Profile['mfaLevel'];
  authenticator?: WorkspaceAuthenticatorState;
  roles: string[];
  permissions: string[];
}
export interface WorkspaceStartup {
  profile: Profile;
  companies: { items: Company[] };
  capabilities?: Capabilities;
}
export interface WorkspaceScope {
  generation: string;
  profile: Profile;
  company: Company;
  scope: CompanyScope;
  caps: Capabilities;
  timezone: string;
}
export interface Readiness {
  checks: readonly { code: string; severity: string; passed: boolean }[];
}
export const workflowPath = 'accounting/journal-workflows';
export const ledgerPath = 'accounting/ledger';
export const companyPath = (company: Company) =>
  '/workspace/' + company.tenantId + '/' + company.id;

export function workspaceAssuranceSatisfied(caps: Capabilities) {
  return (
    caps.mfaLevel === 'aal2' || (caps.mfaLevel === 'aal1' && caps.authenticator?.mode === 'off')
  );
}
