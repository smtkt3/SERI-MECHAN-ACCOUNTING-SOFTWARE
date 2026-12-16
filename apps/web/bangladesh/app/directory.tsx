'use client';
import { useEffect, useRef, useState } from 'react';
import { Pencil, Plus, Search, ShieldCheck, X } from 'lucide-react';
import type { DirectoryRow, routeChoices } from './backend';
import { type Kind, singular, taka } from './edition';
import { factor, verify, submitRecord } from './actions';
interface Props {
  generation: string;
  kind: Kind;
  rows: DirectoryRow[];
  choices?: Awaited<ReturnType<typeof routeChoices>>;
  verified: boolean;
  canEdit: boolean;
  search: string;
  paged: boolean;
}
export function Directory(props: Props) {
  const { kind, search, paged, canEdit } = props;
  const party = kind === 'agent' || kind === 'direct';
  const [editor, setEditor] = useState<DirectoryRow | 'new'>();
  const records = party ? props.rows : props.rows.slice(0, 50);
  const next = !party && props.rows.length > 50 && records.at(-1)?.code;
  const base = '/?view=' + kind + '&q=' + encodeURIComponent(search);
  return (
    <>
      <section className="panel table">
        <div className="subhead">
          <form className="tools">
            <input type="hidden" name="view" value={kind} />
            <input
              name="q"
              aria-label="Search by code or name"
              defaultValue={search}
              placeholder="Search by code or name"
              maxLength={80}
            />
            <button>
              <Search size={16} /> Search
            </button>
            {search && <a href={'/?view=' + kind}>Clear</a>}
          </form>
          {canEdit && (
            <button
              className="primary"
              onClick={() => {
                setEditor('new');
              }}
            >
              <Plus size={17} />
              Add {singular[kind]}
            </button>
          )}
        </div>
        <div className="overflow">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>
                  {party
                    ? 'Phone'
                    : kind === 'sector'
                      ? 'Flight type'
                      : kind === 'hotel'
                        ? 'Phone'
                        : kind === 'carrier'
                          ? 'Full name'
                          : 'Sector'}
                </th>
                {party && <th>Outstanding</th>}
                <th>Status</th>
                {canEdit && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {records.map((row) => (
                <tr key={row.id}>
                  <td>{row.code}</td>
                  <td>{row.name}</td>
                  <td>
                    {('phone' in row
                      ? row.phone
                      : (row.details.flightType ??
                        row.details.fullName ??
                        row.details.phone ??
                        row.sector)) ?? '—'}
                  </td>
                  {'outstanding' in row && <td>{taka(row.outstanding)}</td>}
                  <td>{row.active ? 'Active' : 'Inactive'}</td>
                  {canEdit && (
                    <td>
                      <button
                        aria-label={'Edit ' + row.name}
                        onClick={() => {
                          setEditor(row);
                        }}
                      >
                        <Pencil size={15} /> Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!records.length && (
          <div className="empty">
            <Search size={23} />
            {search ? 'No matches' : 'No records yet'}
          </div>
        )}
      </section>
      <div className="tools">
        {paged && <a href={base}>First page</a>}
        {next && <a href={base + '&after=' + encodeURIComponent(next)}>Next page</a>}
      </div>
      {editor && (
        <Editor
          {...props}
          row={editor === 'new' ? undefined : editor}
          close={() => {
            setEditor(undefined);
          }}
        />
      )}
    </>
  );
}

function Editor({
  kind,
  generation,
  verified,
  choices,
  row,
  close,
}: Props & { row?: DirectoryRow; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ready, setReady] = useState(verified);
  const [auth, setAuth] = useState<{ factorId: string; secret: string }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [operationId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const party = kind === 'agent' || kind === 'direct';
  const account = row && 'termsDays' in row ? row : undefined;
  const entry = row && 'details' in row ? row : undefined;
  const details = entry?.details;
  const label = singular[kind];
  async function submit(form: FormData) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const field = (key: string) => {
        const value = form.get(key);
        return typeof value === 'string' ? value.trim() : '';
      };
      if (!ready) {
        if (!auth) {
          const option = await factor(generation);
          if (option) setAuth(option);
          else setError('Could not start verification. Please sign in again.');
        } else if (await verify(generation, auth.factorId, field('otp'))) {
          setReady(true);
          setAuth(undefined);
        } else setError('Check the six-digit code and try again.');
        return;
      }
      const extra: Record<string, string | undefined> = {};
      for (const key of [
        'fullName',
        'flightType',
        'carrierId',
        'sectorId',
        'sellPrice',
        'phone',
        'email',
        'fax',
        'address',
        'website',
      ]) {
        if (form.has(key)) extra[key] = field(key) || undefined;
      }
      const input = {
        operationId,
        kind,
        name: field('name'),
        ...(row ? { code: row.code } : kind === 'carrier' ? { code: field('code') } : {}),
        ...(party
          ? {
              phone: field('phone') || undefined,
              termsDays: form.get('terms') ? Number(field('terms')) : 0,
              creditLimit: field('credit') || null,
            }
          : {
              active: form.get('active') === 'on',
              details: { ...details, ...extra },
              ...(entry && { expectedVersion: entry.version }),
              ...(kind === 'route' && {
                sector: choices?.sectors.find((item) => item.id === field('sectorId'))?.name,
              }),
            }),
      };
      const issue = await submitRecord(generation, { id: row?.id, input });
      if (issue) setError(issue);
      else {
        window.location.assign(
          '/?view=' + kind + '&q=' + encodeURIComponent(input.name.slice(0, 80)),
        );
        return;
      }
    } catch {
      setError('The request could not be confirmed. Check your session and refresh the list.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby="editor-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="line">
        <h2 id="editor-title">
          {row ? 'Edit' : 'Add'} {label}
        </h2>
        <button className="plain" disabled={busy} onClick={close} aria-label="Close">
          <X size={19} />
        </button>
      </div>
      <form
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
      >
        <div className="fields">
          {(row !== undefined || kind === 'carrier') && (
            <label>
              Code
              <input
                name="code"
                required
                defaultValue={row?.code}
                maxLength={40}
                readOnly={!!row}
              />
            </label>
          )}
          <label>
            Name
            <input
              name="name"
              required
              autoComplete="off"
              defaultValue={row?.name}
              maxLength={party ? 140 : 80}
            />
          </label>
          {party && (
            <>
              <label>
                Phone
                <input
                  type="tel"
                  name="phone"
                  maxLength={35}
                  defaultValue={account?.phone ?? ''}
                  placeholder="+880"
                />
              </label>
              <label>
                Terms in days
                <input
                  type="number"
                  name="terms"
                  min={0}
                  max={365}
                  required
                  defaultValue={account?.termsDays ?? 0}
                />
              </label>
              <label>
                Credit limit · BDT
                <input
                  inputMode="decimal"
                  name="credit"
                  defaultValue={account?.creditLimit ?? ''}
                  placeholder="No limit set"
                />
              </label>
            </>
          )}
          {kind === 'carrier' && (
            <label>
              Full name
              <input name="fullName" defaultValue={details?.fullName} maxLength={140} />
            </label>
          )}
          {kind === 'sector' && (
            <label>
              Flight type
              <select name="flightType" defaultValue={details?.flightType ?? ''} required>
                <option value="">Choose type</option>
                <option value="domestic">Domestic</option>
                <option value="international">International</option>
              </select>
            </label>
          )}
          {kind === 'hotel' &&
            (['phone', 'email', 'website', 'fax', 'address'] as const).map((k) => (
              <label key={k}>
                {k[0]?.toUpperCase()}
                {k.slice(1)}
                <input
                  name={k}
                  type={
                    k === 'email'
                      ? 'email'
                      : k === 'website'
                        ? 'url'
                        : k === 'phone'
                          ? 'tel'
                          : 'text'
                  }
                  defaultValue={details?.[k]}
                />
              </label>
            ))}
          {choices && (
            <>
              <label>
                Sector
                <select name="sectorId" defaultValue={details?.sectorId ?? ''} required>
                  <option value="">Choose sector</option>
                  {choices.sectors.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Airline
                <select name="carrierId" defaultValue={details?.carrierId ?? ''} required>
                  <option value="">Choose airline</option>
                  {choices.carriers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.code} · {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sell price · BDT
                <input name="sellPrice" defaultValue={details?.sellPrice} inputMode="decimal" />
              </label>
              {(!choices.sectors.length || !choices.carriers.length) && (
                <p>Add an active sector and airline before creating a route.</p>
              )}
            </>
          )}
          {!party && (
            <label className="check">
              <input type="checkbox" name="active" defaultChecked={row?.active ?? true} />
              Active
            </label>
          )}
        </div>
        {!ready && auth && (
          <div className="verify">
            {auth.secret && (
              <>
                <p>
                  Enter this setup key in your authenticator app for the local Bangladesh account.
                </p>
                <code>{auth.secret}</code>
              </>
            )}
            <label>
              Authenticator code
              <input
                name="otp"
                pattern="[0-9]{6}"
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
              />
            </label>
          </div>
        )}
        {error && (
          <div className="issue" role="alert">
            {error}
          </div>
        )}
        <div className="tools">
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? (
              'Please wait…'
            ) : ready ? (
              'Save ' + label
            ) : (
              <>
                <ShieldCheck size={16} />
                {auth ? 'Confirm code' : 'Verify to save'}
              </>
            )}
          </button>
        </div>
      </form>
    </dialog>
  );
}
