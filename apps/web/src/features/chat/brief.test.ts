import { it, expect } from 'vitest';
import { dueBrief, preferenceKey, loadPreference } from '../../shared/daily-brief';
const both = loadPreference('{"times":["09:00","18:00","23:00"],"read":""}');
const my = 'Asia/Kuala_Lumpur',
  bd = 'Asia/Dhaka';
it('handles both company clocks, the two daily slots, catch-up and midnight', () => {
  const check = (time: string, zone = my, read = '') =>
    dueBrief(zone, { ...both, read }, new Date('2027-01-01T' + time + ':00Z'));
  expect(check('00:59')).toBe('');
  expect(check('01:00')).toBe('2027-01-01T09:00');
  expect(check('01:00', bd)).toBe('');
  expect(check('03:00', bd)).toBe('2027-01-01T09:00');
  expect(check('09:59', my, '2027-01-01T09:00')).toBe('');
  expect(check('10:00', my, '2027-01-01T09:00')).toBe('2027-01-01T18:00');
  expect(check('12:00', bd)).toBe('2027-01-01T18:00');
  expect(check('15:57', my, '2027-01-01T18:00')).toBe('');
  expect(check('16:00')).toBe('');
});
it('keeps schedules opt-in, scoped to the current operator and free from report data', () => {
  expect(
    new Set([
      preferenceKey('x', 'a', '1'),
      preferenceKey('y', 'a', '1'),
      preferenceKey('x', 'a', '2'),
      preferenceKey('x', 'a', '1', 'b'),
      preferenceKey('x', 'z', '1'),
    ]).size,
  ).toBe(5);
  expect(loadPreference('broken').times).toEqual([]);
  expect(loadPreference('{"times":["18:00","bad"],"answer":"hidden"}')).toEqual({
    times: ['18:00'],
    read: '',
  });
  expect(dueBrief(my, loadPreference(null), new Date())).toBe('');
});
