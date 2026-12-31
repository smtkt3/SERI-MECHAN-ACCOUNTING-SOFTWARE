import { allowsSection, type ControlResult } from '@erp/contracts';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { allowed, cashTotal } from './model';

export function printScope(caps: Parameters<typeof allowed>[0]) {
  if (!allowed(caps, 'daily-cash') || !allowsSection(caps.sectionAccess, '/cash-book', 'print'))
    return null;
  const view = caps.branchView;
  if (!view?.id) return 'All branches';
  const branch = view.choices.find((item) => item.id === view.id);
  return branch ? branch.code + ' · ' + branch.name : null;
}

export function closingSnapshot(data: ControlResult, day: string) {
  if (data.area !== 'daily-cash' || !data.rows.length) throw Error('Cash accounts unavailable');
  const { rows } = data;
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw Error('Duplicate cash account');
  const staff = new Map(data.staff.map((item) => [item.id, item.name]));
  const label = (id: string | null) => (id ? (staff.get(id) ?? 'Unavailable') : '—');
  const accounts = rows.map((row) => {
    if (
      row.day !== day ||
      !decimal('0')
        .plus(row.opening)
        .plus(row.received)
        .minus(row.paid)
        .plus(row.adjustment)
        .eq(row.expected)
    )
      throw Error('Cash total mismatch');
    const changed = row.state === 'Changed';
    if (
      !changed &&
      (row.counted === null
        ? row.variance !== null
        : row.variance === null ||
          !decimal('0').plus(row.counted).minus(row.expected).eq(row.variance))
    )
      throw Error('Count mismatch');
    return {
      ...row,
      current: !changed && row.counted !== null,
      countedBy: label(row.maker),
      handedTo: label(row.staff),
    };
  });
  const counted = accounts.filter((r) => r.current);
  return {
    accounts,
    count: counted.length,
    approved: accounts.filter((r) => r.current && r.state === 'Approved').length,
    opening: cashTotal(rows.map((r) => r.opening)),
    received: cashTotal(rows.map((r) => r.received)),
    paid: cashTotal(rows.map((r) => r.paid)),
    adjustment: cashTotal(rows.map((r) => r.adjustment)),
    expected: cashTotal(rows.map((r) => r.expected)),
    counted: counted.length ? cashTotal(counted.flatMap((r) => r.counted ?? [])) : '—',
    variance: counted.length ? cashTotal(counted.flatMap((r) => r.variance ?? [])) : '—',
  };
}
