'use client';
import { edition } from './edition';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

const months = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat(edition.locale, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2020, month, 1)),
  ),
);
const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fullDate = new Intl.DateTimeFormat(edition.locale, { dateStyle: 'full', timeZone: 'UTC' });

function utcDate(year: number, month: number, day = 1) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function shiftDays(date: Date, by: number) {
  return utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + by);
}

function inMonth(day: number, year: number, month: number) {
  const lastDay = utcDate(year, month + 1, 0).getUTCDate();
  return utcDate(year, month, Math.min(day, lastDay));
}

function dateKey(date: Date, monthOnly: boolean) {
  const year = date.getUTCFullYear();
  return year < 1 || year > 9999 ? '' : date.toISOString().slice(0, monthOnly ? 7 : 10);
}

interface DatePickerProps {
  id: string;
  field: HTMLInputElement;
  trigger: HTMLButtonElement;
  today: string;
  onChoose: (value: string) => void;
  onClose: () => void;
}

export function DatePicker({ id, field, trigger, today, onChoose, onClose }: DatePickerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const focusCell = useRef<HTMLButtonElement>(null);
  const focusAfterMove = useRef(true);
  const monthOnly = field.type === 'month';
  const keyLength = monthOnly ? 7 : 10;
  const selected = field.value.slice(0, keyLength);
  const currentDay = today.slice(0, keyLength);
  const min = field.min.slice(0, keyLength);
  const max = field.max.slice(0, keyLength);
  const allowed = (key: string) => Boolean(key) && (!min || key >= min) && (!max || key <= max);
  const starting =
    selected || (min && currentDay < min ? min : max && currentDay > max ? max : currentDay);
  const [cursor, setCursor] = useState(
    () => new Date((monthOnly ? starting + '-01' : starting) + 'T00:00:00Z'),
  );
  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const day = cursor.getUTCDate();
  const first = utcDate(year, month);
  const gridStart = shiftDays(first, -first.getUTCDay());
  const columns = monthOnly ? 3 : 7;
  const rowCount = monthOnly ? 4 : 6;
  const period = monthOnly ? 'year' : 'month';
  const cursorKey = dateKey(cursor, monthOnly);
  const previous = inMonth(day, year - (monthOnly ? 1 : 0), month - (monthOnly ? 0 : 1));
  const next = inMonth(day, year + (monthOnly ? 1 : 0), month + (monthOnly ? 0 : 1));

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!popup) return;
    const element = popup;

    function position() {
      const anchor = field.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      if (anchor.bottom < 0 || anchor.top > height) {
        element.hidePopover();
        return;
      }
      const left = Math.max(8, Math.min(anchor.left, width - element.offsetWidth - 8));
      const below = anchor.bottom + 6;
      const above = anchor.top - element.offsetHeight - 6;
      const top = below + element.offsetHeight <= height - 8 ? below : above;
      element.style.left = String(left) + 'px';
      element.style.top =
        String(Math.max(8, Math.min(top, height - element.offsetHeight - 8))) + 'px';
    }

    element.showPopover({ source: trigger });
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(field);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [field, trigger]);

  useLayoutEffect(() => {
    if (!focusAfterMove.current) return;
    focusAfterMove.current = false;
    focusCell.current?.focus({ preventScroll: true });
  }, [cursorKey]);

  function move(target: Date, focus = false) {
    if (!dateKey(target, monthOnly)) return;
    focusAfterMove.current = focus;
    setCursor(target);
  }

  function choose(key: string) {
    if (!allowed(key)) return;
    if (field.type === 'datetime-local') {
      onChoose(key + (field.value.slice(10) || 'T00:00'));
    } else {
      onChoose(key);
    }
  }

  function gridKey(event: KeyboardEvent<HTMLButtonElement>, index: number, date: Date) {
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
      Home: -(index % columns),
      End: columns - 1 - (index % columns),
    };
    const offset = Object.hasOwn(offsets, event.key) ? offsets[event.key] : undefined;
    if (offset !== undefined) {
      event.preventDefault();
      move(monthOnly ? utcDate(year, date.getUTCMonth() + offset) : shiftDays(date, offset), true);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const delta = event.key === 'PageUp' ? -1 : 1;
      const byYear = monthOnly || event.shiftKey;
      move(inMonth(day, year + (byYear ? delta : 0), month + (byYear ? 0 : delta)), true);
    }
  }

  return createPortal(
    <div
      id={id}
      ref={panel}
      popover="auto"
      className="accounting-date-picker"
      role="dialog"
      aria-label={monthOnly ? 'Choose month' : 'Choose date'}
      onToggle={(event) => {
        if (event.newState === 'closed') onClose();
      }}
    >
      <div className="accounting-date-toolbar">
        <button
          type="button"
          aria-label={'Previous ' + period}
          disabled={!dateKey(previous, monthOnly)}
          onClick={() => {
            move(previous);
          }}
        >
          <ChevronLeft size={17} aria-hidden="true" />
        </button>
        {!monthOnly && (
          <select
            aria-label="Month"
            value={month}
            onChange={(event) => {
              move(inMonth(day, year, Number(event.target.value)));
            }}
          >
            {months.map((name, index) => (
              <option key={name} value={index}>
                {name}
              </option>
            ))}
          </select>
        )}
        <input
          key={year}
          type="number"
          aria-label="Year"
          min={1}
          max={9999}
          defaultValue={year}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onBlur={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (Number.isInteger(value) && value >= 1 && value <= 9999) {
              if (value !== year) move(inMonth(day, value, month));
            } else {
              event.currentTarget.value = String(year);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          aria-label={'Next ' + period}
          disabled={!dateKey(next, monthOnly)}
          onClick={() => {
            move(next);
          }}
        >
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
      <div
        className="accounting-date-grid"
        data-months={monthOnly || undefined}
        role="grid"
        aria-label={
          monthOnly ? 'Months of ' + String(year) : (months[month] ?? '') + ' ' + String(year)
        }
      >
        {!monthOnly && (
          <div role="row" className="accounting-date-weekdays">
            {weekdayNames.map((name) => (
              <span role="columnheader" key={name}>
                {name}
              </span>
            ))}
          </div>
        )}
        {Array.from({ length: rowCount }, (_, row) => (
          <div role="row" key={row}>
            {Array.from({ length: columns }, (_, column) => {
              const index = row * columns + column;
              const date = monthOnly ? utcDate(year, index) : shiftDays(gridStart, index);
              const key = dateKey(date, monthOnly);
              const active = Boolean(key) && key === cursorKey;
              return (
                <div role="gridcell" key={index} aria-selected={Boolean(key) && key === selected}>
                  {key && (
                    <button
                      type="button"
                      className="accounting-date-cell"
                      aria-label={
                        monthOnly
                          ? (months[index] ?? '') + ' ' + String(year)
                          : fullDate.format(date)
                      }
                      aria-current={key === currentDay ? 'date' : undefined}
                      aria-disabled={!allowed(key) || undefined}
                      data-adjacent={(!monthOnly && date.getUTCMonth() !== month) || undefined}
                      ref={active ? focusCell : undefined}
                      tabIndex={active ? 0 : -1}
                      onClick={() => {
                        choose(key);
                      }}
                      onKeyDown={(event) => {
                        gridKey(event, index, date);
                      }}
                    >
                      {monthOnly ? months[index]?.slice(0, 3) : date.getUTCDate()}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="accounting-date-footer">
        {!field.required && (
          <button
            type="button"
            disabled={!selected}
            onClick={() => {
              onChoose('');
            }}
          >
            Clear
          </button>
        )}
        <button
          type="button"
          disabled={!allowed(currentDay)}
          onClick={() => {
            choose(currentDay);
          }}
        >
          {monthOnly ? 'This month' : 'Today'}
        </button>
      </div>
    </div>,
    field.closest('dialog') ?? document.body,
  );
}
