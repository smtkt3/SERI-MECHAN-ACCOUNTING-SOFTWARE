'use client';

import { useState } from 'react';
import type {
  CorrectionChange,
  TicketLookups,
  TicketDetail,
  SupplierPayableItem,
} from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import { DecimalInput } from '@/shared/decimal-input';
import { exact } from '@/shared/format';
import { Failure } from '@/shared/ui';
import { ticketPath } from './ticketing-data';
import { parseFinancialDecimal } from '@erp/financial-math';

type Settlement = NonNullable<
  NonNullable<TicketDetail['receiptEdit']>['supplierSettlements']
>[number];
type Source = Extract<CorrectionChange, { kind: 'source' }>;
interface Choice {
  recipient: 'original' | 'corrected' | 'split' | '';
  evidence: string;
  redirects: Record<string, string>;
}
interface Credit {
  item: string;
  mode: 'apply' | 'refund' | '';
  amount: string;
  destination: string;
  evidence: string;
}
const empty: Credit = { item: '', mode: '', amount: '', destination: '', evidence: '' };

const positive = (n: string) =>
  /^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,4})?$/.test(n) && /[1-9]/.test(n);
export function useSupplierReview(
  detail: TicketDetail | undefined,
  moves: Source[],
  options: { id: string; name: string }[],
  accounts: TicketLookups['accounts'],
  changed: () => void,
  collect: boolean,
) {
  const [answers, setAnswers] = useState<Record<string, Choice>>({});
  const [credit, setCredit] = useState<Credit>(empty);
  const states = detail?.receiptEdit?.supplierSettlements ?? [];
  const groups = states.flatMap((s) => {
    const chosen = moves.filter((m) => s.lines.includes(m.line));
    if (!chosen.length || !positive(s.paid)) return [];
    const key = s.itemId + JSON.stringify(chosen);
    const answer = answers[key] ?? { recipient: '', evidence: '', redirects: {} };
    const targets = Array.from(new Map(chosen.map((m) => [m.sourceId, m])).values());
    return [{ s, key, chosen, answer, targets }];
  });
  const credits = states.filter((s) => positive(s.credit));
  function prepare(existing: CorrectionChange[]): CorrectionChange[] | string {
    const output: CorrectionChange[] = [...existing];
    if (credit.item) {
      if (moves.length || existing.length)
        return 'Save a supplier credit separately from other corrections.';
      if (!credit.evidence.trim() || !credit.destination || !positive(credit.amount))
        return 'Select a destination and enter the credit amount and evidence reference.';
      const s = credits.find((row) => row.itemId === credit.item);
      if (!s || parseFinancialDecimal(credit.amount).gt(parseFinancialDecimal(s.credit)))
        return 'The amount exceeds the available supplier credit.';
      const account = accounts.find((row) => row.id === credit.destination);
      if (credit.mode === 'refund' && !account)
        return 'Choose the account that received the supplier refund.';
      output.push({
        kind: 'supplierCredit',
        itemId: credit.item,
        amount: credit.amount,
        evidence: credit.evidence,
        destination:
          credit.mode === 'refund' && account
            ? { mode: 'refund', method: account.method, accountId: account.id }
            : { mode: 'apply', targetId: credit.destination },
      });
      return output;
    }
    for (const move of moves) {
      const group = groups.find((g) => g.chosen[0]?.line === move.line);
      if (!group) {
        output.push(move);
        continue;
      }
      const { answer, targets } = group;
      if (!answer.recipient || !answer.evidence.trim())
        return 'Confirm who received the supplier payment and enter its evidence reference.';
      const redirects =
        answer.recipient === 'split'
          ? targets.flatMap((target) => {
              const amount = answer.redirects[target.sourceId];
              return amount && positive(amount) ? [{ line: target.line, amount }] : [];
            })
          : [];
      if (
        answer.recipient === 'split' &&
        (!redirects.length ||
          Object.values(answer.redirects).some(
            (v) => v && !positive(v) && !/^0+(?:\.0+)?$/.test(v),
          ))
      )
        return 'Enter the exact amount received by each corrected supplier.';
      output.push({
        ...move,
        settlement: { recipient: answer.recipient, evidence: answer.evidence, redirects },
      });
    }
    return output;
  }
  const currency = detail?.document.currency ?? '';
  const content = detail && (
    <>
      {groups.map(({ s, key, answer, targets, chosen }) => {
        const update = (patch: Partial<Choice>) => {
          setAnswers((prev) => ({ ...prev, [key]: { ...answer, ...patch } }));
          changed();
        };
        return (
          <fieldset className="supplier-review" key={key}>
            <legend>Supplier payment · {s.supplier}</legend>
            <div className="sr-info">
              <b>
                {currency} {exact(s.paid)} paid
              </b>{' '}
              · {s.vouchers} · {s.face && exact(s.face)} cost
              <span>
                Changing {chosen.length} of {s.lines.length} tickets on this payable
              </span>
            </div>
            <div className="sr-fields">
              <label>
                Who received the payment?
                <select
                  value={answer.recipient}
                  onChange={(e) => {
                    update({ recipient: e.target.value as Choice['recipient'], redirects: {} });
                  }}
                >
                  <option value="">Check the payment evidence</option>
                  <option value="original">Original supplier · {s.supplier}</option>
                  {!s.matched && targets.length === 1 && (
                    <option value="corrected">Corrected supplier</option>
                  )}
                  {!s.matched && <option value="split">Split or specify amounts</option>}
                </select>
              </label>
              {answer.recipient === 'split' &&
                targets.map((target) => (
                  <label key={target.sourceId}>
                    Received by{' '}
                    {options.find((o) => o.id === target.sourceId)?.name ?? 'new source'}
                    <DecimalInput
                      inputMode="decimal"
                      value={answer.redirects[target.sourceId] ?? ''}
                      placeholder="0.00"
                      onChange={(e) => {
                        update({
                          redirects: { ...answer.redirects, [target.sourceId]: e.target.value },
                        });
                      }}
                    />
                  </label>
                ))}
              <label>
                Payment evidence reference
                <input
                  value={answer.evidence}
                  maxLength={120}
                  placeholder="Voucher or bank reference"
                  onChange={(e) => {
                    update({ evidence: e.target.value });
                  }}
                />
              </label>
            </div>
            <small>
              {s.matched
                ? 'Bank statement reviewed. Resolve the bank match before relabelling a payment.'
                : answer.recipient === 'corrected'
                  ? 'Apply up to the corrected ticket cost. Check the allocation in the preview.'
                  : 'Any amount left with the original supplier covers the remaining tickets first. Excess becomes available credit.'}
            </small>
          </fieldset>
        );
      })}
      {credits.length > 0 && (
        <CreditEditor
          credits={credits}
          currency={currency}
          accounts={accounts}
          collect={collect}
          credit={credit}
          set={(v) => {
            setCredit(v);
            changed();
          }}
        />
      )}
    </>
  );
  return { prepare, content };
}

function CreditEditor({
  credits,
  currency,
  accounts,
  credit,
  set,
  collect,
}: {
  credits: Settlement[];
  currency: string;
  accounts: TicketLookups['accounts'];
  credit: Credit;
  set: (v: Credit) => void;
  collect: boolean;
}) {
  const selected = credits.find((s) => s.itemId === credit.item);
  const [search, find] = useState('');
  const bills = useCompanyQuery<SupplierPayableItem[]>(
    ticketPath + '/supplier-items/' + (selected?.supplierId ?? ''),
    search ? { search } : {},
    Boolean(selected && credit.mode === 'apply'),
  );
  return (
    <fieldset className="supplier-review">
      <legend>Available supplier credit</legend>
      {credits.map((s) => (
        <div className="sr-info" key={s.itemId}>
          <b>
            {s.supplier} · {currency} {exact(s.credit)}
          </b>
          <span>{s.vouchers}</span>
          <button
            className="text-link"
            type="button"
            disabled={s.pending}
            onClick={() => {
              find('');
              set(selected === s ? empty : { ...empty, item: s.itemId, amount: s.credit });
            }}
          >
            {selected === s ? 'Keep as credit' : s.pending ? 'Settlement pending' : 'Use credit'}
          </button>
        </div>
      ))}
      {selected && (
        <div className="sr-fields">
          <label>
            Credit action
            <select
              value={credit.mode}
              onChange={(e) => {
                set({ ...credit, mode: e.target.value as Credit['mode'], destination: '' });
              }}
            >
              <option value="">Select action</option>
              <option value="apply">Apply to another bill</option>
              {collect && <option value="refund">Record refund received</option>}
            </select>
          </label>
          {credit.mode === 'apply' && (
            <>
              <label>
                Find bill
                <input
                  value={search}
                  onChange={(e) => {
                    find(e.target.value);
                    set({ ...credit, destination: '' });
                  }}
                />
              </label>
              <label>
                Outstanding bill
                <select
                  disabled={bills.isFetching}
                  value={credit.destination}
                  onChange={(e) => {
                    set({ ...credit, destination: e.target.value });
                  }}
                >
                  <option value="">
                    {bills.isFetching
                      ? 'Checking bills…'
                      : bills.data?.length
                        ? 'Select bill'
                        : 'No open bills'}
                  </option>
                  {bills.data?.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.documentNumber} · {i.reference} · {exact(i.remaining)}
                    </option>
                  ))}
                </select>
              </label>
              {bills.error && <Failure error={bills.error} />}
            </>
          )}
          {credit.mode === 'refund' && (
            <label>
              Refund received into
              <select
                value={credit.destination}
                onChange={(e) => {
                  set({ ...credit, destination: e.target.value });
                }}
              >
                <option value="">Choose receiving account</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.method}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Credit amount ({currency})
            <DecimalInput
              value={credit.amount}
              onChange={(e) => {
                set({ ...credit, amount: e.target.value });
              }}
            />
          </label>
          <label>
            Evidence reference
            <input
              value={credit.evidence}
              maxLength={120}
              onChange={(e) => {
                set({ ...credit, evidence: e.target.value });
              }}
            />
          </label>
        </div>
      )}
      {credit.mode === 'refund' && (
        <small>
          Record only funds already received today. Use the unique bank or cash receipt reference.
        </small>
      )}
    </fieldset>
  );
}
