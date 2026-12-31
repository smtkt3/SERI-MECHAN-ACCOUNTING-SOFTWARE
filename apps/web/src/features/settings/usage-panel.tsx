import { useEffect, useState } from 'react';
import type { WorkspaceUsage } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Panel, Failure } from '@/shared/ui';
import { Button } from '@erp/ui/button';

const size = (bytes: number) =>
  bytes < 1024
    ? String(bytes) + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KiB'
      : (bytes / 1048576).toFixed(2) + ' MiB';
export function UsagePanel() {
  const { company, profile } = useCompany();
  const [open, show] = useState(false);
  const usage = useCompanyQuery<WorkspaceUsage>('workspace/usage', {}, open);
  const data = usage.data;
  const key = 'usage-targets/v1/' + company.id + '/' + profile.id;
  const [limits, set] = useState<string[]>([]);
  useEffect(() => {
    try {
      set((localStorage.getItem(key) ?? '').split('|').slice(0, 4));
    } catch {
      set([]);
    }
  }, [key]);
  const [temporary, warn] = useState(false);
  const measures = data
    ? ([
        ['Core database records', data.rowBytes, size(data.rowBytes), 1048576],
        [
          'BSP files and reservations',
          data.fileBytes + data.reservedBytes,
          size(data.fileBytes + data.reservedBytes),
          1048576,
        ],
        ['Active staff', data.staff, String(data.staff), 1],
        ['Active branches', data.branches, String(data.branches), 1],
      ] as const)
    : [];
  return (
    <Panel title="Usage & storage">
      <div className="panel-body stack">
        <div>
          <Button
            variant="outline"
            onClick={() => {
              show(!open);
            }}
            aria-expanded={open}
          >
            {open ? 'Hide usage' : 'Check company usage'}
          </Button>
          {open && (
            <Button
              variant="ghost"
              disabled={usage.isFetching}
              onClick={() => void usage.refetch()}
            >
              Refresh
            </Button>
          )}
        </div>
        {open && (
          <>
            {' '}
            {usage.isError ? (
              <Failure error={usage.error} />
            ) : !data ? (
              <p>Measuring company records…</p>
            ) : (
              <>
                <div className="summary-grid">
                  {measures.map(([title, value, display, scale], i) => {
                    const n = parseInt(limits[i] ?? '', 10);
                    const percent = n > 0 ? Math.floor((value * 100) / (n * scale)) : undefined;
                    return (
                      <div className="summary-cell stack" key={title}>
                        <strong>{title}</strong>
                        <span>{display}</span>
                        {percent !== undefined && (
                          <>
                            <progress max={100} value={Math.min(percent, 100)} aria-label={title} />
                            <span role="status" className={percent >= 90 ? 'field-error' : 'muted'}>
                              {percent}% ·{' '}
                              {percent >= 95
                                ? 'Critical'
                                : percent >= 90
                                  ? 'Increase capacity'
                                  : percent >= 75
                                    ? 'Plan for growth'
                                    : 'Within target'}
                            </span>
                          </>
                        )}
                        <label>
                          Alert target{scale === 1 ? '' : ' (MiB)'}
                          <input
                            inputMode="numeric"
                            placeholder="Unset"
                            value={limits[i] ?? ''}
                            onChange={(e) => {
                              const v = e.target.value;
                              if (!/^[1-9][0-9]{0,7}$|^$/.test(v)) return;
                              const next = [...limits];
                              next[i] = v;
                              set(next);
                              try {
                                localStorage.setItem(key, next.join('|'));
                              } catch {
                                warn(true);
                              }
                            }}
                          />
                        </label>
                      </div>
                    );
                  })}
                </div>
                <p>
                  {data.tickets} ticketing journals · {data.journals} total journals · {data.files}{' '}
                  BSP files · {size(data.reservedBytes)} reserved
                </p>
                <small>
                  Estimated row size covers company members, branches, journals and lines. Indexes
                  and backups are excluded. Alert targets are personal planning values on this
                  browser. Subscription limits are managed by Super Admin.
                </small>
                {temporary && (
                  <small>Browser storage unavailable. Targets apply to this view only.</small>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
