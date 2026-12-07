'use client';

import WorkspaceLink from '@/shared/workspace-link';
import type { SabreEnsQueue } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { eventTime } from '@/shared/format';
import { Notice, Panel } from '@/shared/ui';
import { ticketPath } from './ticketing-data';

export function SabreReceiptInbox({
  base,
  diagnostics = false,
}: {
  base: string;
  diagnostics?: boolean;
}) {
  const { timezone } = useCompany();
  const { data } = useCompanyQuery<SabreEnsQueue>(
    ticketPath + '/sabre/ens/status',
    {},
    true,
    (queue) => (queue?.enabled ? 2500 : false),
    undefined,
    (data) => (data?.enabled === false ? 15_000 : 0),
  );
  if (!diagnostics && (!data?.enabled || !data.items.length)) return null;
  if (!data) return null;

  return (
    <Panel title={diagnostics ? 'Sabre PCC notifications' : 'New Sabre sales to review'}>
      <div className="panel-body stack">
        {diagnostics &&
          (data.enabled ? (
            <p>
              {data.lastReceivedAt
                ? 'Last received ' + eventTime(data.lastReceivedAt, timezone)
                : 'Waiting for the first ENS delivery'}{' '}
              · {data.pending} pending · {data.failed} failed
            </p>
          ) : (
            <Notice title="Sabre ENS is unconfigured" />
          ))}
        {data.enabled && data.items.length > 0 && (
          <>
            <p role="status">
              {data.items.length} verified {data.items.length === 1 ? 'booking' : 'bookings'} ready
              for receipt review
            </p>
            <div className="table-region">
              <table>
                <thead>
                  <tr>
                    <th scope="col">PNR</th>
                    <th scope="col">Customer type</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map(({ observationId, reference, customer }) => (
                    <tr key={observationId}>
                      <td className="mono">{reference}</td>
                      <td>
                        {customer
                          ? customer.kind === 'agent'
                            ? 'Agent'
                            : 'Cash customer'
                          : 'Needs review'}
                      </td>
                      <td>{customer ? customer.code + ' · ' + customer.name : '—'}</td>
                      <td>
                        <WorkspaceLink
                          className="text-link"
                          href={base + '/ticketing/sabre?observation=' + observationId}
                        >
                          Review Sabre sale
                        </WorkspaceLink>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
