'use client';
import Link from 'next/link';
import { useState } from 'react';
import {
  ArrowRight,
  FileSearch,
  List,
  Plus,
  Printer,
  ScrollText,
  X,
  Pencil,
  Trash2,
  CircleCheck,
  Search,
  BookOpenCheck,
} from 'lucide-react';
import { Editor, type Choices } from './editor';
import { VoucherRegister, opensRegister, hasRegister } from './voucher-register';
import { ReceiptRegister } from './receipt-register';
import { TicketCompare } from './compare';
import { forms } from './forms';
import { useMenu } from './catalogue';
import { DateInput } from '../../src/shared/date-input';
import { href, taxGroup, type Item } from './routes';
import { useDrafts, type Draft } from './preview-store';
import { accountingDay, taka } from './edition';
import { formatted } from './amounts';

const statement = ['Date', 'Reference', 'Account', 'Narration', 'Debit', 'Credit', 'Balance'];
export const columns: Record<string, string[]> = {
  'service-reports': ['Service', 'Invoices', 'Sales', 'Cost', 'Income', 'Due', 'Payable'],
  'commission-tax': [
    'Receipt',
    'Ticket',
    'Source',
    'Selling',
    'Ticket tax',
    'Commission',
    'Estimated AIT',
    'Margin',
  ],
  'general-statement': statement,
  'agent-statement': ['Date', 'Agent', 'Ticket', 'Charge', 'Payment', 'Due'],
  'balance-sheet': ['Account group', 'Account', 'Opening', 'Movement', 'Closing'],
  'cash-flow': ['Activity', 'Description', 'Cash in', 'Cash out', 'Net movement'],
  'cash-book': ['Date', 'Voucher', 'Cash account', 'Received', 'Paid', 'Balance'],
  'cash-customer': ['Date', 'Customer', 'Receipt', 'PNR', 'Sale', 'Paid', 'Due'],
  'profit-loss': ['Class', 'Account', 'Income', 'Expense', 'Net'],
  'receipts-and-payments': ['Date', 'Account', 'Reference', 'Method', 'Receipts', 'Payments'],
  'source-statement': ['Date', 'Source', 'Ticket', 'Cost', 'Settlement', 'Outstanding'],
  posted: ['Journal', 'Posting date', 'Reference', 'Debit', 'Credit', 'Posted by'],
  ledger: statement,
  'trial-balance': ['Account code', 'Account name', 'Opening', 'Debit', 'Credit', 'Closing'],
  'ticket-dashboard': ['Date', 'Staff', 'Agent', 'Route', 'Airline', 'Tickets', 'Cost', 'Sales'],
  approvals: ['Requested', 'Document', 'Preparer', 'Amount', 'Review status', 'Reviewer'],
  history: ['Dhaka time', 'User', 'Action', 'Record', 'Scope', 'Result'],
};
const previews: Record<string, string[]> = {
  'agent-statement': ['receipt'],
  'cash-customer': ['receipt'],
  'source-statement': ['receipt'],
  'ticket-dashboard': ['receipt'],
  approvals: [
    'journals',
    'contra-vouchers',
    'receive-vouchers',
    'payment-vouchers',
    'supplier-payments',
    'receipt-voucher',
    'hotel-invoices',
    'incentive-invoices',
    'refund',
  ],
};
function displayDate(d: Draft) {
  const f = d.fields;
  return (
    [
      'Entry date',
      'Issue date',
      'Purchase date',
      'Date',
      'Deduction date',
      'Effective from',
      'Note date',
      'Tax period',
      'Period',
    ]
      .map((key) => f[key])
      .find(Boolean) ?? ''
  );
}
function Register({
  items,
  edit,
  remove,
}: {
  items: Draft[];
  edit?: (d: Draft) => void;
  remove?: (id: string) => void;
}) {
  const menu = useMenu();
  const [expanded, open] = useState('');
  const [pending, ask] = useState('');
  const d = items.find((d) => d.id === expanded);
  return (
    <section className="panel table bdRegister">
      <div className="overflow">
        <table>
          <thead>
            <tr>
              <th>Reference</th>
              <th>Document</th>
              <th>Date / period</th>
              <th>Details</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const date = displayDate(item),
                f = item.fields;
              return (
                <tr key={item.id}>
                  <td>
                    <button
                      type="button"
                      className="plain"
                      aria-expanded={expanded === item.id}
                      onClick={() => {
                        open(expanded === item.id ? '' : item.id);
                      }}
                    >
                      <ScrollText size={15} />
                      {item.title}
                    </button>
                  </td>
                  <td>{menu.find((i) => i.id === item.view)?.title}</td>
                  <td>{date.length === 10 ? accountingDay(date) : date || '—'}</td>
                  <td>
                    {[
                      f.Buyer,
                      f.Supplier,
                      f.Party,
                      f.Agent,
                      f.Service,
                      f.Status,
                      f.Owner,
                      f.Type,
                    ].find(Boolean) ?? (f.Amount ? taka(f.Amount) : 'Draft')}
                  </td>
                  <td>
                    <div className="tools">
                      {edit ? (
                        <button
                          onClick={() => {
                            edit(item);
                          }}
                        >
                          <Pencil size={14} />
                          Edit
                        </button>
                      ) : (
                        <Link prefetch={false} href={href(item.view) + '&draft=' + item.id}>
                          Open record <ArrowRight size={14} />
                        </Link>
                      )}
                      {edit && item.view === 'tax-invoices' && (
                        <Link prefetch={false} href={href('vat-sales') + '&draft=' + item.id}>
                          Review sale <ArrowRight size={14} />
                        </Link>
                      )}

                      {remove &&
                        (pending === item.id ? (
                          <>
                            <button
                              className="remove"
                              onClick={() => {
                                remove(item.id);
                              }}
                            >
                              Confirm delete
                            </button>
                            <button
                              onClick={() => {
                                ask('');
                              }}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            aria-label={'Delete ' + item.title}
                            className="remove"
                            onClick={() => {
                              ask(item.id);
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!items.length && (
        <div className="empty">
          <FileSearch size={24} />
          No matching preview drafts
        </div>
      )}
      {d && (
        <div className="passport">
          <div className="line">
            <h3>Transaction passport · {d.title}</h3>
            <button
              className="plain"
              onClick={() => {
                open('');
              }}
              aria-label="Close details"
            >
              <X size={16} />
            </button>
          </div>
          {[d.fields, ...d.lines, formatted(d.view, d.fields, d.lines) ?? {}].map((values, i) => (
            <div className="bdGrid" key={i}>
              {Object.entries(values)
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    {v}
                  </div>
                ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
function Reports({ page, today, drafts }: { page: Item; today: string; drafts: Draft[] }) {
  const [from, start] = useState(today.slice(0, 7) + '-01'),
    [to, end] = useState(today),
    [q, search] = useState('');
  const preview = previews[page.id];
  const rows = drafts.filter(
    (d) =>
      preview?.includes(d.view) &&
      (page.id !== 'approvals' || d.review === 'submitted') &&
      (!from || displayDate(d) >= from) &&
      (!to || displayDate(d) <= to) &&
      matches(d, q),
  );
  return (
    <div className="bdStack">
      <div className="panel tools bdFilters">
        <label>
          From
          <DateInput
            timeZone="Asia/Dhaka"
            type="date"
            max={to}
            value={from}
            onChange={(e) => {
              start(e.target.value);
            }}
          />
        </label>
        <label>
          To
          <DateInput
            timeZone="Asia/Dhaka"
            type="date"
            min={from}
            value={to}
            onChange={(e) => {
              end(e.target.value);
            }}
          />
        </label>
        <label>
          Search
          <input
            type="search"
            placeholder="Reference or account"
            value={q}
            onChange={(e) => {
              search(e.target.value);
            }}
          />
        </label>
        <button
          onClick={() => {
            search('');
            start(today.slice(0, 7) + '-01');
            end(today);
          }}
        >
          Reset
        </button>
        <button
          onClick={() => {
            window.print();
          }}
        >
          <Printer size={15} />
          Print preview
        </button>
      </div>
      <section className="panel table">
        <div className="subhead">
          <h3>{page.title}</h3>
          <span className="tag">BDT · Preview</span>
        </div>
        <div className="overflow">
          <table>
            <thead>
              <tr>
                {columns[page.id]?.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
          </table>
        </div>
        <div className="empty">
          <FileSearch size={26} />
          {from > to && to ? 'Check the date range' : 'Live records are outside this preview'}
        </div>
      </section>
      {preview && (
        <>
          <h3>
            {page.id === 'approvals'
              ? 'Submitted for review in this tab'
              : 'Related records in this tab'}
          </h3>
          <Register items={rows} />
        </>
      )}
    </div>
  );
}
function matches(d: Draft, q: string) {
  return [d.title, ...Object.values(d.fields), ...d.lines.flatMap((l) => Object.values(l))]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase());
}
function Overview({ id, company, today }: { id: string; company: string; today: string }) {
  const menu = useMenu();
  const settings = id === 'settings';
  return (
    <div className="bdStack">
      <div className="panel bdTotals">
        {Object.entries({
          Company: company,
          Currency: 'BDT · ৳',
          'Time zone': 'Asia/Dhaka',
          'Business date': accountingDay(today),
        }).map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <div className="bdTiles">
        {(settings
          ? menu.filter((i) => (i.group === 'Settings' && i.id !== id) || i.id === 'tax-profile')
          : menu.filter((i) => ['receipt', 'permissions', 'readiness'].includes(i.id))
        ).map((i) => (
          <Link key={i.id} className="panel" prefetch={false} href={href(i.id)}>
            {i.title}
            <ArrowRight size={15} />
          </Link>
        ))}
      </div>
    </div>
  );
}
interface Props {
  page: Item;
  company: string;
  today: string;
  selected: string;
  scope: string;
  choices?: Choices;
}
export function Preview({ page, company, today, scope, selected, choices }: Props) {
  const menu = useMenu();
  const { drafts, change } = useDrafts(scope);
  const view = page.id,
    tax = page.group === taxGroup;
  const items = drafts.filter((d) => d.view === view);
  const registerFirst = view === 'receipt' || opensRegister(view);
  const [edit, setEdit] = useState(
    selected === 'new'
      ? 'new'
      : selected && drafts.some((d) => d.id === selected)
        ? selected
        : registerFirst
          ? ''
          : 'new',
  );
  const [revision, bump] = useState(0);
  const [q, search] = useState('');
  const [success, saved] = useState(false);
  const sheet = forms[view],
    initial = items.find((d) => d.id === edit);
  if (view === 'settings') return <Overview id={view} company={company} today={today} />;
  if (view === 'compare' || view === 'refund-compare')
    return (
      <TicketCompare
        kind={view === 'refund-compare' ? 'refund' : 'sale'}
        today={today}
        drafts={drafts}
      />
    );
  if (!sheet) return <Reports page={page} today={today} drafts={drafts} />;
  return (
    <div className="bdStack">
      {tax && (
        <section className="bdTax">
          <div className="line">
            <h3>
              <BookOpenCheck size={19} />
              Bangladesh Tax & VAT
            </h3>
            <small>BDT · Review only</small>
          </div>
          <div className="tools">
            {menu
              .filter((i) => i.group === taxGroup)
              .map((i) => (
                <Link
                  key={i.id}
                  href={href(i.id)}
                  prefetch={false}
                  aria-current={i.id === view ? 'page' : undefined}
                >
                  {i.title}
                </Link>
              ))}
          </div>
        </section>
      )}
      {view === 'receipt' && (
        <div hidden={!!edit}>
          <ReceiptRegister
            key={revision}
            scope={scope}
            user="bd-admin"
            today={today}
            drafts={drafts}
            choices={choices}
            open={(id) => {
              setEdit(id);
              saved(false);
            }}
            saved={success}
          />
        </div>
      )}
      {hasRegister(view) && (
        <div hidden={!!edit}>
          <VoucherRegister
            page={page}
            items={items}
            open={(id) => {
              setEdit(id);
              saved(false);
            }}
          />
        </div>
      )}
      {((view !== 'receipt' && !hasRegister(view)) || edit) && (
        <div className="line bdBar">
          <div className="tools">
            <button
              className={edit || registerFirst ? 'primary' : ''}
              onClick={() => {
                setEdit(crypto.randomUUID());
                saved(false);
              }}
            >
              <Plus size={16} />
              {view === 'receipt'
                ? 'New Receipt'
                : view === 'tax-invoices'
                  ? 'New VAT invoice'
                  : 'New ' + page.title}
            </button>
            <button
              aria-pressed={!edit}
              onClick={() => {
                setEdit('');
                saved(false);
              }}
            >
              <List size={16} />
              Data List{view === 'receipt' || hasRegister(view) ? '' : ' · ' + String(items.length)}
            </button>
            {view === 'receipt' && (
              <>
                {initial && (
                  <Link prefetch={false} href={href('receipt-voucher') + '&draft=' + initial.id}>
                    Split payment <ArrowRight size={14} />
                  </Link>
                )}
                <Link prefetch={false} href={href('refund') + '&draft=' + (initial?.id ?? 'new')}>
                  Refund <ArrowRight size={14} />
                </Link>
              </>
            )}
          </div>
          {edit ? (
            <button
              onClick={() => {
                window.print();
              }}
            >
              <Printer size={15} />
              Print preview
            </button>
          ) : (
            <label className="bdSearch">
              <Search size={15} />
              <input
                aria-label="Search records"
                type="search"
                placeholder="Search records"
                value={q}
                onChange={(e) => {
                  search(e.target.value);
                }}
              />
            </label>
          )}
        </div>
      )}
      {success && view !== 'receipt' && (
        <p role="status" className="bdHint">
          <CircleCheck size={16} />
          Saved in this tab
        </p>
      )}
      {initial?.review === 'submitted' ? (
        <div className="bdStack">
          <div className="panel line">
            <p>Submitted for review in this tab. Approval requires a different reviewer.</p>
            <div className="tools">
              <button disabled>{view === 'refund' ? 'Approve refund' : 'Approve'}</button>
              <button disabled>Post</button>
            </div>
          </div>
          <Register items={[initial]} />
        </div>
      ) : edit ? (
        <Editor
          key={edit}
          page={page}
          sheet={sheet}
          company={company}
          today={today}
          drafts={drafts}
          initial={initial}
          source={drafts.find((d) => d.id === edit && d.view !== view)}
          choices={choices}
          save={(d) => {
            change(d.id, d);
            bump((n) => n + 1);
            setEdit('');
            search('');
            saved(true);
          }}
        />
      ) : (
        view !== 'receipt' &&
        !hasRegister(view) && (
          <Register
            items={items.filter((d) => matches(d, q))}
            edit={(d) => {
              setEdit(d.id);
              saved(false);
            }}
            remove={(id) => {
              change(id);
              saved(false);
            }}
          />
        )
      )}
    </div>
  );
}
