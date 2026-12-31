import { platformDefaults, privateOperator, type ClientRequest } from '@erp/contracts';
import { ClientWorkspacePanel, ClientWorkspaceButton } from '../../src/shared/client-workspace';
import { renderNote } from './settings';
import { Resource } from './operations';
import { AccessSwitches, AgencyLog, CapacityReview, type StaffMember } from './capacity';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { X, ArrowRight, Copy, Building2, Check, ExternalLink } from 'lucide-react';
import {
  subscriptionRequestSchema,
  editionRehearsalRequestSchema,
  type CompanyEdition,
  subscriptionResultSchema,
  type SubscriptionResult,
  type SubscriptionRequest,
  type Subscriber,
  type SubscriptionOverview,
} from '@erp/contracts';
import {
  accountingSignIn,
  agencyCustomPlan,
  businessToday,
  bytesPerMiB,
  country,
  fileLimitInputGB,
  isAgencyCustomPlan,
  localEditions,
  maxFileLimitGB,
  money,
  day,
  nextTerm,
  parseFileLimitMiB,
  termEnd,
  labels,
} from './utils';
import { problem, control } from './control';
type Plan = SubscriptionOverview['plans'][number];
const titles = {
  reset: 'Send password reset',
  changeEmail: 'Change sign-in email',
  syncEmail: 'Verify and sync email',
  cancelEmail: 'Cancel email proposal',
  revoke: 'Require fresh sign-in',
  support: 'Open support ticket',
  resolve: 'Resolve ticket',
  announce: 'Publish announcement',
  create: 'Create business',
  terms: 'Edit subscription',
  capacity: 'Manage capacity',
  capacityStaff: 'Individual staff access',
  capacityHistory: 'Change history',
  staffAccess: 'Update staff access',
  profile: 'Edit business',
  renew: 'Renew subscription',
  payment: 'Record payment',
  suspend: 'Suspend access',
  resume: 'Restore access',
  plan: 'Subscription plan',
  invite: 'Company Owner invitation',
  detail: 'Business profile',
};
type Mode = keyof typeof titles;
function AccountingLogin({ login, signIn }: { login: string; signIn: string | undefined }) {
  const [status, setStatus] = useState('');
  if (!signIn)
    return (
      <p>
        Local administrator · <strong>{login}</strong>
        <br />
        Activation only. No live workspace is connected.
      </p>
    );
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
  ticketId?: string;
  member?: StaffMember;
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
  const creating = mode === 'create';
  const readOnly = mode === 'detail' || mode === 'capacityHistory' || mode === 'capacityStaff';
  const [uploadsPaused, setUploadsPaused] = useState(b?.usage?.uploadsPaused ?? false);
  const [staffPaused, setStaffPaused] = useState(b?.usage?.staffPaused ?? false);
  const [step, move] = useState(0);
  const [edition, selectEdition] = useState<CompanyEdition | undefined>(b?.edition);
  const rehearsal = localEditions(data);
  const locale = country(edition);
  const editionLabel = locale.name + ' · ' + locale.currency;
  const [review, setReview] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<SubscriptionOverview>();
  const [detailError, setDetailError] = useState(false);
  useEffect(() => {
    if (!b || mode !== 'detail') return;
    let current = true;
    void control<SubscriptionOverview>({
      action: 'overview',
      query: { target: b.id, page: 1, filter: 'All', search: '', view: 'usage' },
    })
      .then((result) => {
        if (current) setDetails(result);
      })
      .catch(() => {
        if (current) setDetailError(true);
      });
    return () => {
      current = false;
    };
  }, [mode, b]);
  const [workspace, manage] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [link, setLink] = useState(''),
    [copied, copy] = useState(false);
  const storedCustomPlan = data.plans.find((x) => isAgencyCustomPlan(x.name))?.name;
  const customPlanName = storedCustomPlan ?? agencyCustomPlan;
  const confirmedCustomPlan = useRef<string | undefined>(undefined);
  const standardPlans = data.plans.filter((x) => !isAgencyCustomPlan(x.name));
  const selected = p ??
    data.plans.find((x) => x.name === b?.plan) ??
    standardPlans[0] ?? {
      name: '',
      monthly: '0.00',
      yearly: '0.00',
      seats: 1,
      branches: 1,
      storageMiB: null,
    };
  const [plan, setPlan] = useState(b?.plan ?? selected.name);
  const custom = isAgencyCustomPlan(plan);
  const [quota, setQuota] = useState(fileLimitInputGB(b ? b.storageMiB : selected.storageMiB));
  const prefs = data.preferences ?? platformDefaults;
  const defaults = prefs.subscriptions;
  const [cycle, setCycle] = useState(b?.cycle ?? defaults.cycle);
  const [price, setPrice] = useState(
    b?.price ?? (cycle === 'Monthly' ? selected.monthly : selected.yearly),
  );
  const [seats, setSeats] = useState(String(b?.seats ?? selected.seats)),
    [branches, setBranches] = useState(String(b?.branches ?? selected.branches));
  const [start, setStart] = useState(b?.start ?? data.today),
    [trial, setTrial] = useState(b?.trial ?? defaults.trial);
  const [end, setEnd] = useState(b?.end ?? termEnd(start, cycle, trial, defaults.trialDays));
  function chooseEdition(value: CompanyEdition) {
    if (value === 'BD' && !rehearsal) return;
    const today = businessToday(data, value);
    selectEdition(value);
    setStart(today);
    setEnd(termEnd(today, cycle, trial, defaults.trialDays));
  }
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
  const privateStaging = data.delivery?.signIn === privateOperator.signIn;
  const nativeMail = data.delivery?.mode === 'supabase';
  const [login, setLogin] = useState((nativeMail ? b?.email : b?.login) ?? '');
  const [delivery, setDelivery] = useState<SubscriptionResult['invitation']>();
  const emailEnabled =
    nativeMail || data.delivery?.mode === 'resend' || data.delivery?.mode === 'pending';
  const pending = data.delivery?.mode === 'pending' && (mode === 'create' || mode === 'invite');
  const signIn =
    data.rehearsal || edition === 'BD' ? undefined : (data.delivery?.signIn ?? accountingSignIn);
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
  function validatedRequest(command: unknown) {
    const schema = rehearsal ? editionRehearsalRequestSchema : subscriptionRequestSchema;
    const valid = schema.safeParse({ requestId: crypto.randomUUID(), command });
    if (!valid.success)
      throw Error(
        'Check ' +
          (valid.error.issues[0]?.path.slice(1).join(' ') ?? 'the dates') +
          ' and try again.',
      );
    return valid.data;
  }
  async function sendRequest(request: SubscriptionRequest) {
    if (
      previous.current &&
      JSON.stringify(previous.current.command) === JSON.stringify(request.command)
    )
      request.requestId = previous.current.requestId;
    previous.current = request;
    return subscriptionResultSchema.parse(await control({ action: 'commit', request }));
  }
  async function execute(command: unknown) {
    const request = validatedRequest(command);
    const terms = request.command;
    if ((terms.action === 'create' || terms.action === 'terms') && isAgencyCustomPlan(terms.plan)) {
      let registered = storedCustomPlan ?? confirmedCustomPlan.current;
      if (!registered) {
        try {
          // The saved subscription references a plan row. Prices and limits come from the agreement.
          await sendRequest(
            validatedRequest({
              action: 'plan',
              name: agencyCustomPlan,
              monthly: '0.00',
              yearly: '0.00',
              seats: 1,
              branches: 1,
              storageMiB: null,
              version: 0,
            }),
          );
          registered = agencyCustomPlan;
        } catch (error) {
          const latest = await refresh().catch(() => undefined);
          registered = latest?.plans.find((x) => isAgencyCustomPlan(x.name))?.name;
          if (!registered) throw error;
        }
        confirmedCustomPlan.current = registered;
      }
      terms.plan = registered;
    }
    return sendRequest(request);
  }
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || readOnly || saved) return;
    const form = Object.fromEntries(new FormData(e.currentTarget));
    if (mode === 'plan' && typeof form.name === 'string' && isAgencyCustomPlan(form.name)) {
      setError('Choose Agency Custom when creating a business or editing its subscription.');
      return;
    }
    if (creating && (!edition || (edition === 'BD' && !rehearsal))) {
      setError('Choose an available accounting edition.');
      return;
    }
    let storageMiB: number | null = null;
    if (creating || mode === 'terms' || mode === 'plan' || mode === 'capacity') {
      try {
        storageMiB = parseFileLimitMiB(quota);
      } catch (ex) {
        setError(problem(ex));
        return;
      }
    }
    if (creating && step < 3) {
      for (const input of e.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        'input, select',
      )) {
        if (!input.closest('[hidden]') && !input.reportValidity()) return;
      }
      if (step === 1 && !/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) {
        setError('Use 3–40 letters, numbers or hyphens. Start and end with a letter or number.');
        return;
      }
      if (step === 2 && (!plan || !/^([1-9]\d{0,9}|0)(\.\d{1,2})?$/.test(price) || end < start)) {
        setError('Check the selected plan, price and subscription dates.');
        return;
      }
      setError('');
      setReview(
        Object.fromEntries(
          Object.entries(form).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string',
          ),
        ),
      );
      move(step + 1);
      dialog.current?.scrollTo(0, 0);
      return;
    }
    const counts = {
      seats: /^\d+$/.test(seats) ? parseInt(seats, 10) : 0,
      branches: /^\d+$/.test(branches) ? parseInt(branches, 10) : 0,
      storageMiB,
    };
    if ((mode === 'capacity' || mode === 'terms') && b?.usage) {
      const u = b.usage;
      if (
        counts.seats < u.staff ||
        counts.branches < u.branches ||
        (storageMiB !== null && storageMiB * bytesPerMiB < u.fileBytes + u.reservedBytes)
      ) {
        setError('Choose limits that cover current usage, including pending uploads.');
        return;
      }
      if (
        mode === 'capacity' &&
        counts.seats === b.seats &&
        counts.branches === b.branches &&
        storageMiB === (b.storageMiB ?? null) &&
        uploadsPaused === u.uploadsPaused &&
        staffPaused === u.staffPaused
      ) {
        setError('No capacity changes to save.');
        return;
      }
    }
    setError('');
    setBusy(true);
    try {
      const command = {
        action: mode,
        ...(b ? { id: b.id, version: b.version } : {}),
        ...form,
        ...(mode === 'capacity' ? { ...counts, uploadsPaused, staffPaused } : {}),
        ...(mode === 'staffAccess' && state.member
          ? { staffId: state.member.id, paused: !state.member.paused }
          : {}),
        ...(mode === 'resolve' ? { ticketId: state.ticketId } : {}),
        ...(creating ? { edition } : {}),
        ...(mode === 'terms' || mode === 'create' ? { ...counts, trial } : {}),
        ...(mode === 'plan' ? { ...counts, version: p?.version ?? 0 } : {}),
      };
      const result = await execute(command);
      if (result.manualInvite) {
        const message = 'Business saved. Use Invite admin from the business profile when ready.';
        setSaved(message);
        await refresh();
        notify(message);
        close();
        return;
      }
      if (result.deliveryLogFailed)
        notify('Delivery history could not be recorded. Check the inbox before retrying.');
      const message =
        mode === 'reset'
          ? result.replay
            ? 'Request already recorded. No additional email sent.'
            : result.invitation?.status === 'accepted'
              ? 'Supabase accepted the recovery request. Delivery is unconfirmed.'
              : result.invitation?.status === 'failed'
                ? 'Recovery email was declined. Check provider limits and verified recipients.'
                : 'Recovery delivery uncertain. Check the inbox before retrying.'
          : (labels[mode] ?? 'Changes saved');
      if (mode === 'create' || mode === 'invite') {
        const outcome = result.invitation ?? { status: 'unknown' as const };
        if (mode === 'create') setSaved(message);
        setLogin(
          nativeMail
            ? outcome.status === 'accepted'
              ? outcome.recipient
              : (b?.email ?? '')
            : (b?.login ?? slug.toLowerCase() + '-admin'),
        );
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
        {...(rehearsal && type === 'email'
          ? {
              placeholder: 'name@example.invalid',
              pattern: '.+@example\\.invalid',
              title: 'Use a synthetic address ending in @example.invalid.',
            }
          : {})}
        defaultValue={value}
        readOnly={(mode === 'plan' && key === 'name' && !!p) || (key === 'email' && !!b?.linked)}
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
      <label>
        File limit (GB)
        <input
          type="number"
          min="0.001"
          max={maxFileLimitGB}
          step="0.001"
          placeholder="No limit"
          value={quota}
          onChange={(e) => {
            setQuota(e.target.value);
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
          <span className="eyebrow">
            {creating && step === 0
              ? 'NEW WORKSPACE'
              : mode === 'plan' && rehearsal
                ? 'PLATFORM · MYR'
                : editionLabel.toUpperCase()}
          </span>
          <h2 id="modal-title">{link || delivery ? 'Company Owner invitation' : titles[mode]}</h2>
        </div>
        <button className="icon" onClick={close} disabled={busy} aria-label="Close">
          <X />
        </button>
      </div>
      {workspace && b && mode === 'detail' ? (
        <div className="modalbody">
          <h3>{b.name}</h3>
          <ClientWorkspacePanel
            key={b.id}
            tenant={b.id}
            send={(request: ClientRequest) => control({ action: 'workspace', request })}
            back={() => {
              manage(false);
            }}
          />
        </div>
      ) : (
        <form
          noValidate={creating}
          onSubmit={(event) => void submit(event)}
          onChange={() => {
            if (mode === 'capacity' && error) setError('');
          }}
        >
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
                    {nativeMail ? 'Supabase' : 'Resend'} accepted the invitation for{' '}
                    <strong>{delivery.recipient}</strong>.{' '}
                    {nativeMail
                      ? 'Open the invitation on this computer, set a password, then sign in with that email.'
                      : 'The email includes a one-time password setup link, the username and the sign-in address.'}
                  </div>
                ) : (
                  <div role="alert">
                    {mode === 'create' && 'Business saved. '}
                    {delivery.status === 'failed'
                      ? delivery.reason === 'rate-limit'
                        ? 'Supabase reached its email limit. Try Invite admin again later.'
                        : delivery.reason === 'registered'
                          ? 'This email is already registered. Check the existing login before continuing.'
                          : delivery.reason === 'team-only'
                            ? 'Supabase only sends to project team addresses with this sender.'
                            : 'Invitation declined. Check the address and sender before issuing another invitation.'
                      : 'Invitation or account linking could not be confirmed. Check the business and inbox before retrying.'}
                  </div>
                )}
                {(!nativeMail || delivery.status === 'accepted') && (
                  <AccountingLogin login={login} signIn={signIn} />
                )}
              </>
            ) : link ? (
              <>
                <h3>{name || b?.name}</h3>
                <p>
                  Give the business administrator this one-time link to set their password. It
                  expires in one hour. No email was sent.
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
                {b && mode === 'capacity' && (
                  <>
                    <div className="capacity-info">
                      <Resource business={b} warning={prefs.notifications.warning} />
                      <span>
                        {b.usage?.staff} staff · {b.usage?.branches}{' '}
                        {b.usage?.branches === 1 ? 'branch' : 'branches'} in use
                      </span>
                    </div>
                    <div className="fields capacity-fields">{limits}</div>
                    <small>Leave the file limit blank for unlimited BSP storage.</small>
                    <AccessSwitches
                      uploads={uploadsPaused}
                      staff={staffPaused}
                      setUploads={setUploadsPaused}
                      setStaff={setStaffPaused}
                    />
                    <CapacityReview
                      business={b}
                      seats={seats}
                      branches={branches}
                      quota={quota}
                      uploadsPaused={uploadsPaused}
                      staffPaused={staffPaused}
                    />
                  </>
                )}
                {b && (mode === 'capacityStaff' || mode === 'capacityHistory') && (
                  <AgencyLog
                    business={b}
                    staff={mode === 'capacityStaff'}
                    select={(member) => {
                      open({ mode: 'staffAccess', business: b, member });
                    }}
                  />
                )}
                {mode === 'staffAccess' && state.member && (
                  <>
                    <strong>
                      {state.member.name} · ID ending {state.member.id.slice(-8)}
                    </strong>
                    <p>
                      {state.member.paused
                        ? 'Remove the individual hold for this agency. Other access restrictions stay in effect.'
                        : 'Pause access to this agency on the next request. This keeps the staff member’s seat, roles and records.'}
                    </p>
                    {b?.usage?.staffPaused && (
                      <p className="hint">The agency-wide staff pause will remain in effect.</p>
                    )}
                  </>
                )}
                {(mode === 'capacity' || mode === 'staffAccess') && (
                  <label>
                    Reason for change
                    <input
                      name="reason"
                      required
                      maxLength={200}
                      pattern=".*\S.*"
                      placeholder="Agency request or support reference"
                    />
                  </label>
                )}
                {creating && (
                  <>
                    <ol className="steps">
                      {['Edition', 'Business', 'Subscription', 'Review'].map((title, i) => (
                        <li
                          key={title}
                          aria-current={step === i ? 'step' : undefined}
                          data-done={step > i}
                        >
                          {i + 1} · {title}
                        </li>
                      ))}
                    </ol>
                    <div hidden={step !== 0}>
                      <h3>Which accounting system will this business use?</h3>
                      <div className="editions">
                        <label className="edition">
                          <input
                            type="radio"
                            name="edition"
                            required
                            checked={edition === 'MY'}
                            onChange={() => {
                              chooseEdition('MY');
                            }}
                            value="MY"
                          />
                          <span>
                            <b>Malaysia</b>
                            <small>MYR · Kuala Lumpur</small>
                          </span>
                          <strong>{rehearsal ? 'Local rehearsal' : 'Available'}</strong>
                        </label>
                        <label className="edition">
                          <input
                            type="radio"
                            name="edition"
                            disabled={!rehearsal}
                            value="BD"
                            checked={edition === 'BD'}
                            onChange={() => {
                              chooseEdition('BD');
                            }}
                          />
                          <span>
                            <b>Bangladesh</b>
                            <small>BDT · Dhaka</small>
                          </span>
                          <strong>{rehearsal ? 'Local rehearsal' : 'In development'}</strong>
                        </label>
                      </div>
                      <p className="hint">
                        {rehearsal
                          ? 'The edition sets the business currency and local date. Subscription charges stay in MYR. Use synthetic data only.'
                          : 'The edition determines the currency and accounting rules. It is fixed when you create the business.'}
                      </p>
                    </div>
                    {step === 3 && (
                      <>
                        <h3>Confirm the new workspace</h3>
                        <dl>
                          {Object.entries({
                            Business: name,
                            Code: slug,
                            Edition: editionLabel,
                            Branch: String(review.branchName),
                            'Company Owner': String(review.owner),
                            [rehearsal ? 'Owner email' : 'Sign-in email']: String(review.email),
                            ...(rehearsal ? { Username: slug + '-admin' } : {}),
                            'Billing email': review.billingEmail?.length
                              ? review.billingEmail
                              : '—',
                            Plan: plan + ' · ' + cycle,
                            Term: day(start) + ' – ' + day(end),
                            Price: trial ? 'Free trial' : money(price),
                            Capacity: seats + ' staff · ' + branches + ' branches',
                            Files: quota ? quota + ' GB' : 'No limit',
                          }).map(([k, v]) => (
                            <div key={k}>
                              <dt>{k}</dt>
                              <dd>{v}</dd>
                            </div>
                          ))}
                        </dl>
                        <p className="hint">
                          {!prefs.email.autoInvite
                            ? 'The business will be saved without an invitation. Invite its administrator from the business profile.'
                            : nativeMail
                              ? 'Creates a live business and requests an invitation. Only Supabase project team recipients can receive default mail. Links open on this computer.'
                              : emailEnabled
                                ? 'An invitation will go to the administrator.'
                                : 'Local activation only.'}
                        </p>
                      </>
                    )}
                  </>
                )}
                {mode === 'detail' && b && (
                  <>
                    <dl>
                      {Object.entries({
                        Edition: editionLabel,
                        Branch: b.branchName ?? 'HQ',
                        Contact: b.owner,
                        Email: b.email,
                        'Contact email': b.contactEmail,
                        'Billing email': b.billingEmail,
                        Phone: b.phone,
                        Registration: b.registration,
                        Address: b.address,
                        Subscription: b.cycle + ' · ' + money(b.price),
                        Term: day(b.start) + ' – ' + day(b.end),
                        'Grace period': b.trial ? 'None' : String(b.graceDays ?? 0) + ' days',
                        Capacity: String(b.seats) + ' staff · ' + String(b.branches) + ' branches',
                        Paid: money(b.paid),
                        Outstanding: money(b.due),
                      }).map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v?.length ? v : '—'}</dd>
                        </div>
                      ))}
                    </dl>
                    <h3>Resource usage</h3>
                    <Resource
                      business={details?.businesses[0] ?? b}
                      expanded
                      warning={prefs.notifications.warning}
                    />
                    {detailError && <p role="alert">Could not refresh usage and history.</p>}
                    {nativeMail && (
                      <ClientWorkspaceButton
                        open={() => {
                          manage(true);
                          dialog.current?.scrollTo(0, 0);
                        }}
                      />
                    )}
                    <h3>Business management</h3>{' '}
                    <div className="actions">
                      {action('profile', 'Edit business')}
                      {action('terms', 'Edit subscription')}
                      {b.usage?.staffPaused !== undefined && action('capacity', 'Manage capacity')}
                      {action('renew', 'Renew')}
                      {!privateStaging &&
                        !b.trial &&
                        money(b.due) !== 'RM 0.00' &&
                        action('payment', 'Record payment')}
                      {!privateStaging &&
                        !b.suspended &&
                        action('invite', b.linked ? 'Reissue invitation' : 'Invite admin')}
                      {action(
                        b.suspended ? 'resume' : 'suspend',
                        b.suspended ? 'Restore access' : 'Suspend access',
                      )}
                    </div>
                    <h3>Service & security</h3>
                    <div className="actions">
                      {action('support', 'Open support ticket')}
                      {nativeMail && action('announce', 'Publish announcement')}
                      {nativeMail && b.linked && !b.suspended && (
                        <>
                          {prefs.email.recovery ? (
                            action('reset', 'Send password reset')
                          ) : (
                            <small>Recovery emails paused in Settings</small>
                          )}
                          {b.pendingEmail ? (
                            <>
                              {action('syncEmail', 'Verify and sync email')}
                              {action('cancelEmail', 'Cancel email proposal')}
                            </>
                          ) : (
                            action('changeEmail', 'Change sign-in email')
                          )}
                        </>
                      )}
                      {privateStaging || !data.delivery?.mode || data.delivery.mode === 'local'
                        ? null
                        : action('revoke', 'Require fresh sign-in')}
                    </div>
                    {b.pendingEmail && (
                      <p className="hint">Waiting for owner confirmation · {b.pendingEmail}</p>
                    )}
                    {nativeMail && (
                      <details className="pref-notes">
                        <summary>Follow-up messages</summary>
                        {(['welcome', 'resetNote'] as const).map((key) => {
                          const value = renderNote(prefs.email[key], prefs, signIn);
                          return (
                            <div key={key}>
                              <p>{value}</p>
                              <button
                                type="button"
                                className="link"
                                onClick={() => {
                                  void navigator.clipboard
                                    .writeText(value)
                                    .then(() => {
                                      notify('Message copied');
                                    })
                                    .catch(() => {
                                      setError('Select the message to copy it manually.');
                                    });
                                }}
                              >
                                Copy {key === 'welcome' ? 'invitation' : 'reset'} message
                              </button>
                            </div>
                          );
                        })}
                      </details>
                    )}
                    {(!nativeMail || b.linked) && (
                      <AccountingLogin login={nativeMail ? b.email : b.login} signIn={signIn} />
                    )}
                    <h3>Recent activity</h3>
                    {(details?.events ?? data.events)
                      .filter((e) => e.target === b.id)
                      .slice(0, 6)
                      .map((e) => (
                        <div key={e.id} className="history">
                          {labels[e.action]}
                          <small>
                            {day(e.at, edition)} ·{' '}
                            {emailEnabled && e.action === 'invite'
                              ? 'Issued an activation link'
                              : e.detail}
                          </small>
                        </div>
                      ))}
                  </>
                )}
                {(mode === 'create' || mode === 'profile') && (
                  <div hidden={creating && step !== 1}>
                    <h3>Business details</h3>
                    {rehearsal && (
                      <p className="hint">
                        Use synthetic addresses ending in @example.invalid. Email delivery is off.
                      </p>
                    )}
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
                      {creating && field('Branch name', 'branchName', 'HQ')}{' '}
                      {field('Registration no. (optional)', 'registration', b?.registration, false)}
                      {creating && (
                        <div className="hint" style={{ gridColumn: '1 / -1' }}>
                          <strong>Company Owner</strong> · The first administrator manages staff
                          access and approval rules after activation. The staff limit follows the
                          connected subscription database.
                        </div>
                      )}
                      {field('Company Owner', 'owner', b?.owner)}
                      {field('Owner email', 'email', b?.email, true, 'email')}
                      {field('Phone (optional)', 'phone', b?.phone, false, 'tel')}
                      {field(
                        'Contact email (optional)',
                        'contactEmail',
                        b?.contactEmail,
                        false,
                        'email',
                      )}
                      {field(
                        'Billing email (optional)',
                        'billingEmail',
                        b?.billingEmail,
                        false,
                        'email',
                      )}{' '}
                      <div className="wide">
                        {field('Address (optional)', 'address', b?.address, false)}
                      </div>
                    </div>
                    {mode === 'create' && (
                      <p className="hint">
                        {locale.city} time · Administrator{' '}
                        <strong>
                          {nativeMail
                            ? 'signs in with email'
                            : slug
                              ? slug + '-admin'
                              : 'generated from code'}
                        </strong>
                        <br />
                        {!prefs.email.autoInvite
                          ? 'Automatic invitations are off. Use Invite admin after saving.'
                          : nativeMail
                            ? 'Creating a business saves it to the live database and requests an invitation. Supabase sends only to project team addresses, up to two emails per hour. Open links on this computer.'
                            : emailEnabled
                              ? 'An invitation will be emailed to the administrator when you create this business.'
                              : 'Local testing · Email is off. You can open the activation link on this computer.'}
                      </p>
                    )}
                  </div>
                )}
                {(mode === 'create' || mode === 'terms') && (
                  <div hidden={creating && step !== 2}>
                    <h3>Subscription</h3>
                    {rehearsal && (
                      <p className="hint">Dates follow {locale.city} time. Billing is in MYR.</p>
                    )}
                    {custom && (
                      <p className="hint">
                        Enter the agreed price and limits for this agency. Leave the file limit
                        empty only if the agreement includes unlimited storage.
                      </p>
                    )}
                    <div className="fields">
                      <label>
                        Plan
                        <select
                          name="plan"
                          value={plan}
                          onChange={(e) => {
                            const name = e.target.value;
                            if (isAgencyCustomPlan(name)) {
                              setPlan(name);
                              setPrice('');
                              setSeats('');
                              setBranches('');
                              setQuota('');
                              return;
                            }
                            const x = standardPlans.find((v) => v.name === name);
                            if (!x) return;
                            setPlan(x.name);
                            setPrice(cycle === 'Monthly' ? x.monthly : x.yearly);
                            setSeats(String(x.seats));
                            setBranches(String(x.branches));
                            setQuota(fileLimitInputGB(x.storageMiB));
                          }}
                        >
                          {standardPlans.map((x) => (
                            <option key={x.name}>{x.name}</option>
                          ))}
                          <option value={customPlanName}>{agencyCustomPlan}</option>
                        </select>
                      </label>
                      <label>
                        Billing cycle
                        <select
                          name="cycle"
                          value={cycle}
                          onChange={(e) => {
                            const c = e.target.value === 'Monthly' ? 'Monthly' : 'Yearly';
                            setCycle(c);
                            const x = standardPlans.find((v) => v.name === plan);
                            if (custom) setPrice('');
                            else if (x) setPrice(c === 'Monthly' ? x.monthly : x.yearly);
                            setEnd(termEnd(start, c, trial, defaults.trialDays));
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
                            setEnd(termEnd(start, cycle, e.target.checked, defaults.trialDays));
                          }}
                        />
                        Free trial
                      </label>
                      <label>
                        Start date
                        <input
                          name="start"
                          type="date"
                          min={creating && rehearsal ? businessToday(data, edition) : undefined}
                          required
                          value={start}
                          onChange={(e) => {
                            setStart(e.target.value);
                            setEnd(termEnd(e.target.value, cycle, trial, defaults.trialDays));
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
                  </div>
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
                      new term becomes billable immediately. Grace period after expiry ·{' '}
                      {defaults.graceDays} days.
                      {b.suspended ? ' Access stays suspended.' : ''}
                    </p>
                    {field(
                      'Extend through',
                      'end',
                      nextTerm(b, businessToday(data, b.edition)),
                      true,
                      'date',
                    )}
                  </>
                )}
                {mode === 'payment' && b && (
                  <>
                    <p>
                      Outstanding <b>{money(b.due)}</b>. Record a payment you have already received.
                      This does not charge the customer.
                    </p>
                    {field('Amount received (RM)', 'amount', b.due)}
                    <label>
                      Payment method
                      <select name="method" required defaultValue={prefs.billing.methods[0]}>
                        {prefs.billing.methods.map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                    </label>
                    {field('Payment reference', 'reference')}
                  </>
                )}
                {mode === 'invite' && (
                  <p>
                    {nativeMail
                      ? 'Email an activation link to ' +
                        (b?.email ?? 'the administrator') +
                        '? Open it on this computer. Supabase can only email project team members.'
                      : emailEnabled
                        ? 'Send a fresh activation link and username to ' +
                          (b?.email ?? 'the administrator') +
                          '?'
                        : 'Create a one-time local link for ' + login + '.'}{' '}
                    Only administrators who have yet to activate can receive an invitation.
                  </p>
                )}
                {mode === 'reset' && (
                  <p>
                    Request a single-use recovery email for {b?.email}. The administrator chooses
                    their own password. The link opens on this computer.
                  </p>
                )}
                {mode === 'changeEmail' && (
                  <>
                    <p>
                      The signed-in owner must open Subscriber notices, enter their current password
                      and verify the new address. Sync the address here after verification.
                    </p>
                    {field('New sign-in email', 'newEmail', '', true, 'email')}
                  </>
                )}
                {mode === 'syncEmail' && (
                  <p>
                    Replace {b?.email} with {b?.pendingEmail} only after Supabase confirms the
                    address for the same owner.
                  </p>
                )}
                {mode === 'cancelEmail' && (
                  <p>
                    Remove the proposal for {b?.pendingEmail}. This cannot recall confirmation
                    emails or reverse a change already verified with Supabase.
                  </p>
                )}
                {mode === 'revoke' && (
                  <p>
                    Everyone in this business must sign in again to access company data. This does
                    not change passwords or remove memberships.
                  </p>
                )}
                {['changeEmail', 'reset', 'revoke'].includes(mode) && field('Reason', 'reason')}
                {mode === 'support' && (
                  <div className="fields">
                    {field('Issue summary', 'subject')}
                    <label>
                      Priority
                      <select name="priority">
                        <option>Normal</option>
                        <option>High</option>
                        <option>Urgent</option>
                      </select>
                    </label>
                  </div>
                )}
                {mode === 'resolve' && field('Resolution', 'resolution')}
                {mode === 'announce' && (
                  <>
                    <p>Visible in Subscriber notices for {b?.name}. Do not include private data.</p>
                    {field('Message', 'message')}
                  </>
                )}
                {mode === 'suspend' && (
                  <>
                    <p>
                      Block workspace access on the next request. Business records will be
                      preserved.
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
              {link || delivery || readOnly || saved ? 'Done' : 'Cancel'}
            </button>
            {creating && !link && !delivery && !saved && step > 0 && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  move(step - 1);
                  setError('');
                }}
              >
                Back
              </button>
            )}{' '}
            {!link && !delivery && !readOnly && !saved && (
              <button
                className={'btn ' + (mode === 'suspend' ? 'danger' : 'primary')}
                disabled={busy || pending || (creating && step === 0 && !edition)}
              >
                {busy
                  ? 'Saving…'
                  : creating && step < 3
                    ? step === 2
                      ? 'Review'
                      : 'Continue'
                    : mode === 'create'
                      ? 'Create business'
                      : mode === 'invite'
                        ? emailEnabled
                          ? 'Email invitation'
                          : 'Create invitation'
                        : mode === 'staffAccess'
                          ? state.member?.paused
                            ? 'Resume access'
                            : 'Pause access'
                          : mode === 'capacity'
                            ? 'Save capacity'
                            : ['profile', 'terms', 'plan'].includes(mode)
                              ? 'Save changes'
                              : titles[mode]}{' '}
                <ArrowRight />
              </button>
            )}
          </footer>
        </form>
      )}
    </dialog>
  );
}
