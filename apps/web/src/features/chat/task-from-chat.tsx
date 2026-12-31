import { useState } from 'react';
import {
  allowsSection,
  calendarSaveSchema,
  type CalendarList,
  type CalendarSave,
  type StaffMessage,
} from '@erp/contracts';
import { CalendarPlus, ExternalLink } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { companyPath } from '@/entities/workspace';
import { useCommandVerification } from '@/features/auth/command-verification';
import {
  CalendarAccountField,
  CalendarBillField,
} from '@/features/calendar/calendar-financial-fields';
import { CalendarReminderFields } from '@/features/calendar/calendar-reminders';
import '@/features/calendar/calendar.css';
import { erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { Failure } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { readLink, messageLink } from './record-links';

const calendar = 'operations/calendar';
function today(timeZone: string) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
function TaskStatus({ focus }: { focus: string }) {
  const { timezone } = useCompany();
  const date = today(timezone);
  const { data } = useCompanyQuery<CalendarList>(
    calendar,
    { from: date, to: date, focus },
    true,
    () => 30000,
  );
  const item = data?.items.find((e) => e.id === focus);
  return item ? (
    <small>
      {item.state} · {item.dueDate}
    </small>
  ) : null;
}
export function MessageBody({ text, close }: { text: string; close: () => void }) {
  const { company, caps } = useCompany();
  const link = readLink(text);
  if (!link) return <p dir="auto">{text}</p>;
  return (
    <div className="sc-record">
      <WorkspaceLink onNavigate={close} href={companyPath(company) + link.path}>
        Open {link.label} <ExternalLink size={13} />
      </WorkspaceLink>
      {link.focus && allowsSection(caps.sectionAccess, '/calendar') && (
        <TaskStatus focus={link.focus} />
      )}
    </div>
  );
}
export function TaskFromChat({
  message,
  close,
  share,
  initialDate,
}: {
  initialDate?: string;
  message: Pick<StaffMessage, 'text'>;
  close: () => void;
  share?: (text: string) => void;
}) {
  const ws = useCompany();
  const verify = useCommandVerification();
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<unknown>();
  const [hint, warn] = useState('');
  const day = today(ws.timezone);
  const { data, error: loadError } = useCompanyQuery<CalendarList>(calendar, {
    from: day,
    to: day,
  });
  const [draft, set] = useState<CalendarSave>(() => ({
    operationId: crypto.randomUUID(),
    kind: 'task',
    title: message.text.split('\n')[0]?.slice(0, 150) ?? '',
    notes: initialDate ? '' : message.text,
    dueDate: initialDate ?? day,
    dueTime: null,
    assigneeId: ws.profile.id,
    billId: null,
    accountId: null,
    state: 'open',
    remind: false,
    reminderDays: [],
  }));
  const assignee = data?.assignees.find((u) => u.id === draft.assigneeId);
  async function save() {
    if (busy || saved) return;
    const input = calendarSaveSchema.safeParse(draft);
    if (!input.success || !assignee || (!assignee.hasEmail && draft.remind)) {
      warn('Check the title, date, assigned staff, email and any linked bill or account.');
      return;
    }
    if (!verify.authorize()) return;
    setBusy(true);
    fail(undefined);
    warn('');
    try {
      const result = await erp<{ id: string }>(
        ws.generation,
        calendar,
        ws.scope,
        {},
        { method: 'POST', body: input.data },
      );
      setSaved('/calendar?entry=' + result.id);
      await ws.refreshAfterChange(calendar);
    } catch (err) {
      if (!verify.promptFor(err)) fail(err);
    } finally {
      setBusy(false);
    }
  }
  if (saved)
    return (
      <div className="sc-form" role="status">
        <h3>Saved to Calendar</h3>
        <b>{draft.title}</b>
        <span>
          {assignee?.name} · {draft.dueDate}
        </span>
        <div className="sc-tools">
          <button type="button" onClick={close}>
            Done
          </button>
          {share && (
            <button
              type="button"
              className="sc-primary"
              onClick={() => {
                share(messageLink(saved));
              }}
            >
              Prepare link in chat
            </button>
          )}
        </div>
      </div>
    );
  return (
    <form
      className="sc-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {verify.dialog}
      <h3>
        <CalendarPlus size={16} /> Add to Calendar
      </h3>
      <small>Review private details before saving. The assignee can see the title and notes.</small>
      <label>
        Type
        <select
          value={draft.kind}
          onChange={(e) => {
            set({
              ...draft,
              kind: e.target.value as CalendarSave['kind'],
              billId: null,
              accountId: null,
            });
          }}
        >
          <option value="task">Task</option>
          <option value="note">Note</option>
          {data?.canLinkBill && <option value="bill">Supplier bill</option>}
          {data?.canLinkAccount && <option value="payable">Payable account</option>}
        </select>
      </label>
      <label>
        Title
        <input
          required
          maxLength={150}
          value={draft.title}
          onChange={(e) => {
            set({ ...draft, title: e.target.value });
          }}
        />
      </label>
      <label>
        Notes
        <textarea
          value={draft.notes}
          maxLength={4000}
          onChange={(e) => {
            set({ ...draft, notes: e.target.value });
          }}
        />
      </label>
      {draft.kind === 'bill' && (
        <CalendarBillField
          billId={draft.billId}
          date={day}
          initialBills={data?.bills ?? []}
          linkedBill={undefined}
          version={data?.financialVersion}
          disabled={busy}
          select={(b) => {
            set({ ...draft, billId: b.id, dueDate: b.dueDate });
          }}
        />
      )}
      {draft.kind === 'payable' && (
        <CalendarAccountField
          accountId={draft.accountId ?? null}
          version={data?.financialVersion}
          disabled={busy}
          select={(a) => {
            set({ ...draft, accountId: a.id });
          }}
        />
      )}
      <label>
        Due date
        <DateInput
          type="date"
          name="dueDate"
          required
          value={draft.dueDate}
          onChange={(e) => {
            set({ ...draft, dueDate: e.target.value });
          }}
        />
      </label>
      <label>
        Time
        <input
          type="time"
          value={draft.dueTime ?? ''}
          onChange={(e) => {
            set({ ...draft, dueTime: e.target.value || null });
          }}
        />
      </label>
      <label>
        Assign to
        <select
          value={assignee?.id ?? ''}
          required
          onChange={(e) => {
            set({ ...draft, assigneeId: e.target.value });
          }}
        >
          <option value="">Select staff</option>
          {data?.assignees.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <CalendarReminderFields
        draft={draft}
        entry={undefined}
        assignee={assignee}
        disabled={busy}
        change={(reminderDays) => {
          set({ ...draft, reminderDays, remind: reminderDays.length > 0 });
        }}
      />
      {hint && <div role="alert">{hint}</div>}
      {!!(error ?? loadError) && <Failure error={error ?? loadError} />}
      <div className="sc-tools">
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button type="submit" className="sc-primary" disabled={busy || !data}>
          Save to Calendar
        </button>
      </div>
    </form>
  );
}
