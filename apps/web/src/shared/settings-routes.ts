import { accessSections } from '@erp/contracts';
import { editions, settingsPolicyPath } from './edition';

// Section grants are persisted under the original keys, independently of the URL.
export function settingsSectionKey(path: string) {
  if (path === '/settings/bd-vat' || path === '/settings#bd-vat')
    return settingsPolicyPath(path, editions.BD);
  if (!path.startsWith('/settings/')) return path;
  const id = path.slice('/settings/'.length).split(/[?#]/)[0];
  if (!id) return '/settings';
  if (id === 'action-centre') return '/exceptions';
  if (id === 'integrations') return '/settings';
  if (id === 'sounds') return '/settings#sign-in';
  if (id === 'currencies') return '/settings/currencies';
  return id === 'bd-vat' ? '/settings#myinvois' : '/settings#' + id;
}

export function settingsHref(path: string, bangladesh: boolean) {
  if (path === '/settings#settings-overview') return '/settings';
  if (path === '/settings#payroll') return '/payroll/settings';
  if (bangladesh && (path === '/settings#myinvois' || path === '/settings/myinvois'))
    return '/settings/bd-vat';
  return path.replace(/^\/settings#/, '/settings/');
}

const legacySections = new Set(accessSections.map(({ path }) => path));
export function legacySettingsPage(fragment: string, bangladesh: boolean) {
  if (bangladesh && fragment === '#bd-vat') return '/settings/bd-vat';
  const key = '/settings' + fragment;
  return fragment && legacySections.has(key) ? settingsHref(key, bangladesh) : undefined;
}
