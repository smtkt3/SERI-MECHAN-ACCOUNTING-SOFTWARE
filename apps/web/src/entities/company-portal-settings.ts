import type { CompanyPortalSettings } from '@erp/contracts';
import { useCompanyQuery } from './company-session';

export const portalSettingsPath = 'integrations/portal-settings';

export function useCompanyPortalSettings(enabled = true) {
  return useCompanyQuery<CompanyPortalSettings>(portalSettingsPath, {}, enabled);
}
