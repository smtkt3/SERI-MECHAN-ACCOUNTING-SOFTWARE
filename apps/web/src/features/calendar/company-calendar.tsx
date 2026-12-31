'use client';
import { CardNotice } from '@/features/ticketing/card-notice';
import { edition } from '@/shared/edition';
import { allowsSection } from '@erp/contracts';

import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, List, Plus } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  calendarSaveSchema,
  type CalendarEntry,
  type CalendarList,
  type CalendarSave,
  type CalendarVersion,
} from '@erp/contracts';
import { useSearchParams, useRouter } from 'next/navigation';
import { useExpenses } from '@/features/expenses/commitments';
import { status as expenseStatus, remaining } from '@/features/expenses/model';
import { exact as expenseAmount } from '@/shared/format';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { showFormIssues } from '@/shared/form-validation';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import {
  BillAmounts,
  CalendarAccountField,
  CalendarBillField,
  PayableAmounts,
} from './calendar-financial-fields';
import { SearchSelect } from '@/shared/search-select';
import {
  CalendarReminderFields,
  CalendarReminderHistory,
  refreshReminders,
  savedReminderDays,
} from './calendar-reminders';
import { CalendarChip, CalendarSchedule } from './calendar-schedule';
import './calendar.css';

const path = 'operations/calendar';
const zone = edition.timezone;
const dayLabel = new Intl.DateTimeFormat(edition.locale, { dateStyle: 'medium', timeZone: 'UTC' });
const weekdayLabel = new Intl.DateTimeFormat(edition.locale, { weekday: 'long', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat(edition.locale, {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const kindLabel = { note: 'Note', task: 'Task', bill: 'Bill', payable: 'Payable account' };
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const views = ['Month', 'Week', 'Day'] as const;
type View = (typeof views)[number];

function day(date: Date) {
  return date.toISOString().slice(0, 10);
}
function atUtc(date: string) {
  return new Date(date + 'T00:00:00Z');
}
function malaysiaToday() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
function shiftDay(date: string, by: number) {
  const shifted = atUtc(date);
  shifted.setUTCDate(shifted.getUTCDate() + by);
  return day(shifted);
}
function calendarDays(view: View, date: string) {
  if (view === 'Day') return [date];
  const first = view === 'Month' ? date.slice(0, 7) + '-01' : date;
  const start = shiftDay(first, -atUtc(first).getUTCDay());
  return Array.from({ length: view === 'Month' ? 42 : 7 }, (_, index) => shiftDay(start, index));
}
export function CompanyCalendar({ base }: { base: string }) {
  const workspace = useCompany();
  const verification = useCommandVerification();
  const periodHeading = useId();
  const assigneeWarning = useId();
  const search = useSearchParams();
  const focus = search.get('entry');
  const focusId =
    focus && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(focus) ? focus : undefined;
  const today = malaysiaToday();
  const [view, setView] = useState<View>('Month');
  const [cursor, setCursor] = useState(today);
  const [chosenDate, setChosenDate] = useState<string>();
  const [filter, setFilter] = useState<
    'all' | 'expenses' | 'payroll' | 'collections' | 'meetings' | CalendarSave['kind']
  >('all');
  const router = useRouter();
  const expenses = useExpenses();
  const [draft, setDraft] = useState<CalendarSave>();
  const [original, setOriginal] = useState<CalendarSave>();
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const titleField = useRef<HTMLInputElement>(null);
  const agendaPanel = useRef<HTMLDivElement>(null);
  const editing = draft?.operationId;
  const changed = Boolean(
    draft &&
    original &&
    (Object.entries(draft).some(
      ([key, value]) => key !== 'reminderDays' && value !== original[key as keyof CalendarSave],
    ) ||
      draft.reminderDays?.join(',') !== original.reminderDays?.join(',')),
  );
  const { dirty } = workspace;
  useEffect(() => {
    dirty(changed);
    return () => {
      dirty(false);
    };
  }, [changed, dirty]);
  useEffect(() => {
    if (editing) titleField.current?.focus();
  }, [editing]);
  const month = cursor.slice(0, 7);
  const days = calendarDays(view, cursor);
  const from = days[0] ?? cursor;
  const to = days.at(-1) ?? cursor;
  const periodLabel =
    view === 'Month'
      ? monthLabel.format(atUtc(cursor))
      : view === 'Week'
        ? dayLabel.formatRange(atUtc(from), atUtc(to))
        : dayLabel.format(atUtc(cursor));
  const list = useCompanyQuery<CalendarList>(
    path,
    { from, to, ...(focusId ? { focus: focusId } : {}) },
    true,
    refreshReminders,
  );
  const auditor = workspace.caps.roles.includes('external_auditor');
  const may = (action: 'create' | 'edit' | 'cancel') =>
    !auditor && allowsSection(workspace.caps.sectionAccess, '/calendar', action);
  const readOnly = !may('create');
  const charges = new Map(expenses.data?.items.map((i) => [i.id, i]));
  const contracts = new Map(expenses.data?.plans.map((p) => [p.noticeId, p]));
  const entries = (list.data?.items ?? []).map((entry) => {
    const bill = charges.get(entry.id),
      contract = contracts.get(entry.id);
    if (bill) {
      const state = expenseStatus(bill, today);
      return {
        ...entry,
        expenseStatus: state,
        title:
          bill.rule.name +
          ' · ' +
          (state === 'paid' ? 'Paid' : expenseAmount(remaining(bill).toFixed()) + ' · ' + state),
      };
    }
    return contract
      ? { ...entry, expenseStatus: 'soon', title: 'Review · ' + contract.rule.name }
      : entry;
  });
  const focused = focusId ? entries.find((entry) => entry.id === focusId) : undefined;
  const visible = entries.filter((entry) => {
    if (filter === 'all') return true;
    if (charges.has(entry.id) || contracts.has(entry.id)) return filter === 'expenses';
    if (filter === 'payroll') return /^payroll/i.test(entry.title);
    if (filter === 'collections')
      return (
        entry.controlArea === 'collections' ||
        /^(payment follow-up|credit return ·)/i.test(entry.title)
      );
    if (filter === 'meetings') return /^meeting/i.test(entry.title);
    return entry.kind === filter;
  });
  const agendaDate = chosenDate ?? (view === 'Day' ? cursor : undefined);
  const agenda = agendaDate
    ? visible.filter((entry) => entry.dueDate === agendaDate)
    : visible.filter(
        (entry) => entry.dueDate >= today && entry.state === 'open' && entry.bill?.settled !== true,
      );
  const agendaEntries =
    focused && focused.dueDate !== agendaDate && !agenda.some((entry) => entry.id === focused.id)
      ? [...agenda, focused]
      : agenda;
  const financial =
    draft?.kind === 'bill' ||
    draft?.kind === 'payable' ||
    entries.some((entry) => entry.bill !== null || entry.payable !== null);
  const version = useCompanyQuery<CalendarVersion>(path + '/version', {}, financial, () => 5_000)
    .data?.version;
  const loadedVersion = list.data?.financialVersion;
  const reload = list.refetch;
  useEffect(() => {
    if (version && loadedVersion && version !== loadedVersion) void reload();
  }, [version, loadedVersion, reload]);
  const assignees = list.data?.assignees ?? [];
  const payrollReminder = search.get('payrollReminder') === '1';
  const receipt = search.get('collection') ?? '';
  const collection = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,79}$/.test(receipt) ? receipt : '';
  const requestedDay = search.get('callOn') ?? '';
  const callOn =
    /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) &&
    requestedDay >= today &&
    requestedDay <= shiftDay(today, 730) &&
    Number.isFinite(Date.parse(requestedDay)) &&
    new Date(requestedDay).toISOString().slice(0, 10) === requestedDay
      ? requestedDay
      : today;
  const reminderOpened = useRef(false);
  const payrollUser = assignees.find((user) => user.id === workspace.profile.id)?.id;
  useEffect(() => {
    if (
      (!payrollReminder && !collection) ||
      reminderOpened.current ||
      readOnly ||
      !payrollUser ||
      draft
    )
      return;
    reminderOpened.current = true;
    const reminder: CalendarSave = {
      operationId: crypto.randomUUID(),
      kind: 'task',
      title: collection ? 'Payment follow-up · ' + collection : 'Payroll payment',
      notes: '',
      dueDate: collection ? callOn : shiftDay(today, 1),
      dueTime: null,
      assigneeId: payrollUser,
      billId: null,
      accountId: null,
      state: 'open',
      remind: !collection,
      reminderDays: collection ? [] : [1],
    };
    setOriginal(reminder);
    setDraft(reminder);
    setChosenDate(reminder.dueDate);
    setCursor(reminder.dueDate);
  }, [payrollReminder, readOnly, payrollUser, today, draft, collection, callOn]);
  const selectedAssignee = assignees.find(({ id }) => id === draft?.assigneeId);
  const missingAssigneeEmail = draft?.remind && selectedAssignee?.hasEmail === false;
  const editedEntry = draft?.id ? entries.find(({ id }) => id === draft.id) : undefined;

  function navigate(by: number) {
    if (view === 'Month') {
      const next = atUtc(month + '-01');
      next.setUTCMonth(next.getUTCMonth() + by);
      setCursor(day(next));
    } else {
      setCursor(shiftDay(cursor, by * (view === 'Week' ? 7 : 1)));
    }
    setChosenDate(undefined);
  }

  function changeView(next: View) {
    if (view === next) return;
    setCursor(chosenDate ?? cursor);
    setView(next);
  }

  function replaceDraft(next?: CalendarSave) {
    if (submitting || (changed && !window.confirm('Discard your unsaved calendar changes?')))
      return false;
    setDraft(next);
    setOriginal(next);
    setFeedback('');
    setFailure(undefined);
    if (next) setChosenDate(next.dueDate);
    return true;
  }

  function selectDate(date: string) {
    if (!replaceDraft()) return;
    setChosenDate(date);
    if (window.matchMedia('(max-width: 1100px)').matches) {
      requestAnimationFrame(() => {
        agendaPanel.current?.focus({ preventScroll: true });
        agendaPanel.current?.scrollIntoView({ block: 'start' });
      });
    }
  }

  function create(date: string, time: string | null = null) {
    if (submitting || readOnly) return;
    replaceDraft({
      operationId: crypto.randomUUID(),
      kind: 'note',
      title: '',
      notes: '',
      dueDate: date,
      dueTime: time,
      assigneeId:
        assignees.find((user) => user.id === workspace.profile.id)?.id ?? assignees[0]?.id ?? '',
      billId: null,
      accountId: null,
      state: 'open',
      remind: true,
      reminderDays: [1],
    });
  }

  function edit(entry: CalendarEntry) {
    if (submitting) return;
    if (entry.controlArea) {
      if (!changed || window.confirm('Discard unsaved calendar changes?'))
        router.push(base + '/' + entry.controlArea + '?task=' + entry.id);
      return;
    }
    if (charges.has(entry.id) || contracts.has(entry.id)) {
      if (!changed || window.confirm('Discard unsaved calendar changes?'))
        router.push(
          base +
            '/expenses?' +
            (charges.has(entry.id)
              ? 'item=' + entry.id
              : 'plan=' + (contracts.get(entry.id)?.id ?? '')),
        );
      return;
    }
    if (!may('edit')) {
      selectDate(entry.dueDate);
      return;
    }
    replaceDraft({
      id: entry.id,
      version: entry.version,
      operationId: crypto.randomUUID(),
      kind: entry.kind,
      title: entry.title,
      notes: entry.notes,
      dueDate: entry.dueDate,
      dueTime: entry.dueTime,
      assigneeId: entry.assigneeId,
      billId: entry.bill?.id ?? null,
      accountId: entry.payable?.id ?? null,
      state: entry.state,
      remind: entry.remind,
      reminderDays: savedReminderDays(entry),
    });
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || submitting || inFlight.current) return;
    if (missingAssigneeEmail) {
      showFormIssues(event.currentTarget, [
        {
          field: 'assigneeId',
          message: 'Choose a staff member with an account email or turn off email reminders.',
        },
      ]);
      return;
    }
    const parsed = calendarSaveSchema.safeParse(draft);
    if (!parsed.success) {
      const unmatched = showFormIssues(
        event.currentTarget,
        parsed.error.issues.map(({ path, message }) => ({
          field: path,
          message: path[0] === 'title' ? 'Enter a title.' : message,
        })),
      );
      setFeedback(unmatched[0]?.message ?? '');
      return;
    }
    if (!verification.authorize()) return;
    inFlight.current = true;
    setSubmitting(true);
    setFeedback('');
    setFailure(undefined);
    try {
      await erp(
        workspace.generation,
        path,
        workspace.scope,
        {},
        { method: 'POST', body: parsed.data },
      );
      setChosenDate(parsed.data.dueDate);
      setCursor(parsed.data.dueDate);
      setDraft(undefined);
      setOriginal(undefined);
      if (filter !== 'all' && filter !== parsed.data.kind) setFilter('all');
      await workspace.refreshAfterChange(path);
    } catch (error) {
      if (!verification.promptFor(error)) setFailure(error);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="stack calendar-workspace">
      {verification.dialog}
      <PageHeading title="Calendar" />
      {list.error && <Failure error={list.error} />}
      {list.data?.hasMore && (
        <Notice title="More calendar entries" tone="info">
          Open a narrower date range to find an entry.
        </Notice>
      )}
      <div className="calendar-layout">
        <section className="panel calendar-board" aria-labelledby={periodHeading}>
          <header className="panel-heading calendar-toolbar">
            <div className="calendar-period-nav" role="group" aria-label="Calendar date navigation">
              <Button
                type="button"
                variant="outline"
                className="calendar-arrow"
                aria-label={'Previous ' + view.toLowerCase()}
                onClick={() => {
                  navigate(-1);
                }}
              >
                <ChevronLeft size={15} aria-hidden />
              </Button>
              <h2 id={periodHeading} aria-live="polite">
                {periodLabel}
              </h2>
              <Button
                type="button"
                variant="outline"
                className="calendar-arrow"
                aria-label={'Next ' + view.toLowerCase()}
                onClick={() => {
                  navigate(1);
                }}
              >
                <ChevronRight size={15} aria-hidden />
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCursor(today);
                  setChosenDate(undefined);
                }}
              >
                Today
              </Button>
            </div>
            <div className="calendar-toolbar-actions">
              <div className="calendar-view-switch" role="group" aria-label="Calendar view">
                {views.map((option) => (
                  <Button
                    key={option}
                    type="button"
                    variant={view === option ? 'primary' : 'ghost'}
                    aria-pressed={view === option}
                    onClick={() => {
                      changeView(option);
                    }}
                  >
                    {option}
                  </Button>
                ))}
              </div>
              <select
                aria-label="Calendar entry type"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value as typeof filter);
                }}
              >
                <option value="all">All entries</option>
                {expenses.enabled && <option value="expenses">Regular expenses</option>}
                <option value="payroll">Payroll</option>
                <option value="collections">Collections</option>
                <option value="meetings">Meetings</option>
                <option value="note">Notes</option>
                <option value="task">Tasks</option>
                <option value="bill">Bills</option>
                <option value="payable">Payable accounts</option>
              </select>
              {!readOnly && (
                <Button
                  disabled={!list.data || submitting}
                  type="button"
                  onClick={() => {
                    create(chosenDate ?? cursor);
                  }}
                >
                  <Plus size={14} aria-hidden /> New entry
                </Button>
              )}
            </div>
          </header>
          {list.isPending && (
            <p className="calendar-loading" role="status">
              Loading calendar…
            </p>
          )}
          {view === 'Month' ? (
            <>
              <div className="calendar-weekdays">
                {weekdays.map((weekday) => (
                  <b key={weekday}>{weekday}</b>
                ))}
              </div>
              <div className="calendar-grid">
                {days.map((date) => {
                  const records = visible.filter((entry) => entry.dueDate === date);
                  const label = dayLabel.format(atUtc(date));
                  return (
                    <div
                      key={date}
                      className="calendar-day"
                      data-selected={chosenDate === date || undefined}
                      data-today={date === today || undefined}
                      data-outside={date.slice(0, 7) !== month || undefined}
                    >
                      <div className="calendar-day-heading">
                        <button
                          type="button"
                          className="calendar-day-add"
                          disabled={!list.data || submitting}
                          aria-current={date === today ? 'date' : undefined}
                          aria-label={(readOnly ? 'View entries on ' : 'Add entry on ') + label}
                          onClick={() => {
                            if (readOnly) selectDate(date);
                            else create(date);
                          }}
                        >
                          {!readOnly && <Plus size={14} aria-hidden />}
                          <span className="calendar-day-number">{atUtc(date).getUTCDate()}</span>
                        </button>
                        {!readOnly && records.length > 0 && records.length <= 3 && (
                          <button
                            type="button"
                            className="calendar-day-events"
                            disabled={submitting}
                            aria-label={'View entries on ' + label}
                            title="View entries"
                            onClick={() => {
                              selectDate(date);
                            }}
                          >
                            <List size={14} aria-hidden />
                          </button>
                        )}
                      </div>
                      {records.length > 0 && (
                        <button
                          type="button"
                          className="calendar-day-count"
                          disabled={submitting}
                          aria-label={
                            'View ' +
                            String(records.length) +
                            (records.length === 1 ? ' entry' : ' entries') +
                            ' on ' +
                            label
                          }
                          onClick={() => {
                            selectDate(date);
                          }}
                        >
                          <List size={13} aria-hidden />
                          {records.length}
                        </button>
                      )}
                      {records.slice(0, 3).map((entry) => (
                        <CalendarChip key={entry.id} entry={entry} open={edit} />
                      ))}
                      {records.length > 3 && (
                        <button
                          type="button"
                          className="calendar-more"
                          aria-label={'View all ' + String(records.length) + ' entries on ' + label}
                          onClick={() => {
                            selectDate(date);
                          }}
                        >
                          +{records.length - 3} more
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <CalendarSchedule
              dates={days}
              entries={visible}
              today={today}
              selectedDate={agendaDate}
              disabled={!list.data || submitting || readOnly}
              create={create}
              open={edit}
              selectDate={selectDate}
            />
          )}
        </section>
        <div className="stack calendar-side" ref={agendaPanel} tabIndex={-1}>
          {!draft && failure !== undefined && <Failure error={failure} />}
          {draft ? (
            <Panel title={draft.id ? 'Edit entry' : 'New entry'}>
              <form
                key={draft.operationId}
                className="calendar-form"
                onSubmit={(event) => {
                  void save(event);
                }}
              >
                {failure !== undefined && <Failure error={failure} />}
                {feedback && <p role="alert">{feedback}</p>}
                <label>
                  Type
                  <select
                    name="kind"
                    disabled={submitting}
                    value={draft.kind}
                    onChange={(e) => {
                      const kind = e.target.value as CalendarSave['kind'];
                      setDraft({
                        ...draft,
                        kind,
                        billId: kind === 'bill' ? draft.billId : null,
                        accountId: kind === 'payable' ? draft.accountId : null,
                      });
                    }}
                  >
                    <option value="note">Note</option>
                    <option value="task">Task</option>
                    {(list.data?.canLinkBill === true || draft.kind === 'bill') && (
                      <option value="bill">Linked bill</option>
                    )}
                    {(list.data?.canLinkAccount === true || draft.kind === 'payable') && (
                      <option value="payable">Payable account</option>
                    )}
                  </select>
                </label>
                {draft.kind === 'payable' && (
                  <CalendarAccountField
                    accountId={draft.accountId ?? null}
                    version={version}
                    disabled={submitting}
                    select={(account) => {
                      setDraft({
                        ...draft,
                        accountId: account.id,
                        title: draft.title.length ? draft.title : account.name,
                      });
                    }}
                  />
                )}
                {draft.kind === 'bill' && (
                  <CalendarBillField
                    billId={draft.billId}
                    date={cursor}
                    initialBills={list.data?.bills ?? []}
                    linkedBill={
                      entries.find((entry) => entry.bill?.id === draft.billId)?.bill ?? undefined
                    }
                    version={version}
                    disabled={submitting}
                    select={(bill) => {
                      setDraft({
                        ...draft,
                        billId: bill.id,
                        dueDate: bill.dueDate,
                        title: draft.title.length ? draft.title : 'Supplier bill ' + bill.number,
                      });
                    }}
                  />
                )}
                <label>
                  Title
                  <input
                    name="title"
                    disabled={submitting}
                    ref={titleField}
                    value={draft.title}
                    required
                    maxLength={150}
                    onChange={(e) => {
                      setDraft({ ...draft, title: e.target.value });
                    }}
                  />
                </label>
                <label>
                  Due date
                  <DateInput
                    name="dueDate"
                    disabled={submitting}
                    type="date"
                    required
                    readOnly={draft.kind === 'bill'}
                    value={draft.dueDate}
                    onChange={(e) => {
                      setDraft({ ...draft, dueDate: e.target.value });
                    }}
                  />
                </label>
                <label>
                  Time ({edition.zoneLabel}, optional)
                  <input
                    name="dueTime"
                    disabled={submitting}
                    type="time"
                    step={60}
                    value={draft.dueTime ?? ''}
                    onChange={(event) => {
                      setDraft({ ...draft, dueTime: event.target.value || null });
                    }}
                  />
                </label>
                <SearchSelect
                  name="assigneeId"
                  required
                  label="Assigned to"
                  placeholder="Select staff"
                  searchHint="Search by name"
                  emptyMessage="No matching staff."
                  options={assignees.map((user) => ({
                    id: user.id,
                    label: user.name,
                    ...(user.hasEmail === false ? { detail: 'No account email' } : {}),
                  }))}
                  value={draft.assigneeId || null}
                  disabled={submitting}
                  descriptionId={missingAssigneeEmail ? assigneeWarning : undefined}
                  onSelect={(assigneeId) => {
                    setDraft({ ...draft, assigneeId });
                  }}
                />
                {missingAssigneeEmail && (
                  <small id={assigneeWarning} className="field-error">
                    This staff member has no account email. Choose a different recipient or turn off
                    email reminders.
                  </small>
                )}
                <label>
                  Notes
                  <textarea
                    name="notes"
                    disabled={submitting}
                    rows={4}
                    value={draft.notes}
                    maxLength={4000}
                    onChange={(e) => {
                      setDraft({ ...draft, notes: e.target.value });
                    }}
                  />
                </label>
                {draft.id && (
                  <label>
                    Status
                    <select
                      name="state"
                      disabled={submitting}
                      value={draft.state}
                      onChange={(e) => {
                        setDraft({ ...draft, state: e.target.value as CalendarSave['state'] });
                      }}
                    >
                      <option value="open">Open</option>
                      <option value="done">Done</option>
                      {may('cancel') && <option value="cancelled">Cancelled</option>}
                    </select>
                  </label>
                )}
                <CalendarReminderFields
                  draft={draft}
                  entry={editedEntry}
                  assignee={selectedAssignee}
                  disabled={submitting}
                  change={(reminderDays) => {
                    setDraft({ ...draft, reminderDays, remind: reminderDays.length > 0 });
                  }}
                />
                <div className="calendar-form-actions">
                  <Button type="submit" disabled={submitting || !list.data}>
                    {submitting ? 'Saving…' : 'Save entry'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={submitting}
                    onClick={() => {
                      replaceDraft();
                    }}
                  >
                    Close
                  </Button>
                </div>
              </form>
            </Panel>
          ) : (
            <Panel
              title={agendaDate ? dayLabel.format(atUtc(agendaDate)) : 'Upcoming'}
              aside={
                agendaDate &&
                !readOnly && (
                  <Button
                    type="button"
                    variant="outline"
                    className="calendar-agenda-add"
                    disabled={!list.data || submitting}
                    onClick={() => {
                      create(agendaDate);
                    }}
                  >
                    <Plus size={14} aria-hidden /> Add entry
                  </Button>
                )
              }
            >
              <CardNotice base={base} date={agendaDate} calendar />
              <CalendarAgenda
                entries={agendaEntries}
                today={today}
                selectedDay={agendaDate}
                base={base}
                open={edit}
              />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
function CalendarAgenda({
  entries,
  today,
  selectedDay,
  base,
  open,
}: {
  entries: CalendarEntry[];
  today: string;
  selectedDay?: string;
  base: string;
  open: (entry: CalendarEntry) => void;
}) {
  const tomorrow = shiftDay(today, 1);
  const byDate = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const group = byDate.get(entry.dueDate);
    if (group) group.push(entry);
    else byDate.set(entry.dueDate, [entry]);
  }

  return (
    <div className="calendar-agenda">
      {!entries.length && (
        <p className="calendar-agenda-empty">
          {selectedDay ? 'No entries on this date.' : 'No upcoming entries in this view.'}
        </p>
      )}
      {Array.from(byDate)
        .sort(([first], [second]) => first.localeCompare(second))
        .map(([date, group]) => {
          const value = atUtc(date);
          const label =
            date === today ? 'Today' : date === tomorrow ? 'Tomorrow' : weekdayLabel.format(value);
          return (
            <div className="calendar-agenda-group" key={date} data-due-date={date}>
              {date !== selectedDay && (
                <h3 className="calendar-agenda-date" data-today={date === today || undefined}>
                  <span>{label}</span>
                  <time dateTime={date}>{dayLabel.format(value)}</time>
                </h3>
              )}
              {group.map((entry) => (
                <AgendaEntry key={entry.id} entry={entry} base={base} open={open} />
              ))}
            </div>
          );
        })}
    </div>
  );
}

function AgendaEntry({
  entry,
  base,
  open,
}: {
  entry: CalendarEntry;
  base: string;
  open: (entry: CalendarEntry) => void;
}) {
  const completion = entry.bill?.settled ? 'Settled' : entry.state === 'done' ? 'Done' : null;
  return (
    <article
      className="calendar-agenda-entry"
      data-kind={entry.kind}
      data-entry-id={entry.id}
      data-expense={'expenseStatus' in entry ? String(entry.expenseStatus) : undefined}
    >
      <button
        type="button"
        className="calendar-agenda-title"
        onClick={() => {
          open(entry);
        }}
      >
        <CalendarDays size={15} aria-hidden />
        <span>{entry.title}</span>
      </button>
      <div className="calendar-agenda-meta">
        <span className="calendar-agenda-kind">
          {'expenseStatus' in entry ? 'Expense' : kindLabel[entry.kind]}
        </span>
        {entry.dueTime && (
          <time dateTime={entry.dueDate + 'T' + entry.dueTime + ':00' + edition.offset}>
            {entry.dueTime} {edition.zoneLabel}
          </time>
        )}
        <span>{entry.assignee}</span>
        {completion && <span className="calendar-agenda-completion">{completion}</span>}
      </div>
      {entry.notes && <p className="calendar-agenda-notes">{entry.notes}</p>}
      {entry.bill && (
        <>
          <WorkspaceLink
            className="text-link calendar-agenda-account"
            href={base + '/ticketing/' + entry.bill.documentId}
          >
            {entry.bill.number} · {entry.bill.supplier}
          </WorkspaceLink>
          <BillAmounts bill={entry.bill} />
        </>
      )}
      {entry.payable && (
        <>
          <p className="calendar-agenda-account">
            {entry.payable.code}
            {entry.title !== entry.payable.name && ' · ' + entry.payable.name}
          </p>
          <PayableAmounts account={entry.payable} />
        </>
      )}
      <CalendarReminderHistory entry={entry} />
    </article>
  );
}
