import { edition } from '@/shared/edition';
import { ChevronDown, Mail } from 'lucide-react';
import {
  CALENDAR_REMINDER_DAYS,
  type CalendarEntry,
  type CalendarList,
  type CalendarSave,
} from '@erp/contracts';

type Reminder = NonNullable<CalendarEntry['reminders']>[number];
type ReminderDay = Reminder['daysBefore'];
type ReminderStatus = Reminder['status'];
type Assignee = CalendarList['assignees'][number];

const malaysiaTime = new Intl.DateTimeFormat(edition.locale, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: edition.timezone,
});

const shortMalaysiaTime = new Intl.DateTimeFormat(edition.locale, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: edition.timezone,
});

const millisecondsPerDay = 86_400_000;
const statusLabels: Record<ReminderStatus, string> = {
  pending: 'Pending',
  sending: 'Sending',
  sent: 'Sent',
  captured: 'Captured locally',
  failed: 'Failed',
  missed: 'Missed',
  suppressed: 'Skipped',
};

function savedReminders(entry: CalendarEntry): Reminder[] {
  if (entry.reminders) return entry.reminders;
  if (!entry.remind || !entry.reminderAt) return [];
  const status =
    entry.delivery ?? (entry.state === 'open' && !entry.bill?.settled ? 'pending' : 'suppressed');
  return [{ daysBefore: 1, scheduledAt: entry.reminderAt, status }];
}

export function savedReminderDays(entry: CalendarEntry): ReminderDay[] {
  if (!entry.remind) return [];
  const reminders = entry.reminders;
  return reminders
    ? CALENDAR_REMINDER_DAYS.filter((day) => reminders.some(({ daysBefore }) => day === daysBefore))
    : [1];
}

export function refreshReminders(data: CalendarList | undefined) {
  let next = Infinity;
  const now = Date.now();
  for (const entry of data?.items ?? []) {
    if (entry.state !== 'open' || !entry.remind || entry.bill?.settled) continue;
    for (const reminder of savedReminders(entry)) {
      if (reminder.status === 'pending' || reminder.status === 'sending') {
        next = Math.min(next, Date.parse(reminder.scheduledAt) - now);
      }
    }
  }
  // Refresh when delivery is due and recheck overnight for very distant schedules.
  return Number.isFinite(next) ? Math.min(millisecondsPerDay, Math.max(60_000, next)) : false;
}

function daysLabel(days: ReminderDay) {
  return days === 1 ? '1 day before' : String(days) + ' days before';
}

function dateLabel(timestamp: number) {
  return malaysiaTime.format(timestamp) + ' ' + edition.zoneLabel;
}

function Status({ status, scheduledAt }: { status: ReminderStatus; scheduledAt: number }) {
  const label =
    status === 'pending' && scheduledAt > Date.now() ? 'Scheduled' : statusLabels[status];
  return (
    <span className="calendar-reminder-status" data-status={status}>
      {label}
    </span>
  );
}

function ReminderTime({ timestamp }: { timestamp: number }) {
  return <time dateTime={new Date(timestamp).toISOString()}>{dateLabel(timestamp)}</time>;
}

export function CalendarReminderHistory({ entry }: { entry: CalendarEntry }) {
  const reminders = savedReminders(entry).toSorted((a, b) => b.daysBefore - a.daysBefore);
  const next = reminders.find(({ status }) => status === 'pending' || status === 'sending');
  const attention = reminders.find(({ status }) => status === 'failed' || status === 'missed');
  const primary = attention ?? next ?? reminders.at(-1);
  if (!primary)
    return (
      <small className="calendar-reminder-off">
        <Mail size={13} aria-hidden />
        {entry.remind ? 'Reminder scheduled' : 'Reminders off'}
      </small>
    );
  return (
    <details className="calendar-reminder-history">
      <summary>
        <Mail size={13} aria-hidden />
        <span className="sr-only">Email reminder</span>
        <Status status={primary.status} scheduledAt={Date.parse(primary.scheduledAt)} />
        {next && (
          <time dateTime={next.scheduledAt}>
            {primary !== next && 'Next · '}
            {shortMalaysiaTime.format(Date.parse(next.scheduledAt))} {edition.zoneLabel}
          </time>
        )}
        <ChevronDown className="calendar-reminder-chevron" size={14} aria-hidden />
      </summary>
      <ul className="calendar-reminder-list">
        {reminders.map(({ daysBefore, scheduledAt, status }) => {
          const timestamp = Date.parse(scheduledAt);
          return (
            <li key={daysBefore} className="calendar-reminder-row">
              <div>
                <strong>{daysLabel(daysBefore)}</strong>
                <ReminderTime timestamp={timestamp} />
              </div>
              <Status status={status} scheduledAt={timestamp} />
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function CalendarReminderFields({
  draft,
  entry,
  assignee,
  disabled,
  change,
}: {
  draft: CalendarSave;
  entry: CalendarEntry | undefined;
  assignee: Assignee | undefined;
  disabled: boolean;
  change: (reminderDays: ReminderDay[]) => void;
}) {
  const selected = draft.reminderDays ?? [];
  const existing =
    entry?.dueDate === draft.dueDate &&
    entry.assigneeId === draft.assigneeId &&
    (entry.bill?.id ?? null) === draft.billId
      ? savedReminders(entry)
      : [];
  const dateAtNine = Date.parse(draft.dueDate + 'T09:00:00' + edition.offset);
  const settled = entry?.bill?.id === draft.billId && entry.bill.settled;
  const active = draft.state === 'open' && !settled;

  const schedule = Number.isFinite(dateAtNine)
    ? CALENDAR_REMINDER_DAYS.toReversed().filter((daysBefore) => selected.includes(daysBefore))
    : [];

  return (
    <fieldset className="calendar-reminder-fields" disabled={disabled}>
      <legend>Email reminders</legend>
      <label className="calendar-reminder-enable">
        <input
          name="remind"
          type="checkbox"
          aria-label={'Email at 9:00 AM ' + edition.timeLabel}
          checked={draft.remind}
          onChange={(event) => {
            change(event.currentTarget.checked ? [1] : []);
          }}
        />
        <span>Send at 9:00 AM {edition.timeLabel}</span>
      </label>
      {draft.remind && (
        <>
          <p className="calendar-reminder-recipient">
            <Mail size={13} aria-hidden />
            <span>
              {assignee ? (
                <>
                  To <strong>{assignee.name}</strong>
                </>
              ) : (
                'Choose a recipient'
              )}
            </span>
          </p>
          <div className="calendar-reminder-picker">
            <span className="calendar-reminder-caption">Days before due date</span>
            <div
              className="calendar-reminder-options"
              role="group"
              aria-label="Days before due date"
            >
              {CALENDAR_REMINDER_DAYS.map((daysBefore) => {
                const isChecked = selected.includes(daysBefore);
                return (
                  <label
                    key={daysBefore}
                    className="calendar-reminder-choice"
                    data-selected={isChecked || undefined}
                  >
                    <input
                      type="checkbox"
                      name="reminderDays"
                      value={daysBefore}
                      aria-label={daysLabel(daysBefore)}
                      checked={isChecked}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        change(
                          CALENDAR_REMINDER_DAYS.filter((day) =>
                            day === daysBefore ? checked : selected.includes(day),
                          ),
                        );
                      }}
                    />
                    <span>
                      {daysBefore} {daysBefore === 1 ? 'day' : 'days'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          {schedule.length > 0 && (
            <div className="calendar-reminder-preview">
              <span className="calendar-reminder-caption">Schedule preview</span>
              <ul className="calendar-reminder-list" aria-label="Schedule preview">
                {schedule.map((daysBefore) => {
                  const scheduledAt = dateAtNine - daysBefore * millisecondsPerDay;
                  const saved = existing.find((reminder) => reminder.daysBefore === daysBefore);
                  const windowClosed = scheduledAt + 15 * 3_600_000 <= Date.now();
                  const history = saved && saved.status !== 'pending' && saved.status !== 'sending';
                  const status = history
                    ? saved.status
                    : !active || (!saved && windowClosed)
                      ? 'suppressed'
                      : saved?.status;
                  return (
                    <li key={daysBefore} className="calendar-reminder-row">
                      <div>
                        <strong>{daysLabel(daysBefore)}</strong>
                        <ReminderTime timestamp={scheduledAt} />
                      </div>
                      {status ? (
                        <Status status={status} scheduledAt={scheduledAt} />
                      ) : (
                        <span className="calendar-reminder-status">On save</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
