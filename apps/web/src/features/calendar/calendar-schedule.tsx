import { edition } from '@/shared/edition';
import type { CalendarEntry } from '@erp/contracts';
import { Plus } from 'lucide-react';

const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0') + ':00');
const columnLabel = new Intl.DateTimeFormat(edition.locale, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const fullDate = new Intl.DateTimeFormat(edition.locale, { dateStyle: 'full', timeZone: 'UTC' });

export function CalendarChip({
  entry,
  open,
}: {
  entry: CalendarEntry;
  open: (entry: CalendarEntry) => void;
}) {
  return (
    <button
      type="button"
      className="calendar-chip"
      data-expense={'expenseStatus' in entry ? String(entry.expenseStatus) : undefined}
      data-kind={entry.kind}
      data-done={entry.state === 'done' || entry.bill?.settled === true ? true : undefined}
      title={entry.title}
      onClick={() => {
        open(entry);
      }}
    >
      {entry.dueTime && <time>{entry.dueTime}</time>}
      {entry.title}
    </button>
  );
}

interface ScheduleProps {
  dates: string[];
  entries: CalendarEntry[];
  today: string;
  selectedDate: string | undefined;
  disabled: boolean;
  create: (date: string, time: string | null) => void;
  open: (entry: CalendarEntry) => void;
  selectDate: (date: string) => void;
}

export function CalendarSchedule({
  dates,
  entries,
  today,
  selectedDate,
  disabled,
  create,
  open,
  selectDate,
}: ScheduleProps) {
  const slots = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const key = entry.dueDate + (entry.dueTime?.slice(0, 2) ?? '');
    const records = slots.get(key) ?? [];
    records.push(entry);
    slots.set(key, records);
  }
  return (
    <div
      className="calendar-schedule-scroll"
      role="region"
      aria-label="Hourly schedule"
      tabIndex={0}
    >
      <table
        className="calendar-schedule"
        data-week={dates.length > 1 || undefined}
        aria-label={dates.length > 1 ? 'Week schedule' : 'Day schedule'}
      >
        <thead>
          <tr>
            <th scope="col">{edition.zoneLabel}</th>
            {dates.map((date) => (
              <th key={date} scope="col" data-selected={date === selectedDate || undefined}>
                <button
                  type="button"
                  className="calendar-schedule-date"
                  aria-current={date === today ? 'date' : undefined}
                  onClick={() => {
                    selectDate(date);
                  }}
                >
                  {columnLabel.format(new Date(date + 'T00:00:00Z'))}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[null, ...hours].map((time) => (
            <tr key={time ?? 'all-day'} className={time ? undefined : 'calendar-all-day'}>
              <th scope="row">{time ?? 'All day'}</th>
              {dates.map((date) => {
                const entriesAtTime = slots.get(date + (time?.slice(0, 2) ?? '')) ?? [];
                const label = fullDate.format(new Date(date + 'T00:00:00Z'));
                return (
                  <td key={date} data-selected={date === selectedDate || undefined}>
                    <div className="calendar-slot">
                      {entriesAtTime.map((entry) => (
                        <CalendarChip key={entry.id} entry={entry} open={open} />
                      ))}
                      {!disabled && (
                        <button
                          type="button"
                          className="calendar-slot-add"
                          aria-label={
                            'Add entry on ' + label + (time ? ' at ' + time : ' · All day')
                          }
                          title={time ? 'Add entry at ' + time : 'Add all-day entry'}
                          onClick={() => {
                            create(date, time);
                          }}
                        >
                          <Plus size={15} aria-hidden />
                        </button>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
