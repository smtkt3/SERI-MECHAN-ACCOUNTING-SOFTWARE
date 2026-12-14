import type { CalendarAccounts, CalendarEntry, CalendarList } from '@erp/contracts';
import { useEffect, useState } from 'react';
import { useCompanyQuery } from '@/entities/company-session';
import { exact } from '@/shared/format';
import { Failure } from '@/shared/ui';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { SearchSelect } from '@/shared/search-select';

type Payable = NonNullable<CalendarEntry['payable']>;
type Bill = NonNullable<CalendarEntry['bill']>;

export function PayableAmounts({ account }: { account: Payable }) {
  return (
    <dl className="calendar-financial-amounts">
      <div>
        <dt>Account balance</dt>
        <dd>
          {account.currency} {exact(account.balance)}
        </dd>
      </div>
      <div>
        <dt>Outstanding bills</dt>
        <dd>
          {account.outstanding === null
            ? 'Unavailable'
            : account.currency + ' ' + exact(account.outstanding)}
        </dd>
      </div>
    </dl>
  );
}

export function BillAmounts({ bill }: { bill: Bill }) {
  return (
    <dl className="calendar-financial-amounts">
      <div>
        <dt>Bill amount</dt>
        <dd>
          {bill.currency} {exact(bill.originalAmount)}
        </dd>
      </div>
      <div>
        <dt>Amount outstanding</dt>
        <dd>
          {bill.currency} {exact(bill.outstanding)}
        </dd>
      </div>
    </dl>
  );
}

const accountLabel = (account: CalendarAccounts['items'][number]) =>
  account.code + ' · ' + account.name;
const billLabel = (bill: Bill) => bill.number + ' · ' + bill.supplier;

function useBalanceRefresh(
  version: string | null | undefined,
  loaded: string | null | undefined,
  refetch: () => Promise<unknown>,
) {
  useEffect(() => {
    if (version && loaded && version !== loaded) void refetch();
  }, [version, loaded, refetch]);
}

export function CalendarAccountField({
  accountId,
  version,
  disabled,
  select,
}: {
  accountId: string | null;
  version: string | null | undefined;
  disabled: boolean;
  select: (account: CalendarAccounts['items'][number]) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim();
  const debounced = useDebouncedValue(query);
  const { data, error, isPending, refetch } = useCompanyQuery<CalendarAccounts>(
    'operations/calendar/accounts',
    { search: debounced, ...(accountId ? { selected: accountId } : {}) },
  );
  useBalanceRefresh(version, data?.version, refetch);
  const accounts = data?.items ?? [];
  const selected = data?.selected;

  return (
    <div className="calendar-link-fields">
      <SearchSelect
        required
        label="Payable account"
        placeholder="Select a payable account"
        searchHint="Account name or code"
        emptyMessage={error ? 'Account search is unavailable.' : 'No matching payable accounts.'}
        value={accountId}
        selectedLabel={selected ? accountLabel(selected) : undefined}
        pending={query !== debounced || isPending}
        disabled={disabled}
        options={accounts.map((account) => ({ id: account.id, label: accountLabel(account) }))}
        onSearch={setSearch}
        onSelect={(id) => {
          const account = accounts.find((item) => item.id === id);
          if (account) select(account);
        }}
      />
      {error && <Failure error={error} />}
      {selected && <PayableAmounts account={selected} />}
    </div>
  );
}

export function CalendarBillField({
  billId,
  date,
  initialBills,
  linkedBill,
  version,
  disabled,
  select,
}: {
  billId: string | null;
  date: string;
  initialBills: Bill[];
  linkedBill: Bill | undefined;
  version: string | null | undefined;
  disabled: boolean;
  select: (bill: Bill) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim();
  const debounced = useDebouncedValue(query);
  const enabled = Boolean(debounced || billId);
  const { data, error, isPending, refetch } = useCompanyQuery<CalendarList>(
    'operations/calendar',
    {
      from: date,
      to: date,
      ...(debounced ? { billSearch: debounced } : {}),
      ...(billId ? { billFocus: billId } : {}),
    },
    enabled,
  );
  useBalanceRefresh(version, data?.financialVersion, refetch);
  const bills = debounced ? (data?.bills ?? []) : initialBills;
  const selected =
    data?.selectedBill ?? initialBills.find((bill) => bill.id === billId) ?? linkedBill;

  return (
    <div className="calendar-link-fields">
      <SearchSelect
        required
        label="Supplier bill"
        placeholder="Select a supplier bill"
        searchHint="Bill number or supplier"
        emptyMessage={error ? 'Bill search is unavailable.' : 'No matching unpaid supplier bills.'}
        value={billId}
        selectedLabel={selected ? billLabel(selected) : undefined}
        pending={query !== debounced || (enabled && isPending)}
        disabled={disabled}
        options={bills.map((bill) => ({
          id: bill.id,
          label: billLabel(bill),
          detail: bill.currency + ' ' + exact(bill.outstanding) + ' due',
        }))}
        onSearch={setSearch}
        onSelect={(id) => {
          const bill = bills.find((item) => item.id === id);
          if (bill) select(bill);
        }}
      />
      {error && <Failure error={error} />}
      {selected && <BillAmounts bill={selected} />}
    </div>
  );
}
