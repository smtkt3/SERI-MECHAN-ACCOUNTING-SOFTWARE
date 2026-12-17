import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Users,
  ShieldCheck,
  Globe2,
  Activity,
  DatabaseBackup,
  Building2,
  CalendarDays,
  Bell,
  Mail,
  Wallet,
  History,
  Check,
  Save,
  RotateCcw,
  ImagePlus,
  Send,
  ArrowUpRight,
} from 'lucide-react';
import {
  operatorDefaults,
  platformDefaults,
  platformPreferencesSchema,
  subscriptionResultSchema,
  type PlatformPreferences as Preferences,
  type SubscriptionOverview as Overview,
} from '@erp/contracts';
import { control, problem } from './control';
import { OperatorTools, PersonalSecurity } from './operator-tools';
import { labels } from './utils';

const sections = [
  [
    'general',
    'General',
    Building2,
    'Identity and contact information for your console and billing statements.',
  ],
  [
    'subscriptions',
    'Subscriptions',
    CalendarDays,
    'Choose defaults for new agreements. Existing terms stay unchanged.',
  ],
  ['notifications', 'Notifications', Bell, 'Choose which alerts appear in the Super Admin bell.'],
  ['email', 'Email & delivery', Mail, 'Control invitations, recovery and follow-up messages.'],
  [
    'billing',
    'Payments & billing',
    Wallet,
    'Choose how you record payments and what agencies see on statements.',
  ],
  ['team', 'Admin team', Users, 'Invite colleagues and control their access to Super Admin.'],
  [
    'security',
    'Sign-in & security',
    ShieldCheck,
    'Manage your account and sessions on this console.',
  ],
  [
    'domains',
    'Domains',
    Globe2,
    'Plan public addresses. DNS, SSL and live links remain unchanged.',
  ],
  [
    'health',
    'System health',
    Activity,
    'Live checks from this console to the subscriber services.',
  ],
  [
    'backups',
    'Backups',
    DatabaseBackup,
    'Monitor database backups, file copies and restore drills from recorded evidence.',
  ],
  ['history', 'Change history', History, 'Review or restore your five most recent versions.'],
] as const;
type Tab = (typeof sections)[number][0];
const zoneLabels = {
  'Asia/Kuala_Lumpur': 'Kuala Lumpur (MYT)',
  'Asia/Dhaka': 'Dhaka (BST)',
  UTC: 'UTC',
};
export const renderNote = (text: string, settings: Preferences, login?: string) =>
  text.replace(/\{(platform|signIn|support)\}/g, (_, key: string) =>
    key === 'platform'
      ? settings.general.name
      : key === 'support'
        ? settings.general.supportEmail
        : (login ?? ''),
  );
async function imageData(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2000000)
    throw Error('Choose a PNG, JPEG or WebP image under 2 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    for (const size of [96, 64, 48, 32]) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      const scale = size / Math.max(bitmap.width, bitmap.height);
      ctx.drawImage(
        bitmap,
        (size - bitmap.width * scale) / 2,
        (size - bitmap.height * scale) / 2,
        bitmap.width * scale,
        bitmap.height * scale,
      );
      const value = canvas.toDataURL('image/png');
      if (value.length <= 8000) return value;
    }
    throw Error('Use a smaller image.');
  } finally {
    bitmap.close();
  }
}
function Toggle({
  label,
  description,
  value,
  change,
}: {
  label: string;
  description: string;
  value: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <label className="pref-toggle">
      <span>
        {label}
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={value}
        onChange={(e) => {
          change(e.target.checked);
        }}
      />
    </label>
  );
}

function DeliveryLog({ version, zone }: { version: number; zone: string }) {
  const [rows, show] = useState<Overview['events']>();
  const [error, fail] = useState('');
  useEffect(() => {
    let active = true;
    void control<Overview>({
      action: 'overview',
      query: { page: 1, search: '', filter: 'All', view: 'delivery' },
    })
      .then((d) => {
        if (active) show(d.events);
      })
      .catch((e: unknown) => {
        if (active) fail(problem(e));
      });
    return () => {
      active = false;
    };
  }, [version]);
  return (
    <section className="pref-log">
      <h3>Recent email activity</h3>
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p>Checking activity…</p>
      ) : rows.length ? (
        rows.map((e) => (
          <div key={e.id}>
            <div>
              <b>{e.label}</b>
              <small>{labels[e.action] ?? e.action}</small>
            </div>
            <small>{new Date(e.at).toLocaleString('en-GB', { timeZone: zone })}</small>
          </div>
        ))
      ) : (
        <p>No email activity yet.</p>
      )}
    </section>
  );
}
export function Settings({
  data,
  jump,
  refresh,
  notify,
  guard,
  go,
}: {
  data: Overview;
  jump?: { tab: 'health' | 'backups' };
  refresh: () => Promise<Overview>;
  notify: (s: string) => void;
  guard: { current: boolean };
  go: (name: string) => void;
}) {
  const [tab, select] = useState<Tab>('general');
  const [prefs, set] = useState(data.preferences ?? platformDefaults);
  const [version, basedOn] = useState(data.settingsVersion);
  const [reason, why] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [diagnosis, diagnose] = useState('');
  const [baseline, base] = useState(data.preferences ?? platformDefaults);
  const dirty = JSON.stringify(prefs) !== JSON.stringify(baseline);
  const last = useRef<{ key: string; requestId: string } | null>(null);
  const changed = version !== data.settingsVersion;
  const section = sections.find((t) => t[0] === tab) ?? sections[0];
  const { general: g, subscriptions: s, notifications: n, email: e, billing: b } = prefs;
  const standalone = tab === 'health' || tab === 'team';
  const domains = prefs.domains ?? operatorDefaults.domains;
  const security = prefs.security ?? operatorDefaults.security;
  const backups = prefs.backups ?? operatorDefaults.backups;
  const native = data.delivery?.mode === 'supabase';
  useEffect(() => {
    if (native && jump) {
      select(jump.tab);
      fail('');
    }
  }, [jump, native]);
  useEffect(() => {
    if (!dirty && !busy && data.settingsVersion !== version) {
      set(data.preferences ?? platformDefaults);
      base(data.preferences ?? platformDefaults);
      basedOn(data.settingsVersion);
    }
  }, [data, dirty, busy, version]);
  useEffect(() => {
    guard.current = dirty || busy;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    if (guard.current) window.addEventListener('beforeunload', warn);
    return () => {
      guard.current = false;
      window.removeEventListener('beforeunload', warn);
    };
  }, [guard, dirty, busy]);
  function change<K extends keyof Preferences>(
    key: K,
    values: Partial<NonNullable<Preferences[K]>>,
  ) {
    set((old) => ({ ...old, [key]: { ...{ ...operatorDefaults, ...old }[key], ...values } }));
    fail('');
  }
  function discard() {
    set(data.preferences ?? platformDefaults);
    base(data.preferences ?? platformDefaults);
    basedOn(data.settingsVersion);
    why('');
    fail('');
  }
  async function save() {
    if (busy || !dirty || version === undefined) return;
    const values = platformPreferencesSchema.safeParse(prefs);
    if (!values.success) {
      const issue = values.error.issues[0];
      const key = sections.find((x) => x[0] === issue?.path[0]);
      if (key) select(key[0]);
      fail(
        (issue?.path[1] ? String(issue.path[1]) + ' · ' : '') +
          (issue?.message ?? 'Check the settings.'),
      );
      return;
    }
    if (!reason.trim()) {
      fail('Enter a reason for this change.');
      return;
    }
    if (changed) {
      fail('Another version has been saved. Discard to use the latest settings.');
      return;
    }
    const command = {
      action: 'settings',
      version,
      preferences: values.data,
      reason: reason.trim(),
    };
    const key = JSON.stringify(command);
    if (last.current?.key !== key) last.current = { key, requestId: crypto.randomUUID() };
    wait(true);
    fail('');
    try {
      subscriptionResultSchema.parse(
        await control({
          action: 'commit',
          request: { requestId: last.current.requestId, command },
        }),
      );
      const updated = await refresh();
      if (
        updated.settingsVersion !== version + 1 ||
        JSON.stringify(updated.preferences) !== JSON.stringify(values.data)
      ) {
        throw Error('The saved version could not be confirmed. Refresh and review change history.');
      }
      set(values.data);
      base(values.data);
      basedOn(updated.settingsVersion);
      why('');
      notify('Settings saved · Version ' + String(updated.settingsVersion));
    } catch (ex) {
      fail(problem(ex));
    } finally {
      wait(false);
    }
  }
  async function check() {
    wait(true);
    diagnose('');
    try {
      const response = subscriptionResultSchema.parse(
        await control({
          action: 'commit',
          request: { requestId: crypto.randomUUID(), command: { action: 'checkDelivery' } },
        }),
      );
      diagnose(
        response.providerReady
          ? 'Supabase verified this operator. Inbox delivery is untested.'
          : 'Could not verify the connected operator. Check the Supabase configuration.',
      );
    } catch (ex) {
      diagnose(problem(ex));
    } finally {
      wait(false);
    }
  }
  function input(
    label: string,
    v: string,
    setValue: (v: string) => void,
    limit = 120,
    large = false,
  ) {
    const props = {
      value: v,
      maxLength: limit,
      onChange: (event: { target: { value: string } }) => {
        setValue(event.target.value);
      },
    };
    return (
      <label className={large ? 'wide' : ''}>
        {label}
        {large ? <textarea rows={3} {...props} /> : <input {...props} />}
      </label>
    );
  }
  function numeric(
    label: string,
    v: number,
    setValue: (v: number) => void,
    min: number,
    max: number,
  ) {
    return (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          step="1"
          value={Number.isNaN(v) ? '' : v}
          onChange={(event) => {
            setValue(event.target.valueAsNumber);
          }}
        />
      </label>
    );
  }
  function grid(children: ReactNode) {
    return <div className="pref-grid">{children}</div>;
  }
  function restore(value: Preferences, label: string) {
    if (dirty && !confirm('Replace your unsaved edits with this version?')) return;
    set(value);
    why('Restore ' + label);
    select('general');
    fail('');
  }
  if (data.settingsVersion === undefined)
    return (
      <p className="hint">
        Settings require the updated subscriber service and a verified Super Admin session.
      </p>
    );
  return (
    <div className="pref-wrap">
      <div className="pref-nav card" role="group" aria-label="Settings sections">
        {sections
          .filter(
            ([key]) =>
              native || !['team', 'security', 'domains', 'health', 'backups'].includes(key),
          )
          .map(([key, label, Icon]) => (
            <button
              key={key}
              aria-pressed={tab === key}
              type="button"
              onClick={() => {
                select(key);
                fail('');
              }}
            >
              <Icon />
              {label}
              {key !== 'history' &&
                key !== 'team' &&
                key !== 'health' &&
                JSON.stringify(prefs[key]) !== JSON.stringify(baseline[key]) && (
                  <i aria-label="Edited" />
                )}
            </button>
          ))}
      </div>
      <section className="card pref-form">
        <header>
          <div>
            <h2>{section[1]}</h2>
            <p>{section[3]}</p>
          </div>
          {standalone ? (
            <span className="badge Active">Local console</span>
          ) : tab === 'domains' && !dirty ? (
            <span className="badge Scheduled">Planning only</span>
          ) : (
            <span className={'badge ' + (dirty ? 'Scheduled' : 'Active')}>
              {dirty ? 'Unsaved changes' : version ? 'Version ' + String(version) : 'Defaults'}
            </span>
          )}
        </header>
        <fieldset disabled={busy}>
          {tab === 'domains' && (
            <>
              {(['admin', 'my', 'bd'] as const).map((key, i) => (
                <div key={key} className="op-domain">
                  <div>
                    <b>{['Super Admin', 'Malaysia', 'Bangladesh'][i]}</b>
                    <small>127.0.0.1 · {['4867', '4866', '4868'][i]}</small>
                  </div>
                  {input(
                    'Planned hostname · ' + key.toUpperCase(),
                    domains[key],
                    (v) => {
                      change('domains', { ...domains, [key]: v });
                    },
                    253,
                  )}
                  <span className="badge Scheduled">Deferred</span>
                </div>
              ))}
              <p className="hint">
                Shared API stays private. Sign-in, email callbacks and TLS certificates are
                unchanged.
              </p>
            </>
          )}
          {tab === 'security' && (
            <>
              {numeric(
                'Console idle timeout · minutes (5–120)',
                security.idleMinutes,
                (v) => {
                  change('security', { idleMinutes: v });
                },
                5,
                120,
              )}
              <PersonalSecurity />
            </>
          )}
          {tab === 'backups' && (
            <>
              <h3>Monitoring targets</h3>
              {grid(
                <>
                  {numeric(
                    'Backup every · hours',
                    backups.intervalHours,
                    (v) => {
                      change('backups', { ...backups, intervalHours: v });
                    },
                    1,
                    168,
                  )}
                  {numeric(
                    'Minimum retention · days',
                    backups.retentionDays,
                    (v) => {
                      change('backups', { ...backups, retentionDays: v });
                    },
                    1,
                    3650,
                  )}
                  {numeric(
                    'Restore drill every · days',
                    backups.drillDays,
                    (v) => {
                      change('backups', { ...backups, drillDays: v });
                    },
                    1,
                    365,
                  )}
                </>,
              )}
              <small>Targets flag overdue records. They do not schedule or delete backups.</small>
            </>
          )}
          {(tab === 'team' || tab === 'health' || tab === 'backups') && (
            <OperatorTools
              key={tab}
              tab={tab}
              targets={baseline.backups ?? operatorDefaults.backups}
            />
          )}

          {tab === 'general' && (
            <>
              <div className="pref-identity">
                {g.logo ? (
                  <img src={g.logo} alt="Logo preview" />
                ) : (
                  <div className="pref-icon">
                    <Building2 />
                  </div>
                )}
                <div>
                  <b>{g.name || 'Platform name'}</b>
                  <small>Logo and browser icon · PNG, JPEG or WebP up to 2 MB</small>
                </div>
                <label className="btn pref-file">
                  <ImagePlus />
                  Upload logo
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(ev) => {
                      const file = ev.target.files?.[0];
                      ev.target.value = '';
                      if (file) {
                        wait(true);
                        void imageData(file)
                          .then((logo) => {
                            change('general', { logo });
                          })
                          .catch(() => {
                            fail('Choose a valid PNG, JPEG or WebP image under 2 MB.');
                          })
                          .finally(() => {
                            wait(false);
                          });
                      }
                    }}
                  />
                </label>
                {g.logo && (
                  <button
                    className="link"
                    onClick={() => {
                      change('general', { logo: '' });
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
              {grid(
                <>
                  {input(
                    'Platform name',
                    g.name,
                    (name) => {
                      change('general', { name });
                    },
                    48,
                  )}
                  {input('Company name', g.legalName, (legalName) => {
                    change('general', { legalName });
                  })}
                  {input(
                    'Company registration',
                    g.registration,
                    (registration) => {
                      change('general', { registration });
                    },
                    48,
                  )}
                  <label>
                    Activity time zone
                    <select
                      value={g.zone}
                      onChange={(ev) => {
                        change('general', { zone: ev.target.value as typeof g.zone });
                      }}
                    >
                      {Object.entries(zoneLabels).map(([zone, label]) => (
                        <option key={zone} value={zone}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {input(
                    'Support email',
                    g.supportEmail,
                    (supportEmail) => {
                      change('general', { supportEmail });
                    },
                    160,
                  )}
                  {input(
                    'Support phone',
                    g.phone,
                    (phone) => {
                      change('general', { phone });
                    },
                    40,
                  )}
                  {input(
                    'Business address',
                    g.address,
                    (address) => {
                      change('general', { address });
                    },
                    250,
                    true,
                  )}
                </>,
              )}
              <small>
                Activity times use this zone. Subscription dates follow the accounting edition.
              </small>
            </>
          )}
          {tab === 'subscriptions' && (
            <>
              <Toggle
                label="Start with a free trial"
                description="Preselect a trial when you create a business."
                value={s.trial}
                change={(trial) => {
                  change('subscriptions', { trial });
                }}
              />
              {grid(
                <>
                  <label>
                    Default billing cycle
                    <select
                      value={s.cycle}
                      onChange={(ev) => {
                        change('subscriptions', {
                          cycle: ev.target.value === 'Monthly' ? 'Monthly' : 'Yearly',
                        });
                      }}
                    >
                      <option>Monthly</option>
                      <option>Yearly</option>
                    </select>
                  </label>
                  {numeric(
                    'Trial length (days)',
                    s.trialDays,
                    (trialDays) => {
                      change('subscriptions', { trialDays });
                    },
                    1,
                    90,
                  )}
                  {numeric(
                    'Renewal warning (days)',
                    s.reminderDays,
                    (reminderDays) => {
                      change('subscriptions', { reminderDays });
                    },
                    1,
                    90,
                  )}
                  {numeric(
                    'Paid term grace period (days)',
                    s.graceDays,
                    (graceDays) => {
                      change('subscriptions', { graceDays });
                    },
                    0,
                    30,
                  )}
                </>,
              )}
              <div className="hint">
                New paid terms and renewals keep access for {s.graceDays || 0} extra days before
                becoming read-only. Trials end on their expiry date. Suspension and reactivation
                remain manual.
              </div>
              <button
                className="link"
                onClick={() => {
                  go('Plans & pricing');
                }}
              >
                Edit plan prices and limits <ArrowUpRight />
              </button>
            </>
          )}
          {tab === 'notifications' && (
            <>
              <p>
                In-app alerts refresh when you open the bell. These switches do not change account
                access or send emails.
              </p>
              {(
                [
                  ['renewals', 'Renewals due', 'Subscriptions approaching expiry.'],
                  ['unpaid', 'Unpaid balances', 'Started terms with outstanding balances.'],
                  ['newBusinesses', 'New registrations', 'Businesses opened today.'],
                  ['mailIssues', 'Email issues', 'Declined or uncertain delivery attempts.'],
                  ['support', 'Support requests', 'Open customer support tickets.'],
                  [
                    'capacity',
                    'Capacity alerts',
                    'Staff, branches and BSP files, including reservations.',
                  ],
                ] as const
              ).map(([key, label, description]) => (
                <Toggle
                  key={key}
                  label={label}
                  description={description}
                  value={n[key]}
                  change={(v) => {
                    change('notifications', { [key]: v });
                  }}
                />
              ))}
              {grid(
                <>
                  {numeric(
                    'Warning threshold (%)',
                    n.warning,
                    (warning) => {
                      change('notifications', { warning });
                    },
                    1,
                    99,
                  )}
                  {numeric(
                    'Critical threshold (%)',
                    n.critical,
                    (critical) => {
                      change('notifications', { critical });
                    },
                    2,
                    100,
                  )}
                </>,
              )}
              <small>Thresholds also apply to Usage &amp; storage.</small>
            </>
          )}
          {tab === 'email' && (
            <>
              <div className="pref-identity">
                <div className="pref-icon">
                  <Mail />
                </div>
                <div>
                  <b>{native ? 'Supabase Auth' : (data.delivery?.mode ?? 'Unavailable')}</b>
                  <small>
                    {native
                      ? 'Team addresses only · Links open on this computer'
                      : 'Delivery follows the installed profile'}
                  </small>
                </div>
                {native && (
                  <button className="btn" onClick={() => void check()}>
                    <Send />
                    Check provider
                  </button>
                )}
              </div>
              {diagnosis && (
                <p role="status" className="hint">
                  {diagnosis}
                </p>
              )}
              {native && (
                <p>
                  Supabase manages the sender and secure email templates. The check verifies the
                  connection without sending email. To test delivery, select a linked test account
                  and confirm a real password reset in Security.
                </p>
              )}
              {native && baseline.email.recovery && (
                <button
                  className="link"
                  onClick={() => {
                    go('Security');
                  }}
                >
                  Choose an account in Security <ArrowUpRight />
                </button>
              )}
              <Toggle
                label="Invite on creation"
                description="When off, use Invite admin on the business profile after setup."
                value={e.autoInvite}
                change={(autoInvite) => {
                  change('email', { autoInvite });
                }}
              />
              {native && (
                <Toggle
                  label="Allow recovery emails"
                  description="Allow Super Admin to request a reset for a verified, linked owner."
                  value={e.recovery}
                  change={(recovery) => {
                    change('email', { recovery });
                  }}
                />
              )}
              <h3>Follow-up templates</h3>
              <p>
                Copy these messages from a business profile. Use{' '}
                <code>{'{platform}, {signIn}, {support}'}</code>. Activation links and passwords
                stay private.
              </p>
              {input(
                'Invitation follow-up',
                e.welcome,
                (welcome) => {
                  change('email', { welcome });
                },
                420,
                true,
              )}
              {input(
                'Password reset follow-up',
                e.resetNote,
                (resetNote) => {
                  change('email', { resetNote });
                },
                420,
                true,
              )}
              <p className="hint">{renderNote(e.welcome, prefs, data.delivery?.signIn)}</p>
              <DeliveryLog version={version ?? 0} zone={baseline.general.zone} />
            </>
          )}
          {tab === 'billing' && (
            <>
              <h3>Accepted payment methods</h3>
              <div className="pref-methods">
                {platformDefaults.billing.methods.map((m) => (
                  <label key={m}>
                    <input
                      type="checkbox"
                      checked={b.methods.includes(m)}
                      onChange={(ev) => {
                        change('billing', {
                          methods: ev.target.checked
                            ? [...b.methods, m]
                            : b.methods.filter((value) => value !== m),
                        });
                      }}
                    />
                    {m}
                  </label>
                ))}
              </div>
              <p>These methods appear when recording payments. No payment gateway is connected.</p>
              {grid(
                <>
                  {input(
                    'Statement prefix',
                    b.prefix,
                    (prefix) => {
                      change('billing', { prefix: prefix.toUpperCase() });
                    },
                    12,
                  )}
                  {input(
                    'Bank name',
                    b.bank,
                    (bank) => {
                      change('billing', { bank });
                    },
                    80,
                  )}
                  {input(
                    'Account holder',
                    b.holder,
                    (holder) => {
                      change('billing', { holder });
                    },
                    100,
                  )}
                  {input(
                    'Account number',
                    b.account,
                    (account) => {
                      change('billing', { account });
                    },
                    40,
                  )}
                  {input(
                    'Payment instructions',
                    b.instructions,
                    (instructions) => {
                      change('billing', { instructions });
                    },
                    350,
                    true,
                  )}
                </>,
              )}
              <div className="hint">
                Preview · {b.prefix}-AGENCY-20260101
                <br />
                Payment statements use the company name and logo from General. Bank details appear
                only when Bank transfer is selected. These documents do not post to the ledger.
              </div>
            </>
          )}
          {tab === 'history' && (
            <div className="pref-log">
              {data.revisions?.map((r) => (
                <div key={r.version}>
                  <span>
                    <b>
                      Version {r.version} · {r.actor ?? 'Super Admin'}
                    </b>
                    <small>
                      {new Date(r.at).toLocaleString('en-GB', { timeZone: baseline.general.zone })}
                    </small>
                    <p>{r.reason}</p>
                  </span>
                  {r.version === data.settingsVersion ? (
                    <span className="badge Active">Current</span>
                  ) : (
                    <button
                      className="btn"
                      onClick={() => {
                        restore(r.preferences, 'version ' + String(r.version));
                      }}
                    >
                      <RotateCcw />
                      Restore
                    </button>
                  )}
                </div>
              ))}
              {!data.revisions?.length && <p>No settings changes recorded.</p>}
              <div>
                <span>
                  <b>Original defaults</b>
                  <small>Restoring creates a draft. Review the values before saving.</small>
                </span>
                <button
                  className="btn"
                  onClick={() => {
                    restore(platformDefaults, 'original defaults');
                  }}
                >
                  <RotateCcw />
                  Restore defaults
                </button>
              </div>
            </div>
          )}
        </fieldset>
        {(!standalone || dirty) && (
          <div className="pref-footer">
            {error && <p role="alert">{error}</p>}
            {dirty && (
              <label>
                Reason for change
                <input
                  maxLength={200}
                  value={reason}
                  disabled={busy}
                  placeholder="What are you changing and why?"
                  onChange={(event) => {
                    why(event.target.value);
                  }}
                />
              </label>
            )}
            <div>
              <small>
                {!dirty && <Check size={15} />}{' '}
                {dirty ? 'Applies across this installation' : 'No pending changes'}
              </small>
              <button className="btn" disabled={busy || !dirty} onClick={discard}>
                Discard
              </button>
              <button className="btn primary" disabled={busy || !dirty} onClick={() => void save()}>
                <Save />
                Save changes
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export function Alerts({
  data,
  checks,
  go,
  close,
}: {
  data: Overview;
  checks?: { health: number; backups: number } | null;
  go: (tab: string, filter?: string) => void;
  close: () => void;
}) {
  const [summary, show] = useState(data.summary);
  const [error, fail] = useState('');
  const [busy, wait] = useState(true);
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = panel.current;
    el?.showModal();
    let active = true;
    void control<Overview>({
      action: 'overview',
      query: { view: 'overview', filter: 'All', page: 1, search: '' },
    })
      .then((res) => {
        if (active) show(res.summary);
      })
      .catch((ex: unknown) => {
        if (active) fail(problem(ex));
      })
      .finally(() => {
        if (active) wait(false);
      });
    return () => {
      active = false;
      el?.close();
    };
  }, []);
  const n = data.preferences?.notifications ?? platformDefaults.notifications;
  const items = [
    ['renewals', 'Renewals due', summary?.expiring, 'Subscriptions', 'Expiring'],
    ['capacity', 'Capacity alerts', summary?.alerts, 'Usage & storage', 'Capacity alerts'],
    ['unpaid', 'Unpaid balances', summary?.unpaid, 'Payments', 'Unpaid'],
    ['newBusinesses', 'New registrations today', summary?.todayCount, 'Businesses', 'New today'],
    ['mailIssues', 'Email issues', summary?.mailIssues, 'Security', 'Mail issues'],
    ['support', 'Open support tickets', summary?.openTickets, 'Support', 'All'],
  ] as const;
  return (
    <dialog
      ref={panel}
      aria-label="Notifications"
      className="pref-alerts"
      onCancel={close}
      onClick={(event) => {
        if (event.target === panel.current) close();
      }}
    >
      <section>
        <header>
          <h2>Notifications</h2>
          <button className="link" onClick={close}>
            Close
          </button>
        </header>
        {data.delivery?.mode === 'supabase' &&
          (['health', 'backups'] as const).map((key) => (
            <button
              key={key}
              onClick={() => {
                close();
                go('Settings', key);
              }}
            >
              <span>{key === 'health' ? 'Service alerts' : 'Backup alerts'}</span>
              <b className={'badge ' + (checks === null || checks?.[key] ? 'Scheduled' : 'Active')}>
                {checks === null ? 'Unavailable' : (checks?.[key] ?? 'Checking…')}
              </b>
              <ArrowUpRight />
            </button>
          ))}
        {error ? (
          <p role="alert">{error}</p>
        ) : busy ? (
          <p>Checking notifications…</p>
        ) : items.some(([key]) => n[key]) ? (
          items.map(
            ([key, label, count, tab, filter]) =>
              n[key] && (
                <button
                  key={key}
                  disabled={count === undefined}
                  onClick={() => {
                    close();
                    go(tab, filter);
                  }}
                >
                  <span>{label}</span>
                  <b className={'badge ' + (count ? 'Scheduled' : 'Active')}>{count ?? '—'}</b>
                  <ArrowUpRight />
                </button>
              ),
          )
        ) : (
          <p>All categories are off. Choose alerts in Settings.</p>
        )}
      </section>
    </dialog>
  );
}
