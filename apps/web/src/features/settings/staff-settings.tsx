'use client';
import { useEffect, useState } from 'react';
import type { OffsetPaginatedResult, UserSummaryDto } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { isBangladesh } from '@/shared/edition';
import { useCompanyQuery } from '@/entities/company-session';
import { Failure, Notice, Panel } from '@/shared/ui';
import { AccessPages, AccessTable, useAccessAction } from '@/features/user-access/controls';

export function StaffSettings() {
  const [privateBD, setPrivateBD] = useState(false);
  useEffect(() => {
    setPrivateBD(isBangladesh && window.location.origin === 'https://bd-staging.seritrip.com');
  }, []);
  const [page, setPage] = useState(1);
  const query = useCompanyQuery<
    OffsetPaginatedResult<UserSummaryDto & { username: string | null }>
  >('users', { page: String(page), limit: '25' });
  const action = useAccessAction();
  async function reset(person: UserSummaryDto) {
    if (
      await action.submit('users/' + person.id + '/password-reset', {
        origin: window.location.origin,
      })
    )
      action.setNotice(
        'Password reset requested for ' +
          person.displayName +
          '. The link goes to their registered email address.',
      );
  }
  return (
    <section id="staff">
      <Panel title="Company directory">
        <div className="panel-body stack">
          {query.isPending && <Notice title="Loading staff" />}
          {query.error && <Failure error={query.error} />}
          {query.data && (
            <>
              <AccessTable
                title="Company staff"
                columns={['Staff member', 'Username', 'Registered email', 'Access', 'Password']}
              >
                {query.data.items.map((person) => (
                  <tr key={person.id}>
                    <th scope="row">{person.displayName}</th>
                    <td>{person.username ?? '—'}</td>
                    <td>{person.primaryEmail ?? '—'}</td>
                    <td>
                      {person.status === 'active' ? person.tenantMembershipStatus : person.status}
                    </td>
                    <td>
                      {isBangladesh && !privateBD ? (
                        <span className="muted">Email reset unavailable locally</span>
                      ) : (
                        <Button
                          variant="outline"
                          disabled={
                            action.working ||
                            !person.primaryEmail ||
                            person.status !== 'active' ||
                            person.tenantMembershipStatus !== 'active'
                          }
                          aria-label={'Reset password for ' + person.displayName}
                          onClick={() => void reset(person)}
                        >
                          Reset password
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </AccessTable>
              {!query.data.items.length && <p>No staff in this company.</p>}
              <AccessPages pagination={query.data.pagination} onPage={setPage} />
            </>
          )}
          {action.feedback}
        </div>
      </Panel>
    </section>
  );
}
