export const staffDomain = '@bd.serimechan.localhost';
const names = new Set([
  'bd-admin',
  'bd-payroll-reviewer',
  'bd-payroll-treasury',
  'bd-voucher-reviewer-1',
  'bd-voucher-reviewer-2',
]);

export function staffUsername(value: unknown, emailOnly = false) {
  if (typeof value !== 'string') return null;
  const login = value.trim().toLowerCase();
  if (emailOnly && !login.endsWith(staffDomain)) return null;
  const name = login.endsWith(staffDomain) ? login.slice(0, -staffDomain.length) : login;
  return names.has(name) ? name : null;
}
