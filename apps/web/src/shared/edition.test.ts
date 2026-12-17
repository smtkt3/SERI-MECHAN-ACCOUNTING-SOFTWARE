import { describe, expect, it } from 'vitest';
import { editions, localMinute, settingsPolicyPath } from './edition';
import { localDay } from './format';

describe('workspace editions', () => {
  it('uses the respective business date across different midnight boundaries', () => {
    const instant = '2026-12-16T16:15:00.000Z';
    expect(localDay(editions.MY.timezone, new Date(instant))).toBe('2026-12-17');
    expect(localDay(editions.BD.timezone, new Date(instant))).toBe('2026-12-16');
    expect(localMinute(instant, editions.MY)).toBe('2026-12-17T00:15');
    expect(localMinute(instant, editions.BD)).toBe('2026-12-16T22:15');
    for (const region of Object.values(editions)) {
      expect(new Date(localMinute(instant, region) + ':00' + region.offset).toISOString()).toBe(
        instant,
      );
    }
  });

  it('keeps the existing tax permission for the localised link and page', () => {
    for (const path of ['/settings/bd-vat', '/settings#bd-vat']) {
      expect(settingsPolicyPath(path, editions.BD)).toBe('/settings#myinvois');
      expect(settingsPolicyPath(path, editions.MY)).toBe(path);
    }
    expect(settingsPolicyPath('/settings#staff', editions.BD)).toBe('/settings#staff');
  });
});
