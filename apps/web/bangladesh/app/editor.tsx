import { formatEntry } from '../../src/shared/business-input';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, Save, Info } from 'lucide-react';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { enteredAmount, formatted, checkAmounts, evidence, previewAmounts } from './amounts';
import { SectionCard, AccessTable, Schedule, Lines, lineDefaults } from './controls';
import { taka } from './edition';
import type { Sheet, Section } from './forms';
import { useMenu } from './catalogue';
import { href, type Item } from './routes';
import { reference } from './register-data';
import type { Draft, Values } from './preview-store';
export interface Choices {
  agents: { id: string; phone: string | null; label: string; limit: string | null }[];
  routes: { label: string; sector: string; carrier: string; type: string; sell: string }[];
}
interface Props {
  page: Item;
  sheet: Sheet;
  company: string;
  today: string;
  choices?: Choices;
  drafts: Draft[];
  initial?: Draft;
  source?: Draft;
  save: (draft: Draft) => void;
}
function initialValues(sheet: Sheet, today: string, company: string, drafts: Draft[]): Values {
  const profile = drafts.find((d) => d.view === 'tax-profile')?.fields;
  const defaults: Values = {
    'Legal name': profile?.['Legal name'] ?? company,
    'Supplier BIN': profile?.BIN ?? '',
    BIN: profile?.BIN ?? '',
    'Supply address': profile?.['Registered address'] ?? '',
    'Time zone': 'Asia/Dhaka',
    'Base currency': 'BDT',
    Direction: 'Receive',
  };
  const values: Values = {};
  for (const f of sheet.sections.flatMap((s) => s.fields)) {
    if (
      f.kind === 'day' &&
      [
        'Entry date',
        'Issue date',
        'Date',
        'Purchase date',
        'Deduction date',
        'Bank transaction date',
      ].includes(f.name)
    )
      values[f.name] = today;
    else if (f.kind === 'month') values[f.name] = today.slice(0, 7);
    else if (defaults[f.name] && (!f.options || f.options.includes(defaults[f.name] ?? '')))
      values[f.name] = defaults[f.name] ?? '';
  }
  return values;
}
// Copy into another editable working sheet only on explicit navigation.
function copyDetails(source: Draft | undefined, view: string, ticket?: string): Values {
  if (!source) return {};
  const f = source.fields;
  if (source.view === 'tax-invoices' && view === 'vat-sales') {
    const total = previewAmounts(source.view, f, source.lines);
    return Object.fromEntries(
      ['Invoice reference', 'Issue date', 'Buyer', 'Buyer BIN', 'Value excl. VAT', 'SD', 'VAT'].map(
        (key) => [key, total[key] ?? f[key] ?? ''],
      ),
    );
  }

  if (source.view === 'receipt' && view === 'refund') {
    const line = source.lines.find((l) => l['Ticket no.'] === ticket) ?? source.lines[0];
    return {
      Receipt: reference(source),
      receiptId: source.id,
      PNR: f.PNR ?? '',
      Party: f['Walk-in customer'] ? 'Walk-in customer' : (f.Agent ?? ''),
      Source: f.Source ?? '',
      Carrier: f.Carrier ?? '',
      'Ticket no.': line?.['Ticket no.'] ?? '',
      'Sell price': line?.['Sell price'] ?? '',
    };
  }
  if (source.view === 'receipt' && view === 'receipt-voucher') {
    const total = previewAmounts(source.view, f, source.lines);
    const common = Object.fromEntries(
      ['Source', 'Agent', 'Route', 'PNR', 'Travel date'].map((key) => [key, f[key] ?? '']),
    );
    return {
      ...common,
      Receipt: reference(source),
      receiptId: source.id,
      Phone: f.Phone ?? '',
      'Issue date': f['Entry date'] ?? '',
      Cash: f['Walk-in customer'] ?? '',
      Tickets: String(source.lines.length),
      'Cost price': total.Costing ?? '',
      'Sell price': total.Selling ?? '',
      'Net total': total['Net total'] ?? '',
      Paid: '',
    };
  }
  return {};
}
function price(fields: Values) {
  try {
    const fare = enteredAmount(fields.Fare),
      commission = enteredAmount(fields.Commission);
    if (commission.gt('100')) return null;
    const net = fields.Net ? decimal(fields.Net) : fare.minus(fare.times(commission).div('100'));
    const cost = net.plus(enteredAmount(fields.Tax));
    return decimal(cost.toFixed()).toFixed();
  } catch {
    return null;
  }
}
export function Editor({
  page,
  sheet,
  company,
  today,
  choices,
  drafts,
  initial,
  source,
  save,
}: Props) {
  const menu = useMenu();
  const view = page.id;
  const sale = view === 'receipt';

  const review = useRef<HTMLDialogElement>(null);
  const voucher = [
    'receipt-voucher',
    'contra-vouchers',
    'payment-vouchers',
    'receive-vouchers',
    'journals',
    'supplier-payments',
    'hotel-invoices',
    'incentive-invoices',
  ].includes(view);
  const direct = voucher && !initial;
  const reviewable = voucher || view === 'refund';
  const lookup = view === 'receipt-voucher' || view === 'refund';
  const receipts = drafts.filter((d) => d.view === 'receipt');
  const [fields, update] = useState<Values>(
    () =>
      initial?.fields ?? {
        ...initialValues(sheet, today, company, drafts),
        ...copyDetails(source, view),
      },
  );
  const [lines, replace] = useState<Values[]>(
    () =>
      initial?.lines ??
      (sheet.detail ? (view === 'journals' ? [{}, {}] : [lineDefaults(view)]) : []),
  );
  const [warning, warn] = useState('');
  const [checked, confirm] = useState(false);
  const [target, select] = useState('0');
  const amounts = formatted(view, fields, lines);
  const cost = price(fields);
  const selectedAir = choices?.routes.find((route) => route.label === fields.Route);
  const agent = choices?.agents.find((a) => a.label === fields.Agent);
  const year = drafts.find(
    (d) =>
      d.view === 'fiscal-year' &&
      d.fields.From &&
      d.fields.To &&
      fields['Entry date'] &&
      d.fields.From <= fields['Entry date'] &&
      d.fields.To >= fields['Entry date'],
  );
  const display: Values = {
    ...fields,
    ...amounts,
    'Fiscal year': year?.fields['Year name'] ?? '',
    'Receipt no.': initial ? reference(initial) : 'On submit',
    'Voucher no.': 'On posting',
  };
  if (sale)
    Object.assign(display, {
      Sector: selectedAir?.sector ?? '',
      Type: selectedAir?.type ?? '',
      Carrier: selectedAir?.carrier ?? '',
      Tickets: String(lines.length),
      'Credit limit': agent?.limit ? taka(agent.limit) : '',
      Cost: cost === null ? '' : taka(cost),
      'Tax total': formattedTax(fields.Tax),
    });
  function suggestionsOf(id: string, key: string) {
    return drafts
      .filter((d) => d.view === id)
      .flatMap((d) => (d.fields[key] ? [d.fields[key]] : []));
  }
  const accounts = suggestionsOf('account', 'Name');
  const suggestions = {
    Receipt: receipts.map(reference),
    'Ticket no.': receipts.flatMap((r) => r.lines.map((l) => l['Ticket no.'] ?? '')),
    Agent: choices?.agents.map((a) => a.label) ?? [],
    Route: choices?.routes.map((r) => r.label) ?? [],
    Source: suggestionsOf('source', 'Name'),
    Account: accounts,
    'Bank cost account': accounts,
    Role: suggestionsOf('roles', 'Name'),
    Staff: suggestionsOf('register', 'Username'),
    'Treatment reference': suggestionsOf('tax-rules', 'Treatment name'),
  };
  function resetHints() {
    warn('');
    confirm(false);
  }
  function set(name: string, value: string) {
    if (name === 'PNR') value = value.trim().toUpperCase();
    resetHints();
    const next = { ...fields, [name]: value };
    if (lookup && (name === 'Receipt' || (name === 'Ticket no.' && view === 'refund'))) {
      const hit = receipts.find((r) =>
        name === 'Receipt'
          ? reference(r) === value.trim().toUpperCase() ||
            (!!value.trim() && r.fields.PNR?.toUpperCase() === value.trim().toUpperCase())
          : r.lines.some((l) => l['Ticket no.'] === value.trim()),
      );
      if (hit)
        Object.assign(
          next,
          copyDetails(hit, view, name === 'Ticket no.' ? value.trim() : undefined),
        );
      else if (fields.receiptId) {
        for (const key of Object.keys(
          copyDetails(
            receipts.find((r) => r.id === fields.receiptId),
            view,
          ),
        ))
          if (key !== name) next[key] = '';
      }
    }
    if (name === 'Walk-in customer' && value) next.Agent = '';
    if (view === 'refund' && next['Refund type'] === 'Full')
      next['Refund value'] = next['Sell price'] ?? '';
    if (name === 'Route' && sale) {
      const route = choices?.routes.find((r) => r.label === value);
      if (route?.sell && !next.Sell) next.Sell = route.sell;
    }
    if ((view === 'roles' || view === 'permissions') && name.includes('.')) {
      const id = name.split('.')[0] ?? '';
      if (value) next[id + '.view'] = 'yes';
      else if (name.endsWith('.view'))
        for (const action of menu.find((i) => i.id === id)?.actions ?? [])
          next[id + '.' + action] = '';
    }
    update(next);
  }
  function change(rows: Values[]) {
    resetHints();
    replace(rows);
    if (!rows.some((_, i) => String(i) === target)) select('0');
  }
  function calculate() {
    if (!cost || (!fields.Net && !fields.Fare) || !fields.Sell) {
      warn('Enter fare or net and sell price. Check commission and four-decimal precision.');
      return;
    }
    change(
      lines.map((l, i) =>
        String(i) === target ? { ...l, 'Cost price': cost, 'Sell price': fields.Sell ?? '' } : l,
      ),
    );
  }
  function submit(action: 'check' | 'save' | 'review' | 'post') {
    if (
      (view === 'vat-sales' || view === 'tax-invoices') &&
      drafts.some(
        (d) =>
          d.view === view &&
          d.id !== initial?.id &&
          d.fields['Invoice reference']?.trim().toLowerCase() ===
            fields['Invoice reference']?.trim().toLowerCase(),
      )
    ) {
      warn('This invoice reference already has a draft here. Open Drafts to edit it.');
      return;
    }
    if (sale || view === 'refund') {
      const numbers = (sale ? lines : [fields]).map((l) => l['Ticket no.']?.trim() ?? '');
      if (sale && !/^[A-Za-z0-9]{1,6}$/.test(fields.PNR?.trim() ?? '')) {
        warn('Enter a PNR with 1 to 6 letters or digits.');
        return;
      }
      if (numbers.some((n) => !/^\d{8,13}$/.test(n))) {
        warn('Enter 8 to 13 digits for each ticket number.');
        return;
      }
      if (
        sale &&
        drafts.some(
          (r) =>
            r.view === 'receipt' &&
            r.id !== initial?.id &&
            r.lines.some((l) => numbers.includes(l['Ticket no.'] ?? '')),
        )
      ) {
        warn('A ticket number is already on another receipt.');
        return;
      }
    }
    const error = checkAmounts(view, fields, lines);
    if (error) {
      warn(error);
      return;
    }
    if (action === 'post') {
      warn('');
      review.current?.showModal();
      return;
    }
    if (action === 'check') {
      confirm(true);
      warn('');
      return;
    }
    const title = [fields[sheet.key]?.trim(), lines[0]?.['Ticket no.']].find(Boolean) ?? page.title;
    const id = initial?.id ?? crypto.randomUUID();
    const record = sale
      ? {
          ...fields,
          Sector: selectedAir?.sector ?? '',
          Carrier: selectedAir?.carrier ?? '',
          Type: selectedAir?.type ?? '',
          customerId: agent?.id ?? '',
          Phone: agent?.phone ?? '',
        }
      : fields;
    save({
      id,
      version: crypto.randomUUID(),
      revision: (initial?.revision ?? 0) + 1,
      ...(reviewable && { review: action === 'review' ? 'submitted' : 'draft' }),
      title: sale ? reference({ id, view }) + ' · ' + title : title,
      view,
      fields: record,
      lines: sale
        ? lines.map((l) => ({ ...l, 'Ticket no.': l['Ticket no.']?.trim() ?? '' }))
        : lines,
    });
  }
  function card(s: Section) {
    return (
      <SectionCard key={s.name} section={s} fields={display} set={set} suggestions={suggestions}>
        {sale && s.name === 'Receipt details' && (
          <Link
            prefetch={false}
            href={href('receipt-voucher') + (initial ? '&draft=' + initial.id : '')}
          >
            Receipt voucher <ArrowRight size={14} />
          </Link>
        )}
        {s.name === 'Route pricing' && lines.length > 1 && (
          <select
            aria-label="Price ticket"
            value={target}
            onChange={(e) => {
              select(e.target.value);
            }}
          >
            {lines.map((_, i) => (
              <option value={String(i)} key={i}>
                Ticket {i + 1}
              </option>
            ))}
          </select>
        )}
      </SectionCard>
    );
  }
  const entries = drafts.filter((d) => d.view === view);
  return (
    <form
      onInputCapture={formatEntry}
      onBlurCapture={formatEntry}
      className={'bdEditor' + (sale ? ' bdSale' : '')}
      autoComplete="off"
      method="post"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !review.current?.open) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        submit('save');
      }}
    >
      <div className="bdStack">
        {view === 'calendar' && (
          <Schedule
            date={fields.Date ?? today}
            choose={(v) => {
              set('Date', v);
            }}
            dates={entries.map((d) => d.fields.Date ?? '')}
          />
        )}
        {view === 'vat-return' && (
          <section className="panel bdPanel">
            <div className="bdTitle line">
              <h3>Register drafts · {fields['Tax period']}</h3>
              <small>Reference only</small>
            </div>
            <div className="bdTotals bdEvidence">
              {evidence(drafts, fields['Tax period'] ?? '').map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <b>{taka(v)}</b>
                </div>
              ))}
            </div>
          </section>
        )}
        {(sale ? sheet.sections.slice(0, 2) : sheet.sections).map(card)}
        {sheet.detail && (
          <Lines view={view} section={sheet.detail} fields={fields} lines={lines} change={change} />
        )}
        {(view === 'permissions' || view === 'roles') && <AccessTable fields={fields} set={set} />}
        {!sale && amounts && Object.keys(amounts).length > 0 && (
          <div className="panel bdTotals">
            {Object.entries(amounts).map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
        )}
        {view === 'refund' && (
          <small>
            Preview assumes customer credit reduces the due first. Finance must review this example.
          </small>
        )}
        {sheet.note && (
          <p className="bdHint">
            <Info size={15} />
            {sheet.note}
          </p>
        )}
      </div>
      {sale && (
        <div className="bdRail bdStack">
          {sheet.sections.slice(2).map((s) => (
            <div key={s.name}>
              {card(s)}
              {s.name === 'Route pricing' && (
                <button className="applyPrice" type="button" onClick={calculate}>
                  Apply cost and sell price
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="bdActions">
        {(!amounts || warning) && (
          <div className="issue" role="alert">
            {warning || 'Check amounts and deductions.'}
          </div>
        )}
        {checked && (
          <span className="tag">
            <CheckCircle2 size={15} />
            Details checked
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            if (e.currentTarget.form?.reportValidity()) submit('check');
          }}
        >
          Check details
        </button>
        <button type="submit" className={direct ? '' : 'primary'} title="Ctrl+Enter or Cmd+Enter">
          <Save size={16} />
          {sale ? 'Submit' : reviewable ? 'Save draft' : 'Save'}
        </button>
        {initial && reviewable && (
          <button
            type="button"
            onClick={(e) => {
              if (e.currentTarget.form?.reportValidity()) submit('review');
            }}
          >
            Submit for review
          </button>
        )}
        {direct && (
          <>
            <button
              type="button"
              className="primary"
              aria-haspopup="dialog"
              aria-describedby="posting-off"
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity()) submit('post');
              }}
            >
              Save &amp; Post
            </button>
            <small id="posting-off">Preview only · ledger posting off</small>
            <dialog className="bdPosting" ref={review} aria-labelledby="review-title">
              <h2 id="review-title">Posting preview</h2>
              <p>
                {page.title} · {fields['Entry date']} · BDT
              </p>
              <dl>
                {Object.entries({
                  ...amounts,
                  ...(fields.Amount && { Amount: taka(fields.Amount) }),
                }).map(([label, value]) => (
                  <div className="line" key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <p>Nothing has been posted. This frontend test can only keep a draft in this tab.</p>
              <div className="tools">
                <button type="button" onClick={() => review.current?.close()}>
                  Back to edit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    review.current?.close();
                    submit('save');
                  }}
                >
                  Save draft
                </button>
                <button type="button" disabled>
                  Post to ledger
                </button>
              </div>
            </dialog>
          </>
        )}
      </div>
    </form>
  );
}
function formattedTax(raw?: string) {
  return raw ? taka(raw) : '';
}
