import { useEffect, useState } from 'react';
import type { Subscriber, SubscriptionOverview } from '@erp/contracts';
import { Clock3, CloudUpload, Users } from 'lucide-react';
import { control, problem } from './control';
import { labels, bytesPerMiB, fileLimitInputGB, parseFileLimitMiB } from './utils';
import { bytes } from './operations';

export type StaffMember = NonNullable<SubscriptionOverview['staffPage']>['members'][number];

export function CapacityReview({
  business: b,
  seats,
  branches,
  quota,
  uploadsPaused,
  staffPaused,
}: {
  business: Subscriber;
  seats: string;
  branches: string;
  quota: string;
  uploadsPaused: boolean;
  staffPaused: boolean;
}) {
  const u = b.usage;
  if (!u) return <p role="alert">Refresh to load current usage.</p>;
  let storage: number | null;
  try {
    storage = parseFileLimitMiB(quota);
  } catch (e) {
    return <p role="alert">{problem(e)}</p>;
  }
  const limitLabel = (v: number | null | undefined) =>
    v === null || v === undefined ? 'No file limit' : fileLimitInputGB(v) + ' GB';
  const changes = [
    [String(b.seats), seats, 'Staff'],
    [String(b.branches), branches, 'Branches'],
    [limitLabel(b.storageMiB), limitLabel(storage), 'BSP storage'],
    [u.uploadsPaused ? 'Paused' : 'Enabled', uploadsPaused ? 'Paused' : 'Enabled', 'Uploads'],
    [u.staffPaused ? 'Paused' : 'Enabled', staffPaused ? 'Paused' : 'Enabled', 'Staff access'],
  ];
  const remaining = storage === null ? null : storage * bytesPerMiB - u.fileBytes - u.reservedBytes;
  const below =
    parseInt(seats, 10) < u.staff ||
    parseInt(branches, 10) < u.branches ||
    (remaining !== null && remaining < 0);
  return (
    <div className="capacity-preview" aria-live="polite">
      <strong>After saving</strong>
      {changes.map(([before, after, name]) =>
        before === after ? null : (
          <div key={name}>
            {name}
            <b>
              {before} → {after}
            </b>
          </div>
        ),
      )}
      {below ? (
        <p role="alert">
          Limits must cover active staff, branches, stored files and pending uploads.
        </p>
      ) : (
        <small>
          {remaining === null ? 'No file limit' : bytes(remaining) + ' available'} · Price and
          subscription dates stay the same.
        </small>
      )}
    </div>
  );
}

export function AccessSwitches({
  uploads,
  staff,
  setUploads,
  setStaff,
}: {
  uploads: boolean;
  staff: boolean;
  setUploads: (value: boolean) => void;
  setStaff: (value: boolean) => void;
}) {
  return (
    <div className="access-switches">
      <label>
        <CloudUpload />
        <span>
          Pause uploads<small>Stops new BSP files. Existing transfers can finish.</small>
        </span>
        <input
          type="checkbox"
          checked={uploads}
          onChange={(e) => {
            setUploads(e.target.checked);
          }}
        />
      </label>
      <label>
        <Users />
        <span>
          Pause staff access
          <small>
            Blocks agency staff on their next request. The linked owner keeps access. Seats stay
            assigned.
          </small>
        </span>
        <input
          type="checkbox"
          checked={staff}
          onChange={(e) => {
            setStaff(e.target.checked);
          }}
        />
      </label>
    </div>
  );
}

export function AgencyLog({
  business,
  staff,
  select,
}: {
  business: Subscriber;
  staff: boolean;
  select: (member: StaffMember) => void;
}) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<SubscriptionOverview>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        void control<SubscriptionOverview>({
          action: 'overview',
          query: {
            page,
            search: search.trim(),
            target: business.id,
            filter: 'All',
            view: staff ? 'capacityStaff' : 'capacityHistory',
          },
        })
          .then((data) => {
            if (!current) return;
            if (!data.summary || (staff && !data.staffPage))
              throw Error('Refresh the business to try again.');
            setResult(data);
          })
          .catch((e: unknown) => {
            if (current) setError(problem(e));
          });
      },
      search ? 220 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [business.id, page, search, staff]);
  function reset(p: number) {
    setPage(p);
    setError('');
    setResult(undefined);
  }
  const count = staff ? result?.staffPage?.total : result?.summary?.events;
  return (
    <>
      {staff && (
        <>
          <p>
            Individual holds stay in effect after an agency-wide pause ends. The linked owner is
            excluded.
          </p>
          {business.usage?.staffPaused && (
            <p className="hint">All staff access is currently paused for this agency.</p>
          )}
          <input
            aria-label="Search staff"
            placeholder="Search staff"
            maxLength={100}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              reset(1);
            }}
          />
        </>
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <small role="status">Loading…</small>
      ) : (
        <>
          {!count && (
            <p className="hint">
              {staff
                ? search
                  ? 'No matching staff.'
                  : 'No other active staff in this agency.'
                : 'No changes recorded.'}
            </p>
          )}
          {staff
            ? result.staffPage?.members.map((m) => (
                <div key={m.id} className="staff-entry">
                  <span>
                    <b>{m.name}</b>
                    <small>
                      Staff ID ending {m.id.slice(-8)} ·{' '}
                      {m.paused ? 'Individual hold' : 'No individual hold'}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      select(m);
                    }}
                  >
                    {m.paused ? 'Resume access' : 'Pause access'}
                  </button>
                </div>
              ))
            : result.events
                .filter((event) => event.target === business.id)
                .map((event) => (
                  <article key={event.id} className="capacity-event">
                    <strong>{labels[event.action] ?? event.action}</strong>
                    <small>
                      <Clock3 size={13} />{' '}
                      {new Date(event.at).toLocaleString('en-GB', {
                        timeZone: result.preferences?.general.zone ?? 'Asia/Kuala_Lumpur',
                        timeZoneName: 'short',
                      })}{' '}
                      · {event.actor ?? 'Operator'}
                    </small>
                    <p>{event.detail}</p>
                  </article>
                ))}
          {((count ?? 0) > 20 || page > 1) && (
            <div className="pager">
              <button
                className="btn"
                type="button"
                disabled={page === 1}
                onClick={() => {
                  reset(page - 1);
                }}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                className="btn"
                type="button"
                disabled={page * 20 >= (count ?? 0)}
                onClick={() => {
                  reset(page + 1);
                }}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
