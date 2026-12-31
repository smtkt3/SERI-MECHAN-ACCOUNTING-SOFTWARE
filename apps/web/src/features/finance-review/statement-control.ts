import { MonetaryAmountStringSchema } from '@erp/contracts';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
export function statementCheck(
  opening: string,
  closing: string,
  rows: readonly { amount: string }[],
) {
  if (
    !MonetaryAmountStringSchema.safeParse(opening).success ||
    !MonetaryAmountStringSchema.safeParse(closing).success
  )
    return;
  const expected = rows.reduce((v, r) => v.plus(r.amount), decimal(opening));
  return { expected: expected.toFixed(4), difference: expected.minus(closing).toFixed(4) };
}
