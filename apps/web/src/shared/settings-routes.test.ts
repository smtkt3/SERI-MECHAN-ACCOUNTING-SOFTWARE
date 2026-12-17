import { describe, expect, it } from 'vitest';
import { accessPath, accessSections, allowsPage, emptyAccess } from '@erp/contracts';
import { legacySettingsPage, settingsHref, settingsSectionKey } from './settings-routes';

describe('Settings pages', () => {
  it.each([false, true])('resolves each company page to its existing policy with BD = %s', (bd) => {
    const sections = accessSections.filter((row) => row.path.startsWith('/settings'));
    for (const { path } of sections) {
      const href = settingsHref(path, bd);
      expect(href).not.toContain('#');
      expect(accessPath(settingsSectionKey(href))).toEqual([path, 'view']);
      if (path.startsWith('/settings#'))
        expect(legacySettingsPage(path.slice('/settings'.length), bd)).toBe(href);
    }
  });

  it('separates the overview from staff and provider grants on direct navigation', () => {
    const policy = emptyAccess();
    policy.sections = { '/settings#bsplink': ['view'] };
    for (const path of ['/settings', '/settings/staff', '/settings/myinvois', '/settings/bd-vat']) {
      expect(allowsPage(policy, ...accessPath(settingsSectionKey(path), policy))).toBe(false);
    }
    expect(allowsPage(policy, ...accessPath(settingsSectionKey('/settings/bsplink'), policy))).toBe(
      true,
    );
  });

  it('accepts known bookmarks and ignores arbitrary fragments', () => {
    expect(legacySettingsPage('#payroll', false)).toBe('/payroll/settings');
    expect(legacySettingsPage('#bd-vat', true)).toBe('/settings/bd-vat');
    expect(legacySettingsPage('#myinvois', true)).toBe('/settings/bd-vat');
    for (const fragment of [
      '',
      '#settings-overview',
      '#unknown',
      '#../staff',
      '#//external.invalid',
    ])
      expect(legacySettingsPage(fragment, false)).toBeUndefined();
  });
});
