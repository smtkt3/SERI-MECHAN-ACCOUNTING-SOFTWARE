import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { X, ArrowRight, Copy, Building2, Check, ExternalLink } from 'lucide-react';
import {
  subscriptionRequestSchema,
  subscriptionResultSchema,
  type SubscriptionResult,
  type SubscriptionRequest,
  type Subscriber,
  type SubscriptionOverview,
} from '@erp/contracts';
import { accountingSignIn, money, day, nextTerm, termEnd, labels } from './utils';
import { problem, control } from './control';
type Plan = SubscriptionOverview['plans'][number];
const titles = {
  create: 'Create business',
  terms: 'Edit subscription',
  profile: 'Edit business',
  renew: 'Renew subscription',
  payment: 'Record payment',
  suspend: 'Suspend access',
  resume: 'Restore access',
  plan: 'Subscription plan',
  invite: 'Administrator invitation',
  detail: 'Business profile',
};
type Mode = keyof typeof titles;
function AccountingLogin({ login, signIn }: { login: string; signIn: string }) {
  const [status, setStatus] = useState('');
  function copyLogin() {
    const manual = () => {
      setStatus('Select and copy the address and username above.');
    };
    if (!('clipboard' in navigator)) {
      manual();
      return;
    }
    void navigator.clipboard
      .writeText(['Seri Mechan Accounting', signIn, 'Username · ' + login].join('\n'))
      .then(() => {
        setStatus('Login details copied');
      }, manual);
  }
  return (
    <section className="accounting-login" aria-label="Business sign-in">
      <h3>Business sign-in</h3>
      <div>
        Username <strong>{login}</strong>
      </div>
      <a className="link" href={signIn} target="_blank" rel="noreferrer">
        {signIn} <ExternalLink />
      </a>
      <div className="actions">
        <button type="button" className="btn" onClick={copyLogin}>
          <Copy />
          Copy login details
        </button>
        {status && <small role="status">{status}</small>}
      </div>
    </section>
  );
}
export interface EditorState {
  mode: Mode;
  business?: Subscriber;
  plan?: Plan;
}
export function Editor({
  state,
  data,
  open,
  close,
  refresh,
  notify,
}: {
  state: EditorState;
  data: SubscriptionOverview;
  open: (s: EditorState) => void;
  close: () => void;
  refresh: () => Promise<SubscriptionOverview>;
  notify: (s: string) => void;
}) {
  const { mode, business: b, plan: p } = state;
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [link, setLink] = useState(''),
    [copied, copy] = useState(false);
  const selected = p ??
    data.plans.find((x) => x.name === b?.plan) ??
    data.plans[0] ?? {
      name: '',
      monthly: '0.00',
      yearly: '0.00',
      seats: 1,
      branches: 1,
    };
  const [plan, setPlan] = useState(selected.name);
  const [cycle, setCycle] = useState(b?.cycle ?? 'Monthly');
  const [price, setPrice] = useState(b?.price ?? selected.monthly);
  const [seats, setSeats] = useState(String(b?.seats ?? selected.seats)),
    [branches, setBranches] = useState(String(b?.branches ?? selected.branches));
  const [start, setStart] = useState(b?.start ?? data.today),
    [trial, setTrial] = useState(b?.trial ?? true);
  const [end, setEnd] = useState(b?.end ?? termEnd(start, cycle, trial));
  const [name, setName] = useState(b?.name ?? ''),
    [code, setCode] = useState<string>();
  const slug =
    code ??
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 40)
      .replace(/^-|-$/g, '');
  const previous = useRef<SubscriptionRequest | null>(null);
  const [login, setLogin] = useState(b?.login ?? '');
  const [delivery, setDelivery] = useState<SubscriptionResult['invitation']>();
  const emailEnabled = data.delivery?.mode === 'resend' || data.delivery?.mode === 'pending';
  const pending = data.delivery?.mode === 'pending' && (mode === 'create' || mode === 'invite');
  const signIn = data.delivery?.signIn ?? accountingSignIn;
  const [saved, setSaved] = useState('');
  useEffect(() => {
    if (link || error) dialog.current?.scrollTo({ top: link ? 0 : dialog.current.scrollHeight });
  }, [link, error]);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => {
      el.close();
    };
  }, []);
  async function execute(command: unknown) {
    const valid = subscriptionRequestSchema.safeParse({ requestId: crypto.randomUUID(), command });
    if (!valid.success)
      throw Error(
        'Check ' +
          (valid.error.issues[0]?.path.slice(1).join(' ') ?? 'the dates') +
          ' and try again.',
      );
    if (
      previous.current &&
      JSON.stringify(previous.current.command) === JSON.stringify(valid.data.command)
    )
      valid.data.requestId = previous.current.requestId;
    previous.current = valid.data;
    return subscriptionResultSchema.parse(await control({ action: 'commit', request: valid.data }));
  }
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = Object.fromEntries(new FormData(e.currentTarget));
    const counts = { seats: parseInt(seats, 10), branches: parseInt(branches, 10) };
    setError('');
    setBusy(true);
    try {
      const command = {
        action: mode,
        ...(b ? { id: b.id, version: b.version } : {}),
        ...form,
        ...(mode === 'terms' || mode === 'create' ? { ...counts, trial } : {}),
        ...(mode === 'plan' ? { ...counts, version: p?.version ?? 0 } : {}),
      };
      const result = await execute(command);
      const message = labels[mode] ?? 'Changes saved';
      if (mode === 'create' || mode === 'invite') {
        const outcome = result.invitation ?? { status: 'unknown' as const };
        if (mode === 'create') setSaved(message);
        setLogin(b?.login ?? slug.toLowerCase() + '-admin');
        if (outcome.status === 'local' && !emailEnabled)
          setLink(location.origin + '/activate#token=' + encodeURIComponent(outcome.token));
        else setDelivery(outcome);
        await refresh();
        return;
      }
      setSaved(message);
      await refresh();
      notify(message);
      close();
    } catch (ex) {
      setError(problem(ex));
    } finally {
      setBusy(false);
    }
  }
  const field = (label: string, key: string, value = '', required = true, type = 'text') => (
    <label>
      {label}
      <input
        name={key}
        required={required}
        type={type}
        defaultValue={value}
        readOnly={mode === 'plan' && key === 'name' && !!p}
      />
    </label>
  );
  const limits = (
    <>
      <label>
        Staff limit
        <input
          type="number"
          min="1"
          max="100000"
          value={seats}
          required
          onChange={(e) => {
            setSeats(e.target.value);
          }}
        />
      </label>
      <label>
        Branch limit
        <input
          type="number"
          min="1"
          max="10000"
          value={branches}
          required
          onChange={(e) => {
            setBranches(e.target.value);
          }}
        />
      </label>
    </>
  );
  const action = (m: Mode, label: string) => (
    <button
      className="btn"
      type="button"
      onClick={() => {
        open({ mode: m, business: b });
      }}
    >
      {label}
    </button>
  );
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      aria-labelledby="modal-title"
    >
      <div className="modalhead">
        <div>
          <span className="eyebrow">MALAYSIA · MYR</span>
          <h2 id="modal-title">{link || delivery ? 'Administrator invitation' : titles[mode]}</h2>
        </div>
        <button className="icon" onClick={close} disabled={busy} aria-label="Close">
          <X />
        </button>
      </div>
      <form onSubmit={(event) => void submit(event)}>
        <div className="modalbody">
          {pending && (
            <p role="alert">
              Invitations are paused until the sending domain and Resend key are verified.
            </p>
          )}
          {saved && (
            <div className="success">
              <Check />
              {saved}
            </div>
          )}
          {delivery ? (
            <>
              <h3>{name || b?.name}</h3>
              {delivery.status === 'accepted' ? (
                <div role="status">
                  Resend accepted the invitation for <strong>{delivery.recipient}</strong>. The
                  email includes a one-time password setup link, the username and the sign-in
                  address.
                </div>
              ) : (
                <div role="alert">
                  {delivery.status === 'failed'
                    ? 'The email provider declined the invitation.'
                    : 'Invitation delivery could not be confirmed.'}{' '}
                  Check the email address and delivery status. If needed, reopen this business and
                  issue a new invitation.
                </div>
              )}
              <AccountingLogin login={login} signIn={signIn} />
            </>
          ) : link ? (
            <>
              <h3>{name || b?.name}</h3>
              <p>
                Give the business administrator this one-time link to set their password. It expires
                in one hour. No email was sent.
              </p>
              <label>
                Activation link
                <input
                  readOnly
                  value={link}
                  onFocus={(e) => {
                    e.target.select();
                  }}
                />
              </label>
              <div className="actions">
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    const manual = () => {
                      setError('Select the link and copy it manually.');
                    };
                    if (!('clipboard' in navigator)) {
                      manual();
                      return;
                    }
                    void navigator.clipboard.writeText(link).then(() => {
                      copy(true);
                    }, manual);
                  }}
                >
                  {copied ? <Check /> : <Copy />}
                  {copied ? 'Copied' : 'Copy activation link'}
                </button>
                <a href={link} className="btn" target="_blank" rel="noreferrer">
                  Open activation <ExternalLink />
                </a>
              </div>
              <AccountingLogin login={login} signIn={signIn} />
              <small>
                Local testing only. Open the activation link in a separate browser profile on this
                computer to keep the Super Admin session private.
              </small>
            </>
          ) : (
            <>
              {b && (
                <div className="identity">
                  <Building2 />
                  <div>
                    <b>{b.name}</b>
                    <small>
                      {b.code} · {b.plan} · {b.status}
                    </small>
                  </div>
                </div>
              )}
              {mode === 'detail' && b && (
                <>
                  <dl>
                    {Object.entries({
                      Contact: b.owner,
                      Email: b.email,
                      Phone: b.phone,
                      Registration: b.registration,
                      Address: b.address,
                      Subscription: b.cycle + ' · ' + money(b.price),
                      Term: day(b.start) + ' – ' + day(b.end),
                      Capacity: String(b.seats) + ' staff · ' + String(b.branches) + ' branches',
                      Paid: money(b.paid),
                      Outstanding: money(b.due),
                    }).map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v || '—'}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="actions">
                    {action('profile', 'Edit business')}
                    {action('terms', 'Edit subscription')}
                    {action('renew', 'Renew')}
                    {!b.trial && money(b.due) !== 'RM 0.00' && action('payment', 'Record payment')}
                    {!b.suspended &&
                      action('invite', b.linked ? 'Reissue invitation' : 'Invite admin')}
                    {action(
                      b.suspended ? 'resume' : 'suspend',
                      b.suspended ? 'Restore access' : 'Suspend access',
                    )}
                  </div>
                  <AccountingLogin login={b.login} signIn={signIn} />
                  <h3>Recent activity</h3>
                  {data.events
                    .filter((e) => e.target === b.id)
                    .slice(0, 6)
                    .map((e) => (
                      <div key={e.id} className="history">
                        {labels[e.action]}
                        <small>
                          {day(e.at)} ·{' '}
                          {emailEnabled && e.action === 'invite'
                            ? 'Issued an activation link'
                            : e.detail}
                        </small>
                      </div>
                    ))}
                </>
              )}
              {(mode === 'create' || mode === 'profile') && (
                <>
                  <h3>Business details</h3>
                  <div className="fields">
                    <label>
                      Business name
                      <input
                        name="name"
                        value={name}
                        required
                        maxLength={180}
                        onChange={(e) => {
                          setName(e.target.value);
                        }}
                        placeholder="Agency trading name"
                      />
                    </label>
                    {mode === 'create' && (
                      <label>
                        Business code
                        <input
                          name="code"
                          required
                          minLength={3}
                          maxLength={40}
                          value={slug}
                          onChange={(e) => {
                            setCode(e.target.value.toLowerCase());
                          }}
                          placeholder="agency-code"
                        />
                      </label>
                    )}
                    {field('Registration no. (optional)', 'registration', b?.registration, false)}
                    {field('Owner name', 'owner', b?.owner)}
                    {field('Administrator email', 'email', b?.email, true, 'email')}
                    {field('Phone (optional)', 'phone', b?.phone, false, 'tel')}
                    <div className="wide">
                      {field('Address (optional)', 'address', b?.address, false)}
                    </div>
                  </div>
                  {mode === 'create' && (
                    <p className="hint">
                      HQ branch · Kuala Lumpur time · Administrator{' '}
                      <strong>{slug ? slug + '-admin' : 'generated from code'}</strong>
                      <br />
                      {emailEnabled
                        ? 'An invitation will be emailed to the administrator when you create this business.'
                        : 'Local testing · Email is off. You can open the activation link on this computer.'}
                    </p>
                  )}
                </>
              )}
              {(mode === 'create' || mode === 'terms') && (
                <>
                  <h3>Subscription</h3>
                  <div className="fields">
                    <label>
                      Plan
                      <select
                        name="plan"
                        value={plan}
                        onChange={(e) => {
                          const x = data.plans.find((v) => v.name === e.target.value);
                          if (!x) return;
                          setPlan(x.name);
                          setPrice(cycle === 'Monthly' ? x.monthly : x.yearly);
                          setSeats(String(x.seats));
                          setBranches(String(x.branches));
                        }}
                      >
                        {data.plans.map((x) => (
                          <option key={x.name}>{x.name}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Billing cycle
                      <select
                        name="cycle"
                        value={cycle}
                        onChange={(e) => {
                          const c = e.target.value === 'Monthly' ? 'Monthly' : 'Yearly';
                          const x = data.plans.find((v) => v.name === plan);
                          if (!x) return;
                          setCycle(c);
                          setPrice(c === 'Monthly' ? x.monthly : x.yearly);
                          setEnd(termEnd(start, c, trial));
                        }}
                      >
                        <option>Monthly</option>
                        <option>Yearly</option>
                      </select>
                    </label>
                    <label>
                      Price per cycle (RM)
                      <input
                        name="price"
                        required
                        inputMode="decimal"
                        value={price}
                        onChange={(e) => {
                          setPrice(e.target.value);
                        }}
                      />
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={trial}
                        onChange={(e) => {
                          setTrial(e.target.checked);
                          setEnd(termEnd(start, cycle, e.target.checked));
                        }}
                      />
                      Free trial
                    </label>
                    <label>
                      Start date
                      <input
                        name="start"
                        type="date"
                        required
                        value={start}
                        onChange={(e) => {
                          setStart(e.target.value);
                          setEnd(termEnd(e.target.value, cycle, trial));
                        }}
                      />
                    </label>
                    <label>
                      End date
                      <input
                        name="end"
                        type="date"
                        required
                        min={start}
                        value={end}
                        onChange={(e) => {
                          setEnd(e.target.value);
                        }}
                      />
                    </label>
                    {limits}
                  </div>
                </>
              )}
              {mode === 'plan' && (
                <>
                  <h3>Plan defaults</h3>
                  <div className="fields">
                    <div className="wide">{field('Plan name', 'name', p?.name)}</div>
                    {field('Monthly price (RM)', 'monthly', p?.monthly ?? '0')}
                    {field('Yearly price (RM)', 'yearly', p?.yearly ?? '0')}
                    {limits}
                  </div>
                  <p>Existing agreements keep their current charges and limits.</p>
                </>
              )}
              {mode === 'renew' && b && (
                <>
                  <p>
                    Renew at {money(b.price)} per {b.cycle === 'Monthly' ? 'month' : 'year'}. The
                    new term becomes billable immediately.
                    {b.suspended ? ' Access stays suspended.' : ''}
                  </p>
                  {field('Extend through', 'end', nextTerm(b, data.today), true, 'date')}
                </>
              )}
              {mode === 'payment' && b && (
                <>
                  <p>
                    Outstanding <b>{money(b.due)}</b>. Record a payment you have already received.
                    This does not charge the customer.
                  </p>
                  {field('Amount received (RM)', 'amount', b.due)}
                  {field('Payment reference', 'reference')}
                </>
              )}
              {mode === 'invite' && (
                <p>
                  {emailEnabled
                    ? 'Send a fresh activation link and username to ' +
                      (b?.email ?? 'the administrator') +
                      '?'
                    : 'Create a one-time local link for ' + login + '.'}{' '}
                  Only administrators who have yet to activate can receive an invitation.
                </p>
              )}
              {mode === 'suspend' && (
                <>
                  <p>
                    Block workspace access on the next request. Business records will be preserved.
                  </p>
                  {field('Reason', 'reason')}
                </>
              )}
              {mode === 'resume' && (
                <p>Restore access according to the current subscription dates.</p>
              )}
            </>
          )}
          {error && <div role="alert">{error}</div>}
        </div>
        <footer>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {link || delivery || mode === 'detail' || saved ? 'Done' : 'Cancel'}
          </button>
          {!link && !delivery && mode !== 'detail' && !saved && (
            <button
              className={'btn ' + (mode === 'suspend' ? 'danger' : 'primary')}
              disabled={busy || pending}
            >
              {busy
                ? 'Saving…'
                : mode === 'create'
                  ? 'Create business'
                  : mode === 'invite'
                    ? emailEnabled
                      ? 'Email invitation'
                      : 'Create invitation'
                    : ['profile', 'terms', 'plan'].includes(mode)
                      ? 'Save changes'
                      : titles[mode]}{' '}
              <ArrowRight />
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
