import {
  decodeBspOriginal,
  isOwnedBspFixture,
  type BspDocument,
  type BspFeed,
  type bspResult,
} from './bsp';

type Classification = ReturnType<typeof bspResult.parse>;

interface BspDecimalMath {
  addFinancialDecimals(left: string, right: string): { toFixed(scale: number): string };
  compareDecimals(left: string, right: string): number;
}

export function validateBspStatement(s: BspDocument, math: BspDecimalMath): Classification {
  try {
    if (
      s.periodFrom > s.periodTo ||
      Date.parse(s.periodTo) - Date.parse(s.periodFrom) > 365 * 86400000 ||
      s.rows.some((r) => r.date < s.periodFrom || r.date > s.periodTo) ||
      new Set(s.rows.map((r) => r.event)).size !== s.rows.length
    )
      return { state: 'quarantined', reason: 'invalid-layout' };
    const sums = new Map<string, string>();
    for (const row of s.rows)
      sums.set(
        row.currency,
        math.addFinancialDecimals(sums.get(row.currency) ?? '0', row.amount).toFixed(4),
      );
    if (
      s.count !== s.rows.length ||
      sums.size !== Object.keys(s.totals).length ||
      [...sums].some(
        ([k, v]) => s.totals[k] === undefined || math.compareDecimals(s.totals[k], v) !== 0,
      )
    )
      return { state: 'quarantined', reason: 'control-total' };
    const rows = [...s.rows].sort((a, b) => (a.event < b.event ? -1 : 1));
    const totals = Object.fromEntries([...sums].sort(([a], [b]) => (a < b ? -1 : 1)));

    return { state: 'parsed', statement: { ...s, rows, totals } };
  } catch {
    return { state: 'quarantined', reason: 'invalid-layout' };
  }
}

export function classifyBsp(
  bytes: Uint8Array,
  feed: BspFeed,
  syntheticAllowed: boolean,
  complete: boolean,
  math: BspDecimalMath,
): Classification {
  if (!complete) return { state: 'quarantined', reason: 'pending-completion' };
  if (feed.encryption !== 'none') return { state: 'quarantined', reason: 'unsupported-encryption' };
  if (feed.parser !== 'synthetic-v1' || !syntheticAllowed || !isOwnedBspFixture(feed))
    return { state: 'quarantined', reason: 'unsupported-format' };
  try {
    const statement = decodeBspOriginal(bytes);
    if (
      statement.agency !== feed.agency ||
      statement.publisher !== feed.publisher ||
      statement.feed !== feed.feed
    )
      return { state: 'quarantined', reason: 'unverified-scope' };
    return validateBspStatement(statement, math);
  } catch {
    return { state: 'quarantined', reason: 'invalid-layout' };
  }
}
