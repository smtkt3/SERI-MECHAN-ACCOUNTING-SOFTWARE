import { it, expect } from 'vitest';
import { classify, safeText } from '../../shared/seri-model';
it('bounds suggestion work without consulting a provider', () => {
  const started = performance.now();
  for (let i = 0; i < 250; i++) {
    expect(classify('payment collections')).toBe('Collections');
    expect(classify('unpaid accounts', true)).toBe('Unpaid');
    expect(safeText('tickets ' + 'x'.repeat(160))).toBe(false);
  }
  expect(performance.now() - started).toBeLessThan(3000);
});
it('rejects instructions and identifiers before matching', () => {
  for (const input of [
    'password',
    'send cash',
    'phone number',
    'আগামী বছর',
    'delete',
    'post tickets',
    'staff salaries',
    'branch data',
    '123-456',
    '<script>',
    'test@invalid.local',
  ])
    expect(safeText(input)).toBe(false);
});
