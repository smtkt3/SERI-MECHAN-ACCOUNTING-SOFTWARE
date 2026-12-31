'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { transactionLabel } from '@erp/contracts';
import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import { ReceiptFiles } from './receipt-files';
import { receiptCopies, type ReceiptCopyKind } from '@erp/contracts';
import { createPortal } from 'react-dom';
import { Button } from '@erp/ui/button';
import {
  Mail,
  Send,
  FilePenLine,
  Clock3,
  CheckCheck,
  TriangleAlert,
  Settings2,
  Plus,
  X,
  RefreshCw,
  Inbox,
  Download,
  Users,
  Paperclip,
  FileText,
} from 'lucide-react';
import {
  mailLabels,
  mailProviders,
  mailDepartment,
  mailDepartments,
  type MailAccount,
  type MailCommand,
  type MailResult,
  type MailDraft,
  type MailView,
  type MailItem,
  type MailKind,
} from '@erp/contracts';
import { erp } from '@/shared/api';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import type { PartyProfileRecord, UserSummaryDto } from '@erp/contracts';
import WorkspaceLink from '@/shared/workspace-link';
import { mailPages } from '@/shared/mail-folders';
import { localDay } from '@/shared/format';
import './mail.css';

type Seed = Partial<MailDraft> & { voucherKind?: string };
type Call = (cmd: MailCommand) => Promise<MailResult>;

const split = (value: string) =>
  value
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
const dateText = (date: string, zone: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: zone,
  }).format(new Date(date));
const offset = isBangladesh ? '+06:00' : '+08:00';
const blank: MailDraft = {
  kind: 'note',
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  body: '',
  repeat: 'once',
};
function template(view: MailView, k: MailKind, title = mailLabels[k]) {
  return (
    view.templates[k] ?? {
      subject: k === 'note' ? '' : title + ' · {{company}}',
      body:
        k === 'note'
          ? ''
          : k === 'reminder'
            ? 'Dear {{name}},\n\nOur records show an outstanding balance of {{balance}} as of {{date}}. Please review the attached statement and let us know if payment has already been made.\n\nThank you,\n{{company}}'
            : 'Hello {{name}},\n\nPlease find the attached ' +
              title.toLowerCase() +
              ' from {{company}}.\n\nKind regards,\n{{company}}',
    }
  );
}
function preferred(v: MailView, k: MailKind) {
  const a = v.accounts.filter((s) => s.owner === v.actor || s.allow.includes(v.actor));
  return (
    a.find((s) => s.preferred && s.department === mailDepartment(k)) ??
    a.find((s) => s.preferred && s.department === 'General') ??
    a[0]
  )?.id;
}
function useMail() {
  const { generation, scope } = useCompany();
  const [view, set] = useState<MailView>();
  const [msg, notify] = useState<{ text: string; error?: boolean }>();
  const [busy, wait] = useState(false);
  const lock = useRef(false);
  const { companyId, tenantId, viewBranch } = scope;
  const call = useCallback(
    async (cmd: MailCommand): Promise<MailResult> => {
      if (lock.current) return { error: 'Please wait.' };
      lock.current = true;
      wait(true);
      notify(undefined);
      try {
        const reply = await erp<MailResult>(
          generation,
          'local/mail',
          { tenantId, companyId, viewBranch },
          {},
          { method: 'POST', body: cmd },
        );
        if (reply.view) set(reply.view);
        if (cmd.action !== 'view' && (reply.error || reply.notice) && cmd.action !== 'item') {
          playFeedback(
            reply.error
              ? 'error'
              : cmd.action === 'compose' || cmd.action === 'bulk'
                ? 'submitted'
                : 'saved',
            { generation, companyId },
          );
        }
        if (reply.error || reply.notice)
          notify({ text: reply.error ?? reply.notice ?? '', error: !!reply.error });
        return reply;
      } catch {
        if (cmd.action !== 'view') playFeedback('error', { generation, companyId });
        const error = 'Mail unavailable. Refresh the outbox before retrying.';
        notify({ text: error, error: true });
        return { error };
      } finally {
        lock.current = false;
        wait(false);
      }
    },
    [generation, tenantId, companyId, viewBranch],
  );
  useEffect(() => {
    void call({ action: 'view' });
  }, [call]);
  const message = msg && (
    <div role={msg.error ? 'alert' : 'status'} className={'mc-notice ' + (msg.error ? 'bad' : '')}>
      {msg.text}
    </div>
  );
  return { view, call, busy, message };
}
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showModal();
    return () => {
      el.close();
    };
  }, []);
  return createPortal(
    <dialog
      className="mc mc-modal"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="mc-modal-head">
        <h2>{title}</h2>
        <button type="button" aria-label="Close mail dialog" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  );
}
function From({ v, id, change }: { v: MailView; id?: string; change: (s: string) => void }) {
  return (
    <label>
      From
      <select
        required
        value={id ?? ''}
        onChange={(e) => {
          change(e.target.value);
        }}
      >
        <option value="">Choose a connected sender</option>
        {v.accounts
          .filter((a) => a.owner === v.actor || a.allow.includes(v.actor))
          .map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.address}
            </option>
          ))}
      </select>
    </label>
  );
}
function Preview({ value }: { value: NonNullable<MailResult['preview']> }) {
  const d = value.doc;
  return (
    <div className="mc-letter">
      <strong>{value.subject}</strong>
      {value.files ? (
        <details className="mc-message">
          <summary>Read email message</summary>
          <p>{value.body}</p>
        </details>
      ) : (
        <p>{value.body}</p>
      )}
      {value.files && (
        <>
          {value.concealed && (
            <small>PNRs and ticket numbers hidden while a balance remains.</small>
          )}
          <ReceiptFiles files={value.files} />
        </>
      )}
      {d && (
        <article>
          {d.logo && <img src={d.logo} alt="Company logo" />}
          <strong>{d.company}</strong>
          <h3>
            {d.title} · {d.currency}
          </h3>
          <small>{d.caption}</small>
          <div className="mc-scroll">
            <table>
              <thead>
                <tr>
                  {d.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j}>{c}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.totals.map(([k, v]) => (
            <div className="mc-total" key={k}>
              {k}
              <b>{v}</b>
            </div>
          ))}
          {d.stamp && <img src={d.stamp} alt="Stamp" />}
          {d.signature && <img src={d.signature} alt="Signature" />}
          <small>
            {d.signatory} {d.footer}
          </small>
        </article>
      )}
    </div>
  );
}
function ProfileAddress({ party, choose }: { party: string; choose: (email: string) => void }) {
  const { scope, generation, caps } = useCompany();
  const [status, setStatus] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  if (!caps.permissions.includes('travel.master.manage')) return null;
  async function select() {
    pending.current?.abort();
    const c = new AbortController();
    pending.current = c;
    setStatus('Checking contact…');
    try {
      const result = await erp<PartyProfileRecord>(
        generation,
        'travel/ticketing/masters/routine/parties/' + party + '/profile',
        scope,
        {},
        { signal: c.signal },
      );
      if (c.signal.aborted) return;
      if (result.profile.email) {
        choose(result.profile.email);
        setStatus('');
      } else setStatus('No saved profile email. Enter an address above.');
    } catch {
      if (!c.signal.aborted) setStatus('Profile email unavailable. Enter an address above.');
    }
  }
  return (
    <div className="mc-row">
      <button type="button" className="text-link" onClick={() => void select()}>
        Use email from Master Entry
      </button>
      <small role="status">{status}</small>
    </div>
  );
}
function Composer({
  v,
  call,
  close,
  seed,
  busy,
}: {
  v: MailView;
  call: Call;
  close: () => void;
  seed: Seed;
  busy: boolean;
}) {
  const { voucherKind, ...draftSeed } = seed;
  const k = seed.kind ?? 'note',
    today = localDay(v.zone);
  const documentTitle = (kind: MailKind) =>
    kind === 'voucher' && voucherKind ? transactionLabel(voucherKind) : mailLabels[kind];
  const [m, update] = useState<MailDraft>(() => ({
    ...blank,
    from: today.slice(0, 4) + '-01-01',
    until: today,
    ...template(v, k, documentTitle(k)),
    account: preferred(v, k),
    ...draftSeed,
  }));
  const [to, setTo] = useState(
    seed.to?.join(', ') ?? v.parties.find((p) => p.id === seed.party)?.address ?? '',
  );
  const [cc, setCc] = useState(m.cc.join(', ')),
    [bcc, setBcc] = useState(m.bcc.join(', '));
  const [when, setWhen] = useState(() =>
      seed.at
        ? new Date(Date.parse(seed.at) + (isBangladesh ? 6 : 8) * 3600000)
            .toISOString()
            .slice(0, 16)
        : '',
    ),
    [preview, show] = useState<MailResult['preview']>();
  const [token] = useState(() => crypto.randomUUID());
  const { caps, generation, scope } = useCompany();
  const toEdited = useRef(false);
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (
      !seed.copies ||
      !seed.party ||
      to ||
      toEdited.current ||
      !caps.permissions.includes('travel.master.manage')
    )
      return;
    const controller = new AbortController();
    void erp<PartyProfileRecord>(
      generation,
      'travel/ticketing/masters/routine/parties/' + seed.party + '/profile',
      scope,
      {},
      { signal: controller.signal },
    )
      .then((r) => {
        if (!controller.signal.aborted && !toEdited.current && r.profile.email)
          setTo(r.profile.email);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [caps.permissions, seed.copies, seed.party, to, generation, scope]);
  useEffect(() => {
    if (preview?.files) review.current?.scrollIntoView({ block: 'start' });
  }, [preview]);
  const patch = (s: Seed) => {
    update((x) => ({ ...x, ...s }));
    show(undefined);
  };
  const isParty = m.kind === 'flown' || m.kind === 'statement' || m.kind === 'reminder';
  const report = [
    'sales',
    'cash',
    'receivables',
    'payables',
    'profit',
    'trial',
    'balance',
    'staff',
  ].includes(m.kind);
  const choice = v.accounts.find((a) => a.id === m.account);
  async function submit(task: 'draft' | 'preview' | 'send') {
    const message = {
      ...m,
      to: split(to),
      cc: split(cc),
      bcc: split(bcc),
      at: when ? new Date(when + ':00' + offset).toISOString() : undefined,
    };
    const result = await call({
      action: 'compose',
      task,
      token,
      message,
      proof: task === 'send' ? preview?.proof : undefined,
    });
    if (result.error) show(undefined);
    if (result.preview) show(result.preview);
    else if (!result.error) close();
  }
  return (
    <form
      className="mc-body"
      inert={busy}
      onSubmit={(e) => {
        e.preventDefault();
        void submit(preview ? 'send' : 'preview');
      }}
    >
      {!preview?.files && (
        <>
          <div className="mc-notice mc-compose-mode">
            Local test only · All addresses deliver to this installation’s test mailbox.
          </div>
          {!choice && (
            <div className="mc-notice bad">
              Connect a sender in Settings → Email Management before sending.
            </div>
          )}
          <div className="mc-grid">
            <From
              v={v}
              id={m.account}
              change={(account) => {
                patch({ account });
              }}
            />
            <label>
              Document
              <select
                disabled={!!seed.document || !!seed.id}
                value={m.kind}
                onChange={(e) => {
                  const kind = e.target.value as MailKind;
                  setTo('');
                  patch({
                    kind,
                    account: preferred(v, kind),
                    party: undefined,
                    repeat: 'once',
                    ...template(v, kind),
                  });
                }}
              >
                {v.kinds
                  .filter(
                    (kind) =>
                      !['receipt', 'refund', 'voucher', 'payslip'].includes(kind) ||
                      kind === seed.kind,
                  )
                  .map((kind) => (
                    <option key={kind} value={kind}>
                      {documentTitle(kind)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {isParty && (
            <label>
              Agent, customer or supplier
              <select
                required
                value={m.party ?? ''}
                onChange={(e) => {
                  const party = e.target.value;
                  patch({ party });
                  setTo(v.parties.find((p) => p.id === party)?.address ?? '');
                }}
              >
                <option value="">Select contact</option>
                {v.parties
                  .filter((p) => !['reminder', 'flown'].includes(m.kind) || p.kind !== 'supplier')
                  .map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name} · {p.kind}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {m.repeat === 'once' && (report || m.kind === 'flown' || m.kind === 'statement') && (
            <div className="mc-grid">
              {!['balance', 'trial', 'flown'].includes(m.kind) && (
                <label>
                  From date
                  <input
                    type="date"
                    value={m.from ?? ''}
                    required
                    onChange={(e) => {
                      patch({ from: e.target.value });
                    }}
                  />
                </label>
              )}
              <label>
                As of
                <input
                  type="date"
                  max={today}
                  required
                  value={m.until ?? ''}
                  onChange={(e) => {
                    patch({ until: e.target.value });
                  }}
                />
              </label>
            </div>
          )}
          <label>
            To
            <input
              required
              placeholder="name@example.test"
              value={to}
              onChange={(e) => {
                toEdited.current = true;
                setTo(e.target.value);
                show(undefined);
              }}
            />
          </label>
          {isParty &&
            m.party &&
            !to &&
            v.parties.some((p) => p.id === m.party && p.kind !== 'supplier') && (
              <ProfileAddress
                key={m.party}
                party={m.party}
                choose={(address) => {
                  setTo(address);
                  show(undefined);
                }}
              />
            )}
          {m.kind !== 'payslip' && (
            <details open={!!m.cc.length || !!m.bcc.length}>
              <summary>Cc and Bcc</summary>
              <div className="mc-grid">
                <label>
                  Cc
                  <input
                    value={cc}
                    onChange={(e) => {
                      setCc(e.target.value);
                      show(undefined);
                    }}
                  />
                </label>
                <label>
                  Bcc
                  <input
                    value={bcc}
                    onChange={(e) => {
                      setBcc(e.target.value);
                      show(undefined);
                    }}
                  />
                </label>
              </div>
            </details>
          )}
          <label>
            Subject
            <input
              required
              maxLength={180}
              value={m.subject}
              onChange={(e) => {
                patch({ subject: e.target.value });
              }}
            />
          </label>
          <label>
            Message
            <textarea
              required
              rows={5}
              maxLength={5000}
              value={m.body}
              onChange={(e) => {
                patch({ body: e.target.value });
              }}
            />
          </label>
          {m.copies ? (
            <fieldset className="mc-group-files">
              <legend>PDF attachments</legend>
              <div className="mc-grid">
                {(Object.keys(receiptCopies) as ReceiptCopyKind[]).map((kind) => (
                  <label key={kind} className="mc-check">
                    <input
                      type="checkbox"
                      checked={m.copies?.includes(kind) ?? false}
                      onChange={(e) => {
                        patch({
                          copies: e.target.checked
                            ? [...(m.copies ?? []), kind]
                            : m.copies?.filter((c) => c !== kind),
                        });
                      }}
                    />
                    {receiptCopies[kind]}
                  </label>
                ))}
              </div>
              {m.copies.length === 0 && <small role="alert">Select at least one attachment.</small>}
              {(m.copies.includes('manifest') || m.copies.includes('detailed')) && (
                <small>
                  Includes passenger names. Check that every recipient can see the full group.
                </small>
              )}
            </fieldset>
          ) : (
            m.kind !== 'note' && (
              <span className="mc-chip">
                <Paperclip size={15} />
                {documentTitle(m.kind)}.pdf
              </span>
            )
          )}
          {!m.copies && (
            <div className="mc-grid">
              <label>
                Send later · {v.zone}
                <input
                  type="datetime-local"
                  value={when}
                  onChange={(e) => {
                    setWhen(e.target.value);
                    patch({ repeat: 'once' });
                  }}
                />
              </label>
              {report && when && (
                <label>
                  Frequency
                  <select
                    value={m.repeat}
                    onChange={(e) => {
                      patch({ repeat: e.target.value as MailDraft['repeat'] });
                    }}
                  >
                    <option value="once">Once</option>
                    <option value="daily">Daily · today</option>
                    <option value="weekly">Weekly · last 7 complete days</option>
                    <option value="monthly">Monthly · previous month on the 1st</option>
                  </select>
                </label>
              )}
            </div>
          )}
        </>
      )}
      {preview && (
        <div ref={review} className={m.copies ? 'mc-doc-review' : undefined}>
          {m.copies && (
            <div className="mc-recipients">
              <strong>
                Local test · {[...split(to), ...split(cc), ...split(bcc)].length} recipient
                {[...split(to), ...split(cc), ...split(bcc)].length === 1 ? '' : 's'} ·{' '}
                {m.copies.length} PDF{m.copies.length === 1 ? '' : 's'}
              </strong>
              <span>To {to}</span>
              {cc && <span>Cc {cc}</span>}
              {bcc && <span>Bcc {bcc}</span>}
            </div>
          )}
          <Preview value={preview} />
        </div>
      )}
      <div className="mc-actions">
        {preview?.files ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              show(undefined);
            }}
          >
            Edit email
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => void submit('draft')}
            disabled={busy || m.copies?.length === 0}
          >
            Save draft
          </Button>
        )}
        <Button disabled={busy || m.copies?.length === 0 || (!!preview && !choice)} type="submit">
          <Send size={15} />
          {preview ? (when ? 'Schedule email' : 'Send to test mailbox') : 'Preview email'}
        </Button>
      </div>
    </form>
  );
}
function Bulk({
  v,
  call,
  close,
  busy,
}: {
  v: MailView;
  call: Call;
  close: () => void;
  busy: boolean;
}) {
  const parties = v.parties.filter((p) => p.kind !== 'supplier' && !/^(-|0(?:\.0+)?$)/.test(p.due));
  const [account, change] = useState(preferred(v, 'reminder'));
  const [selected, set] = useState<string[]>([]),
    [kind, setKind] = useState<'reminder' | 'statement'>('reminder');
  const [token] = useState(() => crypto.randomUUID());
  const [recipients, addresses] = useState<Record<string, string>>({});
  const address = (id: string) => recipients[id] ?? parties.find((p) => p.id === id)?.address ?? '';
  return (
    <form
      className="mc-body"
      onSubmit={(e) => {
        void (async () => {
          e.preventDefault();
          if (
            account &&
            !(
              await call({
                action: 'bulk',
                token,
                account,
                kind,
                parties: selected.map((party) => ({ party, address: address(party) })),
              })
            ).error
          )
            close();
        })();
      }}
    >
      <div className="mc-notice">
        One private email per contact. Missing addresses are excluded from Select all. Delivery is
        local only.
      </div>
      <div className="mc-grid">
        <From v={v} id={account} change={change} />
        <label>
          Document
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as typeof kind);
            }}
          >
            <option value="reminder">Payment reminder</option>
            <option value="statement">Account statement</option>
          </select>
        </label>
      </div>
      <label className="mc-check">
        <input
          type="checkbox"
          checked={
            !!selected.length && parties.filter((p) => address(p.id)).length === selected.length
          }
          onChange={(e) => {
            set(
              e.target.checked
                ? parties
                    .filter((p) => address(p.id))
                    .map((p) => p.id)
                    .slice(0, 100)
                : [],
            );
          }}
        />
        Select all with email · up to 100
      </label>
      {parties.map((p) => (
        <div className="mc-grid" key={p.id}>
          <label className="mc-check">
            <input
              type="checkbox"
              checked={selected.includes(p.id)}
              onChange={(e) => {
                set(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id));
              }}
            />
            {p.name} · {p.due}
          </label>
          <input
            type="email"
            aria-label={'Email for ' + p.name}
            required={selected.includes(p.id)}
            value={address(p.id)}
            placeholder="Missing email"
            onChange={(e) => {
              addresses({ ...recipients, [p.id]: e.target.value });
            }}
          />
        </div>
      ))}
      {!parties.length && <p>No outstanding customer balances</p>}
      <div className="mc-actions">
        <Button disabled={busy || !account || !selected.length}>
          Queue {selected.length} separate emails
        </Button>
      </div>
    </form>
  );
}
export function EmailAction({
  bulk,
  disabled,
  label,
  ...seed
}: Seed & { bulk?: boolean; disabled?: boolean; label?: string }) {
  const { caps, generation } = useCompany();
  const [open, set] = useState(false);
  if (
    !caps.permissions.includes('travel.reporting.read') ||
    caps.sectionAccess ||
    (isBangladesh && !companyRecords(generation))
  )
    return null;
  return (
    <>
      <Button
        type="button"
        className="mc-inline"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          set(true);
        }}
      >
        <Mail size={15} />
        {label ?? (bulk ? 'Email statements' : 'Email')}
      </Button>
      {open && (
        <Inline
          seed={seed}
          bulk={bulk}
          close={() => {
            set(false);
          }}
        />
      )}
    </>
  );
}
function Inline({ close, seed, bulk }: { seed: Seed; bulk?: boolean; close: () => void }) {
  const { view, call, busy, message } = useMail();
  const [done, finish] = useState(false);
  const { profile } = useCompany();
  const [resend, chooseResend] = useState<Seed>();
  const [revision, bump] = useState(0);
  const history =
    view?.items.filter((i) => i.document === seed.document && i.copies && i.status !== 'Draft') ??
    [];
  const pending =
    !!seed.copies && history.some((i) => i.status === 'Queued' || i.status === 'Delivering');
  useEffect(() => {
    if (!pending || busy) return;
    const timer = setTimeout(() => void call({ action: 'view' }), 2400);
    return () => {
      clearTimeout(timer);
    };
  }, [call, pending, busy]);
  const log = seed.copies && view && (
    <details className="mc-history" open={done}>
      <summary>My email history · {history.length}</summary>
      {history.length === 0 && <small>No emails from this account yet.</small>}
      {history.map((item) => (
        <div key={item.id}>
          <div className="mc-row">
            <span className={'mc-state ' + item.status}>{item.status}</span>
            <strong>{item.to.join(', ')}</strong>
            {['Delivered', 'Bounced', 'Failed', 'Cancelled'].includes(item.status) && (
              <button
                disabled={busy}
                type="button"
                onClick={() => {
                  chooseResend({
                    ...seed,
                    to: item.to,
                    cc: item.cc,
                    bcc: item.bcc,
                    account: item.account,
                    copies: ['summary'],
                  });
                  bump((n) => n + 1);
                  finish(false);
                }}
              >
                Resend
              </button>
            )}
          </div>
          {(item.cc.length > 0 || item.bcc.length > 0) && (
            <small>
              {item.cc.length > 0 && 'Cc ' + item.cc.join(', ')}{' '}
              {item.bcc.length > 0 && 'Bcc ' + item.bcc.join(', ')}
            </small>
          )}
          <small>{item.copies?.map((c) => receiptCopies[c]).join(' · ')}</small>
          <small>
            {dateText(item.time, view.zone)} · {profile.displayName} · {item.sender}
          </small>
          {item.reason && <small>{item.reason}</small>}
        </div>
      ))}
    </details>
  );
  return (
    <Modal
      title={bulk ? 'Email statements' : seed.copies ? 'Email group documents' : 'Compose email'}
      close={close}
    >
      {log}
      {message}
      {done ? (
        <div className="mc-body">
          <Button onClick={close}>Done</Button>
        </div>
      ) : view ? (
        bulk ? (
          <Bulk
            v={view}
            call={call}
            close={() => {
              finish(true);
            }}
            busy={busy}
          />
        ) : (
          <Composer
            key={revision}
            v={view}
            call={call}
            close={() => {
              finish(true);
            }}
            seed={resend ?? seed}
            busy={busy}
          />
        )
      ) : (
        busy && <p>Loading mail accounts…</p>
      )}
    </Modal>
  );
}

function Sender({
  v,
  call,
  close,
  edit,
  busy,
}: {
  v: MailView;
  call: Call;
  close: () => void;
  edit?: MailAccount;
  busy: boolean;
}) {
  const [provider, pick] = useState<MailAccount['provider']>(edit?.provider ?? 'google');
  const [shared, share] = useState(edit?.shared ?? false);
  const { caps } = useCompany();
  const users = useCompanyQuery<{ items: UserSummaryDto[] }>(
    'users',
    { page: '1', limit: '100' },
    shared && v.admin && caps.permissions.includes('identity.user.read'),
  );
  const staff = new Map(v.staff.map((s) => [s.id, s]));
  for (const id of edit?.allow ?? [])
    if (!staff.has(id)) staff.set(id, { id, name: 'Staff ' + id.slice(0, 8) });
  for (const u of users.data?.items ?? []) staff.set(u.id, { id: u.id, name: u.displayName });
  return (
    <form
      className="mc-body"
      onSubmit={(e) => {
        void (async () => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const s = (k: string) => formText(f, k).trim();
          const result = await call({
            action: 'connect',
            sender: {
              id: edit?.id,
              provider,
              name: s('name'),
              address: s('address'),
              replyTo: s('reply') || undefined,
              signature: s('signature'),
              shared,
              preferred: f.has('preferred'),
              department: s('department') as MailAccount['department'],
              allow: shared ? f.getAll('allow').map(String) : [],
              ...(provider === 'smtp'
                ? {
                    host: s('host'),
                    port: s('port') === '465' ? 465 : 587,
                    username: s('username'),
                  }
                : {}),
              ...(provider === 'domain' ? { domain: s('domain') } : {}),
            },
          });
          if (!result.error) close();
        })();
      }}
    >
      <div className="mc-notice">
        Test connection · No external sign-in, DNS changes or live delivery. Use a sample address.
        Never enter a real password.
      </div>
      <div className="mc-grid">
        {(Object.keys(mailProviders) as MailAccount['provider'][]).map((p) => (
          <button
            className={'mc-option ' + (p === provider ? 'chosen' : '')}
            aria-pressed={p === provider}
            type="button"
            disabled={!!edit && p !== provider}
            key={p}
            onClick={() => {
              pick(p);
            }}
          >
            <strong>{mailProviders[p]}</strong>
            <small>
              {
                {
                  google: 'Google sign-in',
                  microsoft: 'Microsoft sign-in',
                  smtp: 'TLS · ports 465 or 587',
                  domain: 'Resend · DNS verification',
                }[p]
              }
            </small>
          </button>
        ))}
      </div>
      <div className="mc-grid">
        <label>
          Sender name
          <input name="name" required defaultValue={edit?.name ?? v.company} />
        </label>
        <label>
          Sender email
          <input
            type="email"
            required
            readOnly={!!edit}
            name="address"
            placeholder="accounts@company.test"
            defaultValue={edit?.address}
          />
        </label>
        <label>
          Reply to
          <input type="email" name="reply" defaultValue={edit?.replyTo} />
        </label>
        <label>
          Department
          <select name="department" defaultValue={edit?.department}>
            {mailDepartments.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
      </div>
      {provider === 'smtp' && (
        <div className="mc-grid">
          <label>
            SMTP host
            <input name="host" required defaultValue={edit?.host ?? 'smtp.example.test'} />
          </label>
          <label>
            Port
            <select name="port" defaultValue={edit?.port ?? 587}>
              <option value="587">587 · STARTTLS</option>
              <option value="465">465 · TLS</option>
            </select>
          </label>
          <label>
            Username
            <input name="username" defaultValue={edit?.username} />
          </label>
        </div>
      )}
      {provider === 'domain' && (
        <label>
          Sending domain
          <input
            name="domain"
            placeholder="mail.company.test"
            defaultValue={edit?.domain}
            required
          />
          <small>Use the domain after @. DNS verification stays off for local tests.</small>
        </label>
      )}
      <label>
        Email signature
        <textarea rows={3} maxLength={700} name="signature" defaultValue={edit?.signature} />
      </label>
      <label className="mc-check">
        <input name="preferred" defaultChecked={edit?.preferred ?? true} type="checkbox" />
        Use by default for this department
      </label>
      {v.admin && (
        <label className="mc-check">
          <input
            checked={shared}
            onChange={(e) => {
              share(e.target.checked);
            }}
            type="checkbox"
          />
          Shared company sender
        </label>
      )}
      {shared && (
        <fieldset>
          <legend>Staff allowed to send</legend>
          {[...staff.values()]
            .filter((s) => s.id !== v.actor)
            .map((s) => (
              <label className="mc-check" key={s.id}>
                <input
                  name="allow"
                  value={s.id}
                  defaultChecked={edit?.allow.includes(s.id)}
                  type="checkbox"
                />
                {s.name}
              </label>
            ))}
          <small>The owner retains access. Other staff require reporting access.</small>
        </fieldset>
      )}
      <div className="mc-actions">
        <Button disabled={busy} type="submit">
          {edit ? 'Save changes' : 'Connect test account'}
        </Button>
      </div>
    </form>
  );
}
function Rules({ v, call, busy }: { v: MailView; call: Call; busy: boolean }) {
  const s = v.settings;
  return (
    <form
      className="mc-box mc-body"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        void call({
          action: 'settings',
          limit: Number(f.get('limit')),
          time: formText(f, 'time'),
          delays: split(formText(f, 'delays')).map(Number),
          escalate: formText(f, 'escalate') || undefined,
          automatic: f.has('automatic'),
          acknowledge: f.has('ack'),
        });
      }}
    >
      <h2>Collection reminders</h2>
      <div className="mc-grid">
        <label>
          Days relative to due date
          <input name="delays" defaultValue={s.delays.join(', ')} />
          <small>Negative days are before the due date. Zero is the due date.</small>
        </label>
        <label>
          Send time · {v.zone}
          <input required type="time" name="time" defaultValue={s.time} />
        </label>
        <label>
          Escalate final reminder to
          <input name="escalate" type="email" defaultValue={s.escalate} />
        </label>
        <label>
          Daily email limit
          <input name="limit" type="number" required min={1} max={5000} defaultValue={s.limit} />
        </label>
      </div>
      <label className="mc-check">
        <input type="checkbox" name="automatic" defaultChecked={s.automatic} />
        Enable reminders for contacts with saved email addresses
      </label>
      <label className="mc-check">
        <input type="checkbox" name="ack" defaultChecked={s.acknowledge} />
        Acknowledge payment when an observed outstanding receipt clears
      </label>
      <small>
        Uses the shared Accounts sender. Checked against current balances before sending. Test
        mailbox only.
      </small>
      <div className="mc-actions">
        <Button type="submit" disabled={busy}>
          Save rules
        </Button>
      </div>
    </form>
  );
}
function Templates({ v, call, busy }: { v: MailView; call: Call; busy: boolean }) {
  const [kind, set] = useState<MailKind>('statement');
  const t = template(v, kind);
  return (
    <form
      key={kind}
      className="mc-body mc-box"
      onSubmit={(e) => {
        e.preventDefault();
        const d = new FormData(e.currentTarget);
        void call({
          action: 'template',
          kind,
          subject: formText(d, 'title'),
          body: formText(d, 'body'),
        });
      }}
    >
      <h2>Email templates</h2>
      <label>
        Document
        <select
          value={kind}
          onChange={(e) => {
            set(e.target.value as MailKind);
          }}
        >
          {v.kinds.map((k) => (
            <option key={k} value={k}>
              {mailLabels[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Subject
        <input readOnly={!v.admin} required name="title" maxLength={180} defaultValue={t.subject} />
      </label>
      <label>
        Message
        <textarea
          rows={7}
          required
          maxLength={5000}
          name="body"
          readOnly={!v.admin}
          defaultValue={t.body}
        />
      </label>
      <small>{'Personalise with {{name}}, {{company}}, {{date}} and {{balance}}.'}</small>
      {v.admin && (
        <div className="mc-actions">
          <Button disabled={busy}>Save template</Button>
        </div>
      )}
    </form>
  );
}
function MailLog({
  items,
  v,
  task,
  draft,
}: {
  items: MailItem[];
  v: MailView;
  task: (id: string, t: Extract<MailCommand, { action: 'item' }>['task']) => void;
  draft: (seed: Seed) => void;
}) {
  return !items.length ? (
    <div className="mc-empty">
      <Inbox size={28} />
      <b>No messages here yet</b>
      <small>New activity will appear here.</small>
    </div>
  ) : (
    <div className="mc-scroll">
      <table>
        <thead>
          <tr>
            <th>Subject / sender</th>
            <th>Recipient</th>
            <th>Delivery</th>
            <th>Time</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td>
                <b>{i.subject || 'Untitled'}</b>
                <small>
                  {i.sender} · {mailLabels[i.kind]}
                </small>
              </td>
              <td>{i.to.join(', ') || '—'}</td>
              <td>
                <span className={'mc-state ' + i.status}>{i.status}</span>
                {i.reason && <small>{i.reason}</small>}
              </td>
              <td>
                {dateText(i.status === 'Scheduled' && i.at ? i.at : i.time, v.zone)}
                {i.repeat !== 'once' && <small>{i.repeat}</small>}
              </td>
              <td>
                <div className="mc-row">
                  {i.status === 'Draft' ? (
                    <>
                      <button
                        onClick={() => {
                          draft({
                            kind: i.kind,
                            copies: i.copies,
                            account: i.account,
                            id: i.id,
                            party: i.party,
                            document: i.document,
                            employee: i.employee,
                            from: i.from,
                            until: i.until,
                            body: i.body,
                            subject: i.subject,
                            to: i.to,
                            cc: i.cc,
                            bcc: i.bcc,
                            repeat: i.repeat,
                            at: i.at,
                          });
                        }}
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => {
                          task(i.id, 'remove');
                        }}
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => {
                        task(i.id, 'open');
                      }}
                    >
                      View
                    </button>
                  )}
                  {i.status === 'Delivered' && i.kind !== 'note' && (
                    <button
                      onClick={() => {
                        task(i.id, i.copies ? 'open' : 'download');
                      }}
                    >
                      <Download size={14} /> {i.copies ? 'PDFs' : 'PDF'}
                    </button>
                  )}
                  {!i.copies && ['Failed', 'Bounced'].includes(i.status) && (
                    <button
                      onClick={() => {
                        task(i.id, 'retry');
                      }}
                    >
                      Retry
                    </button>
                  )}
                  {['Queued', 'Scheduled'].includes(i.status) && (
                    <button
                      onClick={() => {
                        task(i.id, 'cancel');
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function MailCentre({
  base,
  settings,
  folder,
}: {
  base: string;
  settings: boolean;
  folder?: string;
}) {
  const { call, view: v, busy, message } = useMail();
  const page = mailPages.find((p) => p.slug === (folder ?? ''))?.title ?? 'Overview';
  const title = settings ? 'Email Management' : page === 'Overview' ? 'Mail Centre' : page;
  const [search, filter] = useState('');
  const [completed, finish] = useState(false);
  const [revision, reopen] = useState(0);
  const isWrite = page === 'Bulk statements' || page === 'Compose email';
  const [dialog, set] = useState<'compose' | 'account' | 'letter'>(),
    [seed, prefill] = useState<Seed>({});
  const [edit, editing] = useState<MailAccount>(),
    [letter, show] = useState<MailResult['preview']>();
  const close = () => {
    set(undefined);
  };
  const compose = (s: Seed) => {
    prefill(s);
    set('compose');
  };
  const account = (a?: MailAccount) => {
    editing(a);
    set('account');
  };
  const task = async (id: string, task: Extract<MailCommand, { action: 'item' }>['task']) => {
    if (
      ['disconnect', 'remove', 'cancel', 'retry'].includes(task) &&
      !window.confirm(
        (
          {
            disconnect: 'Disconnect this sender? Scheduled emails will stop.',
            remove: 'Remove this draft?',
            cancel: 'Cancel this scheduled delivery?',
            retry: 'Retry this message in the test mailbox?',
          } as Record<string, string>
        )[task],
      )
    )
      return;
    const res = await call({ action: 'item', id, task });
    if (res.preview) {
      show(res.preview);
      set('letter');
    }
    if (res.file) {
      const a = document.createElement('a');
      a.href = 'data:application/pdf;base64,' + res.file;
      a.download = 'statement-' + id.slice(0, 8) + '.pdf';
      a.click();
      playFeedback('exported');
    }
  };
  const refresh = useCallback(() => {
    void call({ action: 'view' });
  }, [call]);
  const pending = v?.items.some((i) => ['Queued', 'Delivering'].includes(i.status));
  const scheduled = v?.items.some((i) => i.status === 'Scheduled');
  useEffect(() => {
    if (dialog || (!pending && !scheduled) || busy || (settings && !pending)) return;
    const id = setTimeout(refresh, pending ? 2600 : 20000);
    return () => {
      clearTimeout(id);
    };
  }, [pending, scheduled, settings, dialog, busy, refresh]);
  if (!v)
    return (
      <div className="mc">
        <h1>{title}</h1>
        {message}
        {!busy && <Button onClick={refresh}>Refresh</Button>}
      </div>
    );
  const items = v.items,
    count = (...st: string[]) => items.filter((i) => st.includes(i.status)).length;
  const visible = items
    .filter(
      (i) =>
        page === 'Overview' ||
        (page === 'Scheduled'
          ? ['Scheduled', 'Queued', 'Delivering'].includes(i.status)
          : page === 'Drafts'
            ? i.status === 'Draft'
            : page === 'Failed & bounced'
              ? ['Bounced', 'Review', 'Failed'].includes(i.status)
              : i.status === 'Delivered'),
    )
    .filter((i) =>
      [i.subject, ...i.to, i.sender].join(' ').toLowerCase().includes(search.toLowerCase()),
    );
  return (
    <div className="mc">
      <div className="mc-head">
        <div>
          <h1>{title}</h1>
          <small>
            {v.company} · {v.zone}
          </small>
        </div>
        <div className="mc-row">
          <Button variant="outline" onClick={refresh} aria-label="Refresh mail" disabled={busy}>
            <RefreshCw size={15} />
          </Button>
          <Button asChild variant="outline">
            <WorkspaceLink href={base + (settings ? '/mail' : '/settings/email')}>
              <Settings2 size={16} />
              {settings ? 'Mail Centre' : 'Email Management'}
            </WorkspaceLink>
          </Button>
          {settings ? (
            <Button
              onClick={() => {
                account();
              }}
            >
              <Plus size={16} />
              Connect account
            </Button>
          ) : isWrite ? (
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/mail'}>Back to overview</WorkspaceLink>
            </Button>
          ) : (
            <Button
              onClick={() => {
                compose({});
              }}
            >
              <FilePenLine size={16} />
              Compose
            </Button>
          )}
        </div>
      </div>
      <div className="mc-notice">
        <Mail size={16} /> Local test mode · Outgoing email stays in the{' '}
        {isBangladesh ? 'Bangladesh' : 'Malaysia'} test mailbox. No external delivery.
      </div>
      {!dialog && message}
      {settings ? (
        <>
          <section className="mc-box">
            <div className="mc-head">
              <h2>Connected accounts</h2>
              <small>
                {v.usage.today} of {v.settings.limit} emails today
              </small>
            </div>
            {v.accounts.map((a) => (
              <div className="mc-sender" key={a.id}>
                <span className="mc-tile">
                  <Mail size={20} />
                </span>
                <div>
                  <b>{a.address}</b>
                  <small>
                    {mailProviders[a.provider]} · {a.shared ? 'Shared' : 'Personal'} ·{' '}
                    {a.department}
                    {a.preferred ? ' · Default' : ''}
                  </small>
                </div>
                <div>
                  <span className="mc-state">{a.health ?? 'Local only'}</span>
                  <small>{a.checked ? dateText(a.checked, v.zone) : 'Awaiting test'}</small>
                </div>
                <div className="mc-row">
                  {(a.owner === v.actor || a.allow.includes(v.actor)) && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void task(a.id, 'test')}
                    >
                      Test email
                    </Button>
                  )}
                  {a.owner === v.actor && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        account(a);
                      }}
                    >
                      Manage
                    </Button>
                  )}
                  {(a.owner === v.actor || v.admin) && (
                    <button onClick={() => void task(a.id, 'disconnect')}>Disconnect</button>
                  )}
                </div>
              </div>
            ))}
            {!v.accounts.length && (
              <div className="mc-empty">
                <Mail size={30} />
                <b>Connect your first sender</b>
                <small>Gmail, Microsoft 365, SMTP or a verified domain</small>
                <Button
                  onClick={() => {
                    account();
                  }}
                >
                  Add sender
                </Button>
              </div>
            )}
          </section>
          {v.admin && <Rules v={v} call={call} busy={busy} />}
        </>
      ) : (
        <>
          {page === 'Overview' && (
            <div className="mc-metrics">
              {(
                [
                  ['Delivered', count('Delivered'), CheckCheck],
                  ['Scheduled', count('Scheduled', 'Queued', 'Delivering'), Clock3],
                  ['Drafts', count('Draft'), FileText],
                  ['Needs attention', count('Failed', 'Bounced', 'Review'), TriangleAlert],
                ] as const
              ).map(([l, n, I]) => (
                <div className="mc-box" key={l}>
                  <span className="mc-tile">
                    <I size={20} />
                  </span>
                  <div>
                    <small>{l}</small>
                    <strong>{n}</strong>
                  </div>
                </div>
              ))}
            </div>
          )}
          {isWrite ? (
            <section className="mc-box mc-page-editor" key={revision}>
              {completed ? (
                <div className="mc-body">
                  <div className="mc-row">
                    <Button
                      onClick={() => {
                        reopen(revision + 1);
                        finish(false);
                      }}
                    >
                      Start another
                    </Button>
                    <Button variant="outline" asChild>
                      <WorkspaceLink href={base + '/mail'}>View activity</WorkspaceLink>
                    </Button>
                  </div>
                </div>
              ) : page === 'Compose email' ? (
                <Composer
                  seed={{}}
                  v={v}
                  call={call}
                  busy={busy}
                  close={() => {
                    finish(true);
                  }}
                />
              ) : (
                <Bulk
                  v={v}
                  call={call}
                  busy={busy}
                  close={() => {
                    finish(true);
                  }}
                />
              )}
            </section>
          ) : page === 'Mail contacts' ? (
            <section className="mc-box mc-contacts">
              <div className="mc-head">
                <h2>Communication history</h2>
                <input
                  type="search"
                  placeholder="Search name or email"
                  aria-label="Search contacts"
                  value={search}
                  onChange={(e) => {
                    filter(e.target.value);
                  }}
                />
              </div>
              <div className="mc-body">
                {!v.parties.length && <p>No contacts in this company.</p>}
                {v.parties
                  .filter((p) =>
                    [p.name, p.address, p.kind]
                      .join(' ')
                      .toLowerCase()
                      .includes(search.toLowerCase()),
                  )
                  .map((p) => (
                    <details key={p.id}>
                      <summary>
                        {p.name} · {p.address ?? 'No email'} ·{' '}
                        {items.filter((i) => i.party === p.id).length} messages
                      </summary>
                      <form
                        className="mc-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void call({
                            action: 'contact',
                            party: p.id,
                            address: formText(new FormData(e.currentTarget), 'email') || null,
                          });
                        }}
                      >
                        <input
                          type="email"
                          name="email"
                          aria-label={'Email for ' + p.name}
                          defaultValue={p.address}
                          readOnly={!v.admin}
                        />
                        {v.admin && <Button disabled={busy}>Save email</Button>}
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            compose({ kind: 'statement', party: p.id });
                          }}
                        >
                          Statement
                        </Button>
                      </form>
                      <MailLog
                        items={items.filter((i) => i.party === p.id)}
                        v={v}
                        task={(id, action) => {
                          void task(id, action);
                        }}
                        draft={compose}
                      />
                    </details>
                  ))}
              </div>
            </section>
          ) : page === 'Templates' ? (
            <Templates v={v} busy={busy} call={call} />
          ) : (
            <section className="mc-box">
              <div className="mc-head">
                <h2>{page === 'Overview' ? 'Recent activity' : page}</h2>
                <div className="mc-row">
                  <input
                    type="search"
                    placeholder="Search email or subject"
                    aria-label="Search mail"
                    value={search}
                    onChange={(e) => {
                      filter(e.target.value);
                    }}
                  />
                  {v.kinds.includes('statement') && page === 'Overview' && (
                    <>
                      <Button variant="outline" asChild>
                        <WorkspaceLink href={base + '/mail/contacts'}>
                          <Users size={15} />
                          Contacts
                        </WorkspaceLink>
                      </Button>
                      <Button variant="outline" asChild>
                        <WorkspaceLink href={base + '/mail/bulk'}>
                          <Send size={15} />
                          Bulk statements
                        </WorkspaceLink>
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {page === 'Test mailbox' && (
                <p className="mc-notice">
                  <Inbox size={15} />
                  Captured locally. View each message and download its original attachment here.
                </p>
              )}
              <MailLog
                items={visible}
                v={v}
                task={(id, action) => {
                  void task(id, action);
                }}
                draft={compose}
              />
            </section>
          )}
          {v.admin && (
            <small>
              Company usage · {v.usage.month} delivered this month · {v.usage.failed} failures ·{' '}
              {v.usage.bytes} stored · {v.usage.today} / {v.settings.limit} today
            </small>
          )}
        </>
      )}
      {dialog && (
        <Modal
          close={close}
          title={
            {
              account: edit ? 'Manage sender' : 'Connect account',
              letter: 'Message details',
              compose: 'Compose email',
            }[dialog]
          }
        >
          {message}
          {dialog === 'account' ? (
            <Sender v={v} call={call} busy={busy} close={close} edit={edit} />
          ) : dialog === 'letter' && letter ? (
            <div className="mc-body">
              <Preview value={letter} />
            </div>
          ) : dialog === 'compose' ? (
            <Composer v={v} seed={seed} busy={busy} call={call} close={close} />
          ) : null}
        </Modal>
      )}
    </div>
  );
}

function formText(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
