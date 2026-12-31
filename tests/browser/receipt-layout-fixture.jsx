// Render the production receipt components with synthetic records only.
// No application session, API traffic, database or storage is involved.
import { createRoot } from 'react-dom/client';
import { ReceiptPayments, ReceiptOverview } from '@/features/ticketing/receipt-overview';
import { ReceiptHeading } from '@/features/ticketing/receipt-preview';
import { receiptCredits } from '@/features/ticketing/credit-impact';
import { Panel } from '@/shared/ui';
import { edition } from '@/shared/edition';
import { Printer, MessagesSquare, ReceiptText, LogOut } from 'lucide-react';

const root = createRoot(document.getElementById('root'));
const day = '2026-12-28';
const base = '/workspace/demo/agency';
const currency = edition.baseCurrency;
const bd = currency === 'BDT';
const series = bd ? 'BD-TEST-TEST-2026-' : 'DEMO-J-P07-';
const ref = 'RV-' + series;
const account = 'Ticket cash desk';
const branch = bd ? 'Dhaka' : 'Kuala Lumpur';
const customer = 'Demo customer';
const features = [
  ['Voucher register', 'table-region', 'Post voucher'],
  ['Refunds', 'table-region table-scroll', 'Review refund'],
  ['Collections', 'table-region', 'Receive payment'],
  ['Manage expenses', 'expense-scroll ex-table', 'Enter bill'],
  ['Master Entry', 'table-region', 'Edit customer'],
  ['Reports', 'table-scroll', 'View statement'],
  ['Accounting', 'grid-scroll', 'View journal'],
  ['Payroll', 'table-region', 'Review payroll'],
];
function SampleTables() {
  return features.map(([title, classes, action]) => (
    <Panel key={title} title={title}>
      <div className={classes} data-sample={title}>
        <table>
          <thead>
            <tr>
              <th>Reference</th>
              <th>Account</th>
              <th className="amount">Amount</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{ref}000022</td>
              <td>Travel operations · demo account</td>
              <td className="amount">1,600.00</td>
              <td>
                <div className={title === 'Manage expenses' ? 'ex-row-actions' : 'actions'}>
                  <button className="text-link">{action}</button>
                  <button className="button" data-variant="outline">
                    <Printer size={14} />
                    Print
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  ));
}
function Fixture({ mode }) {
  const editable = mode !== 'readonly';
  const plain = mode === 'plain';
  const long = mode === 'long';
  const sale = {
    kind: 'sale',
    branchId: 'hq',
    lines: [{ ticketNumber: '0000000000001' }],
    travelDate: day,
    route: 'KUL / DAC / KUL',
    pnr: 'SAMPLE',
    purchaseSource: 'Demo airline',
  };
  const leg = { method: 'cash', accountId: 'cash', account, reference: null, valueDate: day };
  const detail = {
    draft: sale,
    history: [],
    document: {
      id: 'sale',
      status: 'posted',
      currency,
      customerId: 'buyer',
      customer,
      documentNumber: 'TR-2026-000007',
      amount: '1500',
      supplierAmount: '1137',
      preparedBy: 'demo',
      accountingDate: day,
      createdAt: day + 'T06:00:00Z',
    },
    saleItem: { remaining: '0' },
    paymentHistory: [
      { id: 'first', amount: '1200', reference: ref + '000022', date: day },
      { id: 'last', amount: '300', reference: ref + '000023', date: day },
    ],
    receiptEdit: {
      collected: '1500',
      changes: [],
      payments: [
        { ...leg, editable, voucherId: 'first', amount: '900' },
        {
          ...leg,
          editable,
          voucherId: 'first',
          amount: '300',
          method: 'bank',
          accountId: 'bank',
          account: 'Ticket settlement bank',
          reference: long ? 'DEMO-TRANSFER-'.repeat(6) : '300',
        },
        { ...leg, editable, voucherId: 'last', amount: '300' },
      ],
    },
  };
  const advance = {
    id: 'advance',
    source: 'sale',
    kind: 'advance',
    partyId: 'buyer',
    branchId: 'hq',
    voucherId: 'last',
    day,
    journal: series + '000024',
    amount: '100',
    remaining: '0',
    rows: [{ ...leg, amount: '100' }],
  };
  const pay = {
    ...advance,
    id: 'pay',
    kind: 'pay',
    source: null,
    voucherId: null,
    journal: series + '000025',
    journalId: 'journal',
    reason: 'Returned',
    funding: [{ advanceId: 'advance', amount: '100' }],
    rows: [{ ...leg, amount: '100', reference: 'DEMO' }],
  };
  const impact = plain
    ? undefined
    : receiptCredits(
        {
          canManage: true,
          canPay: true,
          today: day,
          events: [pay, advance],
          branches: [{ id: 'hq', name: branch }],
          balances: [],
          open: [],
          parties: [{ id: 'buyer', kind: 'direct' }],
        },
        detail,
      );
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="panel-heading">Seri Mechan</div>
      </aside>
      <div className="main-side">
        <header className="topbar">
          <div className="company-control">
            <select aria-label="Legal company">
              <option>
                {branch} Demo · {currency}
              </option>
            </select>
          </div>
          <div className="profile">
            <div className="seri-chat sc-dock">
              <button className="sc-launch" aria-label="Open staff chat">
                <MessagesSquare size={19} />
              </button>
            </div>
            <button className="button" data-variant="outline" aria-label="Sign out">
              <LogOut size={15} />
              <span>Sign out</span>
            </button>
          </div>
        </header>
        <main className="content" data-screen="ticketing">
          <div className="stack ticket-document receipt-detail-page receipt-compact">
            <ReceiptHeading>
              <span className="receipt-detail-icon">
                <ReceiptText size={20} />
              </span>
              <div className="receipt-detail-heading-copy">
                <div className="receipt-detail-title">
                  <h1>TR-2026-000007</h1>
                  <span className="status fully-paid">Fully Paid</span>
                </div>
                <p>Demo · {currency}</p>
              </div>
              <div className="actions">
                {['Edit Receipt', 'Ancillary', 'Reissue', 'Refund', 'Email', 'Print Receipt'].map(
                  (label) => (
                    <button
                      key={label}
                      className="button"
                      data-variant={label === 'Print Receipt' ? 'primary' : 'outline'}
                    >
                      {label}
                    </button>
                  ),
                )}
              </div>
            </ReceiptHeading>
            <ReceiptOverview detail={detail} base={base} sale={sale} impact={impact} />
            <Panel title="Issued Tickets">
              <div className="table-region">
                <table>
                  <thead>
                    <tr>
                      <th>Passenger</th>
                      <th>Ticket number</th>
                      <th>Carrier</th>
                      <th className="amount">Selling amount</th>
                      <th className="receipt-actions-column">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{customer}</td>
                      <td>0000000000001</td>
                      <td>XX</td>
                      <td className="amount">1,500.00</td>
                      <td className="receipt-actions-column">
                        <button className="button receipt-row-print" data-variant="outline">
                          <Printer size={15} />
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Panel>
            <ReceiptPayments
              detail={detail}
              base={base}
              impact={impact}
              edit={
                editable
                  ? (id) => {
                      document.body.dataset.edit = id;
                    }
                  : undefined
              }
            />
          </div>
          <SampleTables />
        </main>
      </div>
    </div>
  );
}
window.showDemo = (mode) => root.render(<Fixture key={mode} mode={mode} />);
window.showDemo('editable');
