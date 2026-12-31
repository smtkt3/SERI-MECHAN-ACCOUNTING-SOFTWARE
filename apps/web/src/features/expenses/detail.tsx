import { allowsSection } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { JournalEditor } from '@/features/journals/journal-editor';
import { useState } from 'react';
import type { ExpenseItem, ExpensePlan, ExpenseCommand } from '@erp/contracts';
import { BillPayment, confirmChange } from './bill-actions';
import { canChangeBill } from './register-model';
import { Button } from '@erp/ui/button';
import { Panel } from '@/shared/ui';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { exact } from '@/shared/format';
import type { Register } from './commitments';
import { sum, remaining, status } from './model';

export function Detail({
  data,
  base,
  plan,
  item,
  busy,
  write,
  canCancel,
  today,
  save,
  pay,
  close,
  select,
  change,
  file,
}: {
  data: Register;
  base: string;
  plan: ExpensePlan;
  item: ExpenseItem | undefined;
  busy: boolean;
  write: boolean;
  canCancel: boolean;
  today: string;
  save: (x: ExpenseCommand) => void;
  pay: (item: ExpenseItem, amount: string, payee: string) => void;
  close: () => void;
  select: (id: string) => void;
  change: (intent: 'edit' | 'renew' | 'copy') => void;
  file: (f: File | string) => void;
}) {
  const r = item?.rule ?? plan.rule;
  const [amount, setAmount] = useState(item?.confirmed ? item.amount : '');
  const [date, setDate] = useState(item?.due ?? today);
  const [ref, setRef] = useState(item?.reference ?? '');
  const items = data.items.filter((i) => i.planId === plan.id);
  const open = items.filter((i) => i.status === 'open');
  const files = data.files.filter(
    (f) => f.planId === plan.id && (!f.itemId || f.itemId === item?.id),
  );
  const { caps, company } = useCompany();
  const [recognise, openJournal] = useState(false);
  const [credit, chooseCredit] = useState('');
  const liability = data.accounts.find((a) => a.id === credit && a.classification === 'liability');
  const evidenceMissing =
    !!r.evidence && !!item && !item.reference && !files.some((f) => f.itemId === item.id);
  const locked = item && !canChangeBill(item);
  const canEdit = write && plan.state === 'active';
  const op = (action: 'pause' | 'resume' | 'cancel' | 'skip' | 'restore') => {
    confirmChange(plan, item, save, action);
  };
  const recognised = item?.accrual;
  const canAccrue =
    write &&
    item?.confirmed &&
    !locked &&
    item.status === 'open' &&
    data.accounts.some((a) => a.id === r.accountId && a.classification === 'expense') &&
    allowsSection(caps.sectionAccess, '/journals', 'create');
  if (recognise && canAccrue && liability)
    return (
      <div className="stack">
        <Button
          variant="outline"
          onClick={() => {
            openJournal(false);
          }}
        >
          Return to bill
        </Button>
        <JournalEditor
          base={base}
          draft={{
            accountingDate: today,
            businessDate: today,
            description: [r.name, r.vendor, item.reference, item.due].filter(Boolean).join(' · '),
            lines: [
              {
                direction: 'debit',
                accountId: r.accountId,
                amount: item.amount,
                currency: company.baseCurrency,
                classification: 'expense',
                description: 'ACCR/' + item.id + '/' + String(item.version),
              },
              {
                direction: 'credit',
                accountId: liability.id,
                amount: item.amount,
                currency: company.baseCurrency,
                classification: 'liability',
              },
            ],
          }}
        />
      </div>
    );
  return (
    <Panel
      title={r.name + ' · ' + r.vendor}
      aside={
        <Button variant="outline" onClick={close}>
          Close
        </Button>
      }
    >
      <div className="panel-body expense-editor">
        <div className="expense-heading">
          <span>
            {r.category} · {r.method} ·{' '}
            {data.staff.find((s) => s.id === r.assigneeId)?.name ?? 'Former staff'} · {plan.state}
          </span>
          <b>{data.accounts.find((a) => a.id === r.accountId)?.name ?? 'Inactive account'}</b>
        </div>
        {item && (
          <>
            <div className="expense-kpis">
              {[
                ['Due', item.due],
                [item.confirmed ? 'Amount' : 'Estimate', exact(item.amount)],
                ['Paid', exact(item.paid)],
                ['In progress', exact(item.reserved)],
                ['Outstanding', exact(remaining(item).toFixed())],
              ].map(([l, v]) => (
                <div key={l}>
                  <span>{l}</span>
                  <b>{v}</b>
                </div>
              ))}
            </div>
            {write && item.status === 'open' && !locked && (
              <fieldset disabled={busy}>
                <label>
                  Due date
                  <DateInput
                    type="date"
                    value={date}
                    onChange={(e) => {
                      setDate(e.target.value);
                    }}
                  />
                </label>
                <label>
                  Actual bill amount
                  <DecimalInput
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                    }}
                    placeholder="Awaiting bill"
                  />
                </label>
                <label>
                  Bill reference
                  <input
                    maxLength={100}
                    value={ref}
                    onChange={(e) => {
                      setRef(e.target.value);
                    }}
                  />
                </label>
                <Button
                  variant="outline"
                  disabled={busy || !date || (!amount && item.confirmed)}
                  onClick={() => {
                    save({
                      operationId: crypto.randomUUID(),
                      action: 'bill',
                      id: item.id,
                      version: item.version,
                      amount: amount || null,
                      due: date,
                      reference: ref.trim(),
                    });
                  }}
                >
                  Update this bill
                </Button>
              </fieldset>
            )}
            {evidenceMissing && (
              <small>Record the bill reference or attach evidence before proceeding.</small>
            )}
            {recognised && (
              <WorkspaceLink className="text-link" href={base + '/journals/' + recognised.id}>
                {recognised.state === 'posted' ? 'Payable recorded' : 'Recognition pending'} ·{' '}
                {recognised.number ?? 'Review journal'}
              </WorkspaceLink>
            )}
            {canAccrue && (
              <details>
                <summary>Record as an unpaid liability</summary>
                <div className="expense-actions">
                  <label>
                    Liability account
                    <select
                      value={credit}
                      onChange={(e) => {
                        chooseCredit(e.target.value);
                      }}
                    >
                      <option value="">Choose an account</option>
                      {data.accounts
                        .filter((a) => a.classification === 'liability')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <Button
                    variant="outline"
                    disabled={
                      !liability ||
                      busy ||
                      evidenceMissing ||
                      ref !== item.reference ||
                      amount !== item.amount ||
                      date !== item.due
                    }
                    onClick={() => {
                      openJournal(true);
                    }}
                  >
                    Review journal
                  </Button>
                  <small>
                    Once posted, payment reduces this liability. The expense is recorded once.
                  </small>
                </div>
              </details>
            )}
            {write && (
              <BillPayment
                item={item}
                busy={
                  busy ||
                  evidenceMissing ||
                  ref !== item.reference ||
                  date !== item.due ||
                  amount !== item.amount
                }
                pay={pay}
              />
            )}
            <div className="expense-actions">
              <WorkspaceLink className="text-link" href={base + '/calendar?entry=' + item.id}>
                View in Calendar
              </WorkspaceLink>
              {canEdit && !locked && item.status === 'open' && (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    op('skip');
                  }}
                >
                  Skip this cycle
                </Button>
              )}
              {canEdit && item.status === 'skipped' && (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    op('restore');
                  }}
                >
                  Restore cycle
                </Button>
              )}
              {canEdit && !locked && r.kind === 'instalment' && item.status === 'open' && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const total = sum(open.filter((i) => i.original >= item.original));
                    if (
                      window.confirm(
                        'Combine remaining instalments from this date into one bill of ' +
                          exact(total.toFixed()) +
                          ' due today? Review any finance adjustment before paying.',
                      )
                    )
                      save({
                        action: 'settle',
                        id: item.id,
                        version: item.version,
                        due: today,
                        operationId: crypto.randomUUID(),
                      });
                  }}
                >
                  Prepare early settlement
                </Button>
              )}
            </div>
            {item.payments.map((p) => (
              <WorkspaceLink
                className="text-link"
                key={p.id}
                href={base + '/payment-vouchers/' + p.id}
              >
                {p.date} · {p.number ?? 'Payment Voucher'} · {exact(p.amount)} · {p.status}
              </WorkspaceLink>
            ))}
          </>
        )}
        {r.kind === 'instalment' && (
          <p>
            Instalment {item?.sequence ?? '—'} of {r.count} · {r.paidBefore} paid before tracking ·
            Posted {exact(sum(open, (i) => i.paid).toFixed())} · Remaining{' '}
            {exact(sum(open).toFixed())}
          </p>
        )}
        <details open={!item}>
          <summary>Schedule and payment history</summary>
          <div className="expense-scroll">
            {items.map((i) => (
              <div className="expense-heading" key={i.id}>
                <Button
                  variant="outline"
                  onClick={() => {
                    select(i.id);
                  }}
                >
                  {i.due}
                </Button>
                <span>
                  {i.reference} · {status(i, today)}
                </span>
                <span>
                  Paid {exact(i.paid)} / {exact(i.amount)}
                </span>
              </div>
            ))}
          </div>
        </details>
        <details>
          <summary>Contract and documents</summary>
          <p>
            {r.reference || 'No reference'} · Deposit {exact(r.deposit)} ·{' '}
            {r.expiry
              ? 'Expires ' + r.expiry + ' · ' + String(r.noticeDays) + ' days’ notice'
              : 'No expiry'}{' '}
            {r.renew ? '· Auto-renewal' : ''}
          </p>
          <p>{r.notes}</p>
          <p>
            {[r.costCentre, r.taxTag, r.treatment, r.renew ? 'Auto-renewal' : '']
              .filter(Boolean)
              .join(' · ')}
          </p>
          {files.map((f) => (
            <Button
              variant="outline"
              key={f.id}
              onClick={() => {
                file(f.id);
              }}
            >
              {f.name}
            </Button>
          ))}
          {write &&
            (data.storage ? (
              <label>
                Attach PDF, JPEG or PNG · 600 KiB max
                <input
                  type="file"
                  accept=".pdf,.png,.jpeg,.jpg"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) file(f);
                  }}
                />
              </label>
            ) : (
              <small>Private storage is unavailable. You can record the document reference.</small>
            ))}
        </details>
        <details>
          <summary>Change history</summary>
          {data.history
            .filter((e) => e.planId === plan.id)
            .map((e, n) => (
              <p key={n}>
                {new Date(e.at).toLocaleString()} · {e.actor} · {e.action}
              </p>
            ))}
        </details>
        {write && (
          <div className="expense-actions">
            {canEdit && (
              <Button
                variant="outline"
                onClick={() => {
                  change('edit');
                }}
              >
                Edit future payments
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                change('copy');
              }}
            >
              Duplicate
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                change('renew');
              }}
            >
              Renew contract
            </Button>
            {plan.state !== 'cancelled' && (
              <>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    op(plan.state === 'active' ? 'pause' : 'resume');
                  }}
                >
                  {plan.state === 'active' ? 'Pause' : 'Resume'}
                </Button>
                {canCancel && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      op('cancel');
                    }}
                  >
                    Cancel future payments
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
