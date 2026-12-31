'use client';
import { OwnerSummary } from '../finance-review/company-owner';
import { paymentApprovalsPath } from '../finance-review/approval-notifications';
import type { PaymentApprovalSettings } from '@erp/contracts';
import { edition } from '@/shared/edition';

import { unmatchedSchemaMessage } from '@/shared/form-validation';

import { useState, type SubmitEvent } from 'react';
import {
  CreateInvitationRequestSchema,
  type InvitationDto,
  type RoleDto,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { AccessPages, AccessTable, useAccessAction } from './controls';
import { delegableCompanyRoles } from './workflows';

const delivery: Record<string, string> = {
  local_captured: 'Captured locally',
  provider_pending: 'Delivery pending',
  provider_sent: 'Sent by Supabase',
  provider_failed: 'Delivery failed',
  provider_existing_user: 'Existing Supabase account',
};

export function RegisterPage() {
  const { caps, company, timezone } = useCompany();
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [expiry, setExpiry] = useState('');
  const [page, setPage] = useState(1);
  const [cancelId, setCancelId] = useState<string>();
  const mutation = useAccessAction();
  const roles = useCompanyQuery<{ items: RoleDto[] }>('roles');
  const invitations = useCompanyQuery<OffsetPaginatedResult<InvitationDto>>('invitations', {
    page: String(page),
    limit: '25',
  });
  const policy = useCompanyQuery<PaymentApprovalSettings>(
    paymentApprovalsPath + '/settings',
    {},
    caps.permissions.includes('accounting.configuration.read'),
  );
  const info = policy.data?.ownership;
  const canWrite = !caps.roles.includes('external_auditor');
  const canInvite = canWrite && caps.permissions.includes('identity.user.invite');
  const canCancel = canWrite && caps.permissions.includes('identity.invitation.cancel');
  const choices = delegableCompanyRoles(roles.data?.items, caps.permissions);
  const date = new Intl.DateTimeFormat(edition.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  });

  async function invite(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = CreateInvitationRequestSchema.safeParse({
      email,
      roleId,
      scopeLevel: 'company',
      companyId: company.id,
      ...(expiry && { expiresInHours: expiry }),
    });
    if (!parsed.success) {
      mutation.setNotice(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    const saved = await mutation.submit<InvitationDto>('invitations', parsed.data);
    if (saved) {
      if (info) void policy.refetch();
      setEmail('');
      setRoleId('');
      setExpiry('');
      setPage(1);
      mutation.setNotice(
        'Invitation recorded. ' +
          (delivery[saved.providerSyncStatus] ?? saved.providerSyncStatus) +
          '.',
      );
    }
  }

  async function cancel(item: InvitationDto) {
    if (await mutation.submit<InvitationDto>('invitations/' + item.id + '/cancel', {})) {
      if (info) void policy.refetch();
      setCancelId(undefined);
      mutation.setNotice('Invitation cancelled.');
    }
  }

  return (
    <div className="stack access-page">
      <PageHeading title="Users" subtitle={company.legalName} />
      {info && (
        <>
          <OwnerSummary info={info} />
          {info.seats !== null && info.active + info.reserved >= info.seats && (
            <Notice title="All staff seats are in use">
              Cancel an unused invitation or increase the staff allowance before inviting another
              person.
            </Notice>
          )}
        </>
      )}
      {mutation.feedback}
      {roles.error && <Failure error={roles.error} />}
      {canInvite && (
        <form
          className="access-register-form"
          onSubmit={(event) => {
            void invite(event);
          }}
        >
          <div className="access-register-columns">
            <Panel title="Account information">
              {edition.edition === 'BD' && (
                <p className="ticket-inset muted">
                  Local test invitations are saved here. No email is sent.
                </p>
              )}
              <div className="ticket-fields">
                <label>
                  Account email{' '}
                  <input
                    type="email"
                    autoComplete="off"
                    required
                    maxLength={320}
                    data-validation-field="email"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                    }}
                  />
                </label>
                <label>
                  Company role{' '}
                  <select
                    data-validation-field="roleId"
                    value={roleId}
                    required
                    onChange={(event) => {
                      setRoleId(event.target.value);
                    }}
                  >
                    <option value="">Choose a role</option>
                    {choices.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Invitation expires after (hours){' '}
                  <input
                    type="number"
                    min={1}
                    max={168}
                    step={1}
                    data-validation-field="expiresInHours"
                    value={expiry}
                    placeholder="Use company default"
                    onChange={(event) => {
                      setExpiry(event.target.value);
                    }}
                  />
                </label>
              </div>
              {roles.data && !choices.length && (
                <p className="ticket-inset muted">
                  Your role has no company roles available to delegate.
                </p>
              )}
            </Panel>
            <Panel title="Company information">
              <dl className="access-company-details">
                <div>
                  <dt>Legal company</dt>
                  <dd>{company.legalName}</dd>
                </div>
                <div>
                  <dt>Company code</dt>
                  <dd>{company.code}</dd>
                </div>
                <div>
                  <dt>Base currency</dt>
                  <dd>{company.baseCurrency}</dd>
                </div>
                <div>
                  <dt>Company status</dt>
                  <dd>
                    <Status value={company.status} />
                  </dd>
                </div>
              </dl>
            </Panel>
          </div>
          <div className="ticket-action-row">
            <Button type="submit" disabled={mutation.working || !choices.length}>
              Create invitation
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.working}
              onClick={() => {
                setEmail('');
                setRoleId('');
                setExpiry('');
              }}
            >
              Reset
            </Button>
          </div>
        </form>
      )}
      <Panel title="Invitation register">
        {invitations.error && <Failure error={invitations.error} />}
        {invitations.isPending && <Notice title="Loading invitations" />}
        {invitations.data?.items.length === 0 && (
          <p className="ticket-inset muted">No invitations for this company.</p>
        )}
        {!!invitations.data?.items.length && (
          <AccessTable
            title="Invitations"
            columns={['Account email', 'Role', 'Expires', 'Status', 'Delivery', 'Actions']}
          >
            {invitations.data.items.map((item) => (
              <tr key={item.id}>
                <th scope="row">{item.email}</th>
                <td>
                  {roles.data?.items.find((role) => role.id === item.roleId)?.name ??
                    'Assigned role'}
                </td>
                <td>{date.format(new Date(item.expiresAt))}</td>
                <td>
                  <Status value={item.status} />
                </td>
                <td>{delivery[item.providerSyncStatus] ?? item.providerSyncStatus}</td>
                <td>
                  {canCancel &&
                    item.status === 'pending' &&
                    (cancelId === item.id ? (
                      <div className="actions">
                        <Button
                          type="button"
                          disabled={mutation.working}
                          onClick={() => {
                            void cancel(item);
                          }}
                        >
                          Confirm cancellation
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            setCancelId(undefined);
                          }}
                        >
                          Keep invitation
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          setCancelId(item.id);
                        }}
                      >
                        Cancel invitation
                      </Button>
                    ))}
                </td>
              </tr>
            ))}
          </AccessTable>
        )}
        <AccessPages pagination={invitations.data?.pagination} onPage={setPage} />
      </Panel>
    </div>
  );
}
