import { useState } from 'react';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { useMenu } from './catalogue';
import { DateInput } from '../../src/shared/date-input';

import { type Field, type Section } from './forms';
import type { Values } from './preview-store';
import { accountingDay } from './edition';

type Setter = (name: string, value: string) => void;
export function Control({
  field: f,
  value = '',
  set,
  index,
  suggestions,
  disabled = false,
}: {
  field: Field;
  value?: string;
  set: Setter;
  index?: number;
  suggestions?: string[];
  disabled?: boolean;
}) {
  const money = f.kind === 'money',
    decimal = money || f.kind === 'percent';
  const id = f.name.replaceAll(' ', '-') + '-choices';
  const label = f.name + (index === undefined ? '' : ' ' + String(index + 1));
  const props = { 'aria-label': label, required: f.required && !disabled, disabled };
  const caption = (
    <span>
      {f.name}
      {props.required && <i aria-hidden="true"> *</i>}
    </span>
  );
  if (f.kind === 'check')
    return (
      <label className="check">
        <input
          {...props}
          type="checkbox"
          checked={value === 'yes'}
          onChange={(e) => {
            set(f.name, e.target.checked ? 'yes' : '');
          }}
        />
        {caption}
      </label>
    );
  return (
    <label>
      {caption}
      {f.kind === 'day' || f.kind === 'month' ? (
        <DateInput
          {...props}
          type={f.kind === 'day' ? 'date' : 'month'}
          timeZone="Asia/Dhaka"
          value={value}
          onChange={(e) => {
            set(f.name, e.target.value);
          }}
        />
      ) : f.options ? (
        <select
          {...props}
          value={value}
          onChange={(e) => {
            set(f.name, e.target.value);
          }}
        >
          <option value="">{f.name === 'Prefix' ? '—' : 'Select'}</option>
          {f.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : (
        <div className={'bdControl' + (decimal ? ' amount' : '')}>
          {money && <span>৳</span>}
          <input
            {...props}
            type={f.kind === 'time' || f.kind === 'email' ? f.kind : 'text'}
            inputMode={decimal ? 'decimal' : f.kind === 'whole' ? 'numeric' : undefined}
            list={suggestions?.length ? id : undefined}
            pattern={
              decimal
                ? '(0|[1-9][0-9]{0,15})([.][0-9]{1,4})?'
                : f.kind === 'whole'
                  ? '[0-9]+'
                  : undefined
            }
            title={
              decimal ? 'Enter a nonnegative amount with up to four decimal places' : undefined
            }
            readOnly={f.kind === 'readonly'}
            value={value}
            maxLength={150}
            placeholder={money ? '0.00' : f.kind === 'readonly' ? '—' : ''}
            onChange={(e) => {
              set(f.name, e.target.value);
            }}
          />
          {f.kind === 'percent' && <span>%</span>}
          {suggestions?.length ? (
            <datalist id={id}>
              {suggestions.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          ) : null}
        </div>
      )}
    </label>
  );
}
export function SectionCard({
  section,
  fields,
  set,
  suggestions,
  children,
}: {
  section: Section;
  fields: Values;
  set: Setter;
  suggestions: Record<string, string[]>;
  children?: React.ReactNode;
}) {
  return (
    <section className="panel bdPanel">
      <div className="line bdTitle">
        <h3>{section.name}</h3>
        {children}
      </div>
      <div className="bdGrid" data-fields={section.fields.length}>
        {section.fields.map((f) => (
          <Control
            key={f.name}
            field={f}
            value={fields[f.name]}
            set={set}
            suggestions={suggestions[f.name]}
            disabled={
              (section.name === 'Agent and itinerary' &&
                f.name === 'Agent' &&
                fields['Walk-in customer'] === 'yes') ||
              (f.name === 'Refund value' && fields['Refund type'] === 'Full')
            }
          />
        ))}
      </div>
    </section>
  );
}
export function lineDefaults(view: string): Values {
  if (view === 'receipt') return { Type: 'Adult' };
  if (view === 'receipt-voucher') return { Method: 'Cash' };
  return {};
}
export function Lines({
  view,
  section,
  lines,
  change,
  fields,
}: {
  view: string;
  section: Section;
  lines: Values[];
  change: (lines: Values[]) => void;
  fields: Values;
}) {
  const sale = view === 'receipt';
  return (
    <section className="panel bdPanel bdLines">
      <div className="line bdTitle">
        <h3>
          {section.name} details <small>{lines.length}</small>
        </h3>
        <button
          type="button"
          onClick={() => {
            change([...lines, lineDefaults(view)]);
          }}
        >
          <Plus size={15} />
          Add {section.name.toLowerCase()}
        </button>
      </div>
      {lines.map((line, i) => (
        <div
          key={i}
          className="bdRow"
          style={{ '--count': section.fields.length } as React.CSSProperties}
        >
          <b>{i + 1}</b>
          {section.fields.map((field) => (
            <Control
              key={field.name}
              field={field}
              index={i}
              value={line[field.name]}
              set={(k, v) => {
                change(lines.map((l, n) => (i === n ? { ...l, [k]: v } : l)));
              }}
            />
          ))}
          <div className="tools">
            <button
              type="button"
              aria-label={'Delete ' + section.name.toLowerCase() + ' ' + String(i + 1)}
              className="remove"
              onClick={() => {
                change(lines.length > 1 ? lines.filter((_, n) => n !== i) : [lineDefaults(view)]);
              }}
            >
              <Trash2 size={15} />
            </button>
            {sale && (
              <button
                type="button"
                aria-label={'Print ticket ' + String(i + 1)}
                onClick={(e) => {
                  const el = e.currentTarget.closest('.bdRow');
                  el?.setAttribute('data-print', 'yes');
                  try {
                    window.print();
                  } finally {
                    el?.removeAttribute('data-print');
                  }
                }}
              >
                <Printer size={15} />
              </button>
            )}
          </div>
          {sale && (
            <div className="printTicket">
              <h2>Ticket preview · {line['Ticket no.']}</h2>
              <p>
                {line.Prefix} {line['PAX name']} · {line.Type}
              </p>
              <p>
                {fields.Route} · {fields['Travel date']} · PNR {fields.PNR}
              </p>
              <p>BDT {line['Sell price']}</p>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
export function AccessTable({ fields, set }: { fields: Values; set: Setter }) {
  const [q, search] = useState('');
  const actions = ['view', 'create', 'edit', 'cancel', 'post', 'print'] as const;
  const rows = useMenu().filter((i) => i.title.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <section className="panel bdPanel">
      <div className="line bdTitle">
        <h3>Workflow permissions</h3>
        <input
          type="search"
          placeholder="Find workflow"
          aria-label="Find workflow"
          value={q}
          onChange={(e) => {
            search(e.target.value);
          }}
        />
      </div>
      <div className="overflow accessRows">
        <table>
          <thead>
            <tr>
              <th>Workflow</th>
              {actions.map((a) => (
                <th key={a}>{a}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.id}>
                <td>{i.title}</td>
                {actions.map((a) => {
                  const k = i.id + '.' + a;
                  return (
                    <td key={k}>
                      {i.actions.includes(a) ? (
                        <input
                          type="checkbox"
                          aria-label={i.title + ' ' + a}
                          checked={fields[k] === 'yes'}
                          onChange={(e) => {
                            set(k, e.target.checked ? 'yes' : '');
                          }}
                        />
                      ) : (
                        '—'
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
export function Schedule({
  date,
  choose,
  dates,
}: {
  date: string;
  choose: (date: string) => void;
  dates: string[];
}) {
  if (!date) return null;
  const month = date.slice(0, 7),
    first = new Date(month + '-01T00:00Z'),
    last = new Date(first);
  last.setUTCMonth(first.getUTCMonth() + 1, 0);
  return (
    <section className="panel bdPanel">
      <div className="line bdTitle">
        <h3>
          {first.toLocaleDateString('en-BD', {
            month: 'long',
            year: 'numeric',
            timeZone: 'Asia/Dhaka',
          })}
        </h3>
        <small>Dhaka time</small>
      </div>
      <div className="bdCalendar">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
          <small key={d}>{d}</small>
        ))}
        {Array.from({ length: first.getUTCDay() }, (_, i) => (
          <span key={i} />
        ))}
        {Array.from({ length: last.getUTCDate() }, (_, i) => {
          const value = month + '-' + String(i + 1).padStart(2, '0');
          return (
            <button
              type="button"
              key={value}
              aria-label={accountingDay(value)}
              aria-pressed={date === value}
              onClick={() => {
                choose(value);
              }}
            >
              {i + 1}
              {dates.includes(value) && <i />}
            </button>
          );
        })}
      </div>
    </section>
  );
}
