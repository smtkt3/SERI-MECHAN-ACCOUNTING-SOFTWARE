'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Plus, Printer, Search } from 'lucide-react';
import { DateInput } from '../../src/shared/date-input';
import type { Draft } from './preview-store';
import { reference } from './register-data';
import { href, type Item } from './routes';
import { formatted } from './amounts';
import { accountingDay, taka } from './edition';
import { Panel } from './ticket-panels';

const labels: Record<string, string> = {
  refund: 'New Refund',
  'receipt-voucher': 'New voucher',
  'payment-vouchers': 'New voucher',
  'receive-vouchers': 'New voucher',
  'contra-vouchers': 'New voucher',
  journals: 'New journal',
  'hotel-invoices': 'New invoice',
  'incentive-invoices': 'New invoice',
  quotations: 'New quotation',
  'supplier-payments': 'New supplier payment',
};
export function opensRegister(view: string) {
  return view !== 'receipt-voucher' && Object.hasOwn(labels, view);
}
export function hasRegister(view: string) {
  return Object.hasOwn(labels, view);
}
function columns(d: Draft) {
  const f = d.fields,
    amounts = formatted(d.view, f, d.lines);
  const date = accountingDay(f['Entry date'] ?? '');
  const status = d.review === 'submitted' ? 'Submitted' : 'Draft';
  const revision = String(d.revision ?? 1);
  switch (d.view) {
    case 'refund':
      return {
        'Refund reference': reference(d),
        'Entry date': date,
        Receipt: f.Receipt,
        PNR: f.PNR,
        'Agent / customer': f.Party,
        'Supplier refund': taka(f['Supplier refund amount'] ?? ''),
        'Customer refund': amounts?.['Customer credit'],
        Status: status,
      };
    case 'receipt-voucher':
      return {
        Receipt: f.Receipt,
        Date: date,
        PNR: f.PNR,
        'Agent / customer': f.Agent,
        Direction: f.Direction,
        Amount: amounts?.['Split total'],
        Status: status,
      };
    case 'receive-vouchers':
      return {
        Voucher: d.title,
        Date: date,
        'Debit account': f['Cash or bank account'],
        'Credit accounts': f.Account,
        Amount: taka(f.Amount ?? ''),
        Reference: f['Payment reference'],
        'Prepared by': 'bd-admin',
        Status: status,
      };
    case 'supplier-payments':
      return {
        Voucher: d.title,
        Supplier: f.Party,
        'Accounting date': date,
        Status: status,
        'Posted outflow': '—',
      };
    case 'journals':
      return {
        Journal: f.Narration,
        'Accounting date': date,
        'Voucher no.': d.title,
        Debit: amounts?.Debit,
        Credit: amounts?.Credit,
        Status: status,
        Revision: revision,
      };
    case 'payment-vouchers':
    case 'contra-vouchers':
      return {
        Details: f.Party ?? [f['From account'], f['To account']].join(' → '),
        'Accounting date': date,
        'Voucher no.': d.title,
        Amount: taka(f.Amount ?? ''),
        Status: status,
        Revision: revision,
      };
    default:
      return {
        Reference: d.title,
        Date: date,
        Party: f.Party,
        Details: f.Hotel ?? f.Airline ?? f.Route,
        Cost: amounts?.Cost,
        Selling: amounts?.Selling,
        Status: status,
      };
  }
}

export function VoucherRegister({
  page,
  items,
  open,
}: {
  page: Item;
  items: Draft[];
  open: (id: string) => void;
}) {
  const view = page.id;
  const refund = view === 'refund',
    receive = view === 'receive-vouchers';
  const [search, apply] = useState({ q: '', from: '', to: '', status: '', debit: '', credit: '' });
  const [dateRange, dates] = useState(false);
  const [limit, size] = useState(25);
  const [index, jump] = useState(0);
  const [error, warn] = useState('');
  const [epoch, reset] = useState(0);
  const matches = items.filter((r) => {
    const f = r.fields,
      day = f['Entry date'] ?? '';
    return (
      (!search.from || day >= search.from) &&
      (!search.to || day <= search.to) &&
      (!search.status || (r.review ?? 'draft') === search.status) &&
      (!search.debit || f['Cash or bank account'] === search.debit) &&
      (!search.credit || f.Account === search.credit) &&
      [
        ...Object.values(columns(r)),
        ...Object.values(f),
        ...r.lines.flatMap((l) => Object.values(l)),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.q)
    );
  });
  const last = Math.max(0, Math.ceil(matches.length / limit) - 1),
    at = Math.min(last, index);
  const headers = Object.keys(columns({ view, id: '', title: '', fields: {}, lines: [] }));
  return (
    <div className="bdTicket stack voucherRegister">
      <div className="line bdBar">
        <div className="tools">
          <button
            className="primary"
            onClick={() => {
              open('new');
            }}
          >
            <Plus size={16} />
            {labels[view]}
          </button>
          {view === 'payment-vouchers' && (
            <Link href={href('supplier-payments')} prefetch={false}>
              Supplier payments <ArrowRight size={14} />
            </Link>
          )}
        </div>
        <button
          disabled={!matches.length}
          onClick={() => {
            window.print();
          }}
        >
          <Printer size={15} />
          Print page
        </button>
      </div>
      <Panel title={refund ? 'Find refund' : 'Data List'}>
        <form
          key={epoch}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const get = (key: string) => {
              const value = data.get(key);
              return typeof value === 'string' ? value.trim() : '';
            };
            if (get('from') && get('to') && get('from') > get('to')) {
              warn('The end date must follow or equal the start date.');
              return;
            }
            apply({
              q: get('q').toLowerCase(),
              from: get('from'),
              to: get('to'),
              status: get('status'),
              debit: get('debit'),
              credit: get('credit'),
            });
            jump(0);
            warn('');
          }}
        >
          <label className="voucherQuery">
            {refund ? 'Find refund' : 'Search records'}
            <input
              type="search"
              name="q"
              placeholder={
                refund
                  ? 'Refund reference, receipt number, PNR or customer'
                  : 'Reference, account or party'
              }
            />
          </label>
          {!refund && (
            <>
              <label className="dateToggle">
                <input
                  type="checkbox"
                  checked={dateRange}
                  onChange={(e) => {
                    dates(e.target.checked);
                  }}
                />
                Filter by date
              </label>
              {dateRange && (
                <>
                  <label>
                    From
                    <DateInput timeZone="Asia/Dhaka" name="from" required />
                  </label>
                  <label>
                    To
                    <DateInput timeZone="Asia/Dhaka" name="to" required />
                  </label>
                </>
              )}
              {receive &&
                (['debit', 'credit'] as const).map((k) => (
                  <label key={k}>
                    {k === 'debit' ? 'Debit' : 'Credit'} account
                    <select name={k}>
                      <option value="">All accounts</option>
                      {[
                        ...new Set(
                          items.map(
                            (d) => d.fields[k === 'debit' ? 'Cash or bank account' : 'Account'],
                          ),
                        ),
                      ].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                ))}
              <label>
                Status
                <select name="status">
                  <option value="">All statuses</option>
                  <option value="draft">Draft</option>
                  <option value="submitted">Submitted</option>
                </select>
              </label>
            </>
          )}
          <button type="submit">
            <Search size={15} />
            Search
          </button>
          <button
            type="button"
            onClick={() => {
              apply({ q: '', from: '', to: '', status: '', debit: '', credit: '' });
              dates(false);
              reset(epoch + 1);
              jump(0);
              warn('');
            }}
          >
            Reset
          </button>
        </form>
        {error && (
          <p role="alert" className="issue">
            {error}
          </p>
        )}
        <div className="table-region">
          <table aria-label={page.title + ' register'}>
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h}>{h}</th>
                ))}
                <th>Open</th>
              </tr>
            </thead>
            <tbody>
              {matches.slice(at * limit, (at + 1) * limit).map((row) => (
                <tr key={row.id}>
                  {Object.entries(columns(row)).map(([h, value]) => (
                    <td key={h}>
                      {h === 'Status' ? (
                        <span className="tag">{value}</span>
                      ) : value?.trim() ? (
                        value
                      ) : (
                        '—'
                      )}
                    </td>
                  ))}
                  <td>
                    <button
                      className="plain"
                      onClick={() => {
                        open(row.id);
                      }}
                    >
                      Open <ArrowRight size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!matches.length && <div className="empty">No matching records</div>}
        <div className="pagination sale-register-pagination">
          <span>{matches.length} records</span>
          <button
            disabled={!at}
            onClick={() => {
              jump(at - 1);
            }}
          >
            Previous
          </button>
          <span>
            Page {at + 1} of {last + 1}
          </span>
          <button
            disabled={at === last}
            onClick={() => {
              jump(at + 1);
            }}
          >
            Next
          </button>
          <label>
            Rows per page
            <select
              value={limit}
              onChange={(e) => {
                size(parseInt(e.target.value, 10));
                jump(0);
              }}
            >
              {[25, 50, 100].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
      </Panel>
    </div>
  );
}
