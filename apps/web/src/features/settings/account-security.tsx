'use client';
import { useState, type SubmitEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@erp/ui/button';
import { session } from '@/shared/api';
import { useCompany } from '@/entities/company-session';
import { Failure, Panel } from '@/shared/ui';
import './account-security.css';

interface Visit {
  at: number;
  device: string;
  current?: boolean;
}
interface Access {
  devices: Visit[];
  history: Visit[];
  distributed: boolean;
}
export function AccountSecurity() {
  const { generation } = useCompany();
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState(''),
    [confirm, setConfirm] = useState(false);
  const activity = useQuery({
    queryKey: ['security', generation],
    queryFn: () => session<Access>(generation, { action: 'securityOverview' }),
    retry: false,
    staleTime: 0,
  });

  async function change(form?: HTMLFormElement) {
    if (pending) return;
    const data = form && new FormData(form);
    if (data && data.get('password') !== data.get('confirm')) {
      setMessage('The new passwords do not match.');
      return;
    }
    setPending(true);
    setMessage('');
    try {
      const result = await session<{
        error?: string;
        signedOut?: boolean;
        revocationPending?: boolean;
      }>(
        generation,
        data
          ? {
              action: 'changeMyPassword',
              current: data.get('current'),
              password: data.get('password'),
            }
          : { action: 'logoutEverywhere' },
      );
      if (!result.signedOut) {
        setMessage(result.error ?? 'The change could not be confirmed.');
        return;
      }
      form?.reset();
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel('erp-session');
        channel.postMessage('changed');
        channel.close();
      }
      location.replace(
        '/sign-in?security=' + (result.revocationPending ? 'check' : data ? 'changed' : 'ended'),
      );
    } catch {
      setMessage('The request could not be confirmed. Check your connection and sign in again.');
    } finally {
      setPending(false);
    }
  }
  function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    void change(e.currentTarget);
  }
  return (
    <>
      <Panel title="Change password">
        <form method="post" className="panel-body stack" onSubmit={submit}>
          <div className="account-secret-grid">
            <label>
              Current password
              <input
                type="password"
                name="current"
                autoComplete="current-password"
                required
                maxLength={1000}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                name="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
              />
            </label>
            <label>
              Confirm new password
              <input
                type="password"
                name="confirm"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
              />
            </label>
          </div>
          <div className="actions">
            <Button disabled={pending} type="submit">
              Change password
            </Button>
            <small>
              Use at least 12 characters. Changing your password signs you out on all devices.
            </small>
          </div>
        </form>
      </Panel>
      <Panel title="Devices and sign-in history">
        <div className="panel-body stack">
          {activity.error && <Failure error={activity.error} />}
          {activity.isPending && <p>Loading your sessions…</p>}
          {activity.data && (
            <>
              <div className="account-device-grid">
                <div>
                  <strong>Active sessions</strong>
                  {activity.data.distributed ? (
                    <p>Device details are unavailable on this server.</p>
                  ) : (
                    activity.data.devices.map((d, i) => (
                      <div className="account-device" key={i}>
                        <span>
                          {d.device}
                          {d.current && ' · This device'}
                        </span>
                        <time>{new Date(d.at).toLocaleString()}</time>
                      </div>
                    ))
                  )}
                </div>
                <div>
                  <strong>Recent successful sign-ins</strong>
                  {activity.data.history.map((d, i) => (
                    <div className="account-device" key={i}>
                      <span>{d.device}</span>
                      <time>{new Date(d.at).toLocaleString()}</time>
                    </div>
                  ))}
                  <small>
                    Last 12 sign-ins since this server started. Times are local to your device.
                  </small>
                </div>
              </div>
              <div className="actions">
                {confirm ? (
                  <>
                    <span>End all sessions, including this one?</span>
                    <Button disabled={pending} onClick={() => void change()}>
                      Sign out everywhere
                    </Button>
                    <Button
                      disabled={pending}
                      variant="outline"
                      onClick={() => {
                        setConfirm(false);
                      }}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    disabled={pending}
                    variant="outline"
                    onClick={() => {
                      setConfirm(true);
                    }}
                  >
                    Sign out all devices
                  </Button>
                )}
                <Button
                  disabled={activity.isFetching}
                  variant="outline"
                  onClick={() => void activity.refetch()}
                >
                  Refresh
                </Button>
              </div>
            </>
          )}
          {message && <p role="alert">{message}</p>}
        </div>
      </Panel>
    </>
  );
}
