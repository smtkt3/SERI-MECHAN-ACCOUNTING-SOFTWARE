import { paymentSplit } from './intelligence';
import { groupedDigits as exact } from '../../shared/format';
export async function compareCollections(
  day: string,
  unit: string,
  read: Parameters<typeof paymentSplit>[3],
) {
  const [current, previous] = await Promise.all(
    ['today', 'yesterday'].map((period) =>
      paymentSplit('Payment split ' + period, day, unit, read),
    ),
  );
  if (!current?.amounts || !previous?.amounts)
    return {
      answer:
        'Comparison unavailable. Check both days in Receive Vouchers. No partial totals shown.',
      sources: current?.sources ?? [],
    };
  const a = current.amounts,
    b = previous.amounts;
  function line(name: string, now: typeof a.cash, then: typeof b.cash) {
    const change = now.minus(then);
    return (
      name +
      ' · ' +
      exact(now.toFixed(4)) +
      ' vs ' +
      exact(then.toFixed(4)) +
      ' · Change ' +
      (change.gt('0') ? '+' : '') +
      exact(change.toFixed(4))
    );
  }
  return {
    answer: [
      'Posted collections · ' + unit,
      'Today (' + day + ') vs yesterday',
      line('Cash', a.cash, b.cash),
      line('Bank', a.bank, b.bank),
      line('Total', a.bank.plus(a.cash), b.bank.plus(b.cash)),
      'By voucher accounting date. Includes collections for earlier sales.',
    ].join('\n'),
    sources: current.sources,
  };
}
