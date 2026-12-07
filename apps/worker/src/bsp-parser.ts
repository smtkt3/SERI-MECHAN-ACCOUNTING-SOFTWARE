import { classifyBsp as validateOriginal, type BspFeed } from '@erp/contracts';
import { addFinancialDecimals, compareDecimals } from '@erp/financial-math';

export function classifyBsp(
  bytes: Uint8Array,
  feed: BspFeed,
  syntheticAllowed: boolean,
  complete: boolean,
) {
  return validateOriginal(bytes, feed, syntheticAllowed, complete, {
    addFinancialDecimals,
    compareDecimals,
  });
}
