'use client';

import { useState, type SubmitEvent } from 'react';
import { Check, Minus } from 'lucide-react';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import { ReceiptPermissions } from './receipt-permissions';
import { SectionEditor } from './section-editor';
import {
  UserStatusTransitionRequestSchema,
  workspaceWorkflows,
  type WorkspaceEvent,
  type CompanyUserAccess,
  type OffsetPaginatedResult,
  type RoleAssignmentDto,
  type RoleDto,
  type UserSummaryDto,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { AccessPages, AccessTable, useAccessAction } from './controls';
import { actions, delegableCompanyRoles, workflows } from './workflows';

export function AccessibilityPage() {
  const { company, caps, profile } = useCompany();
  const [page, setPage] = useState(1);
  const [user, setUser] = useState<UserSummaryDto>();
  const [roleId, setRoleId] = useState('');
  const [remove, setRemove] = useState<RoleAssignmentDto>();
  const [reason, setReason] = useState('');
  const mutation = useAccessAction();

  const users = useCompanyQuery<OffsetPaginatedResult<UserSummaryDto>>('users', {
    page: String(page),
    limit: '50',
  });
  const roles = useCompanyQuery<{ items: RoleDto[] }>('roles');
  const access = useCompanyQuery<CompanyUserAccess>(
    user ? 'users/' + user.id + '/company-access' : '',
    {},
    Boolean(user),
  );
  const roleList = roles.data?.items ?? [];
  const currentUser = users.data?.items.find((item) => item.id === user?.id) ?? user;
  const isActive =
    access.data?.membershipStatus === 'active' &&
    currentUser?.status === 'active' &&
    currentUser.tenantMembershipStatus === 'active';
  const canManage =
    caps.permissions.includes('identity.role.assign') &&
    currentUser?.id !== profile.id &&
    !caps.roles.includes('external_auditor');
  const assignments = access.data?.assignments ?? [];
  const assignedRoles = roleList.filter(
    (role) =>
      assignments.some((assignment) => assignment.roleId === role.id) && role.status === 'active',
  );
  const choices = delegableCompanyRoles(roleList, caps.permissions).filter(
    (role) => !assignments.some((assignment) => assignment.roleId === role.id),
  );
  const rolePreview = choices.find((role) => role.id === roleId);
  const labels = useCompanyQuery<OffsetPaginatedResult<WorkspaceEvent>>(
    'workspace-events',
    {
      linked: 'true',
      limit: '100',
    },
    !!currentUser &&
      caps.permissions.includes('identity.permission.read') &&
      (!caps.sectionAccess ||
        caps.sectionAccess.sections['/user-access/events']?.includes('view') === true),
  );
  const permissionSet = new Set(
    access.data?.permissions ?? assignedRoles.flatMap((role) => role.permissions),
  );

  const previewSet = new Set([...permissionSet, ...(rolePreview?.permissions ?? [])]);
  const hasAuditorRole =
    assignedRoles.some((r) => r.code === 'external_auditor') ||
    rolePreview?.code === 'external_auditor';

  function reset() {
    setRoleId('');
    setRemove(undefined);
    setReason('');
  }

  async function assign(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentUser || !rolePreview || !isActive || !canManage) return;
    if (
      await mutation.submit<RoleAssignmentDto>('role-assignments', {
        userId: currentUser.id,
        roleId: rolePreview.id,
        scopeLevel: 'company',
        companyId: company.id,
      })
    ) {
      reset();
      mutation.setNotice('Company role assigned.');
    }
  }

  async function revoke(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remove || !canManage) return;
    const parsed = UserStatusTransitionRequestSchema.safeParse({ reason });
    if (!parsed.success) {
      mutation.setNotice('Enter a reason of at least five characters.');
      return;
    }
    if (
      await mutation.submit<RoleAssignmentDto>(
        'role-assignments/' + remove.id + '/revoke',
        parsed.data,
      )
    ) {
      reset();
      mutation.setNotice('Company role revoked.');
    }
  }

  return (
    <div className="stack access-page">
      <PageHeading title="Permissions" subtitle={company.legalName} />
      {mutation.feedback}
      <Panel title="User and company roles">
        <form
          onSubmit={(event) => {
            void assign(event);
          }}
        >
          <div className="ticket-fields">
            <label>
              User{' '}
              <select
                required
                value={user?.id ?? ''}
                onChange={(event) => {
                  if (!confirmWorkspaceNavigation()) return;
                  setUser(users.data?.items.find((item) => item.id === event.target.value));
                  reset();
                }}
              >
                <option value="">Choose a user</option>
                {users.data?.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.displayName}
                    {item.primaryEmail ? ' · ' + item.primaryEmail : ''}
                  </option>
                ))}
              </select>
            </label>
            {access.data && (
              <div className="access-member-status">
                <span>Company membership</span>
                <Status
                  value={
                    currentUser?.status !== 'active' ||
                    currentUser.tenantMembershipStatus !== 'active'
                      ? currentUser?.status === 'active'
                        ? currentUser.tenantMembershipStatus
                        : (currentUser?.status ?? 'unavailable')
                      : access.data.membershipStatus
                  }
                />
              </div>
            )}
          </div>
          {access.data && canManage && isActive && (
            <details className="ticket-inset">
              <summary style={{ cursor: 'pointer' }}>Assign another company role</summary>
              <fieldset className="ticket-inset">
                <legend>Role to assign</legend>
                {choices.length ? (
                  <div className="ticket-fields">
                    {choices.map((role) => (
                      <label key={role.id}>
                        <span>
                          <input
                            type="checkbox"
                            checked={roleId === role.id}
                            disabled={mutation.working}
                            onChange={(event) => {
                              setRoleId(event.target.checked ? role.id : '');
                              setRemove(undefined);
                            }}
                          />{' '}
                          {role.name}
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="muted">
                    There are no additional roles you can assign to this user.
                  </p>
                )}
              </fieldset>
              <div className="ticket-action-row">
                <Button type="submit" disabled={!rolePreview || mutation.working}>
                  Assign role
                </Button>
                <Button type="button" variant="outline" disabled={mutation.working} onClick={reset}>
                  Reset
                </Button>
              </div>
            </details>
          )}
        </form>
        <AccessPages
          pagination={users.data?.pagination}
          onPage={(next) => {
            if (!confirmWorkspaceNavigation()) return;
            setPage(next);
            setUser(undefined);
            reset();
          }}
        />
        {Boolean(users.error ?? roles.error ?? access.error) && (
          <Failure error={users.error ?? roles.error ?? access.error} />
        )}
        {(users.isPending || (user && access.isPending)) && (
          <Notice title="Loading company access" />
        )}
        {users.data?.items.length === 0 && (
          <p className="ticket-inset muted">No users in this company.</p>
        )}
        {access.data &&
          (assignments.length ? (
            <AccessTable title="Assigned company roles" columns={['Role', 'Scope', 'Actions']}>
              {assignments.map((assignment) => (
                <tr key={assignment.id}>
                  <th scope="row">{assignment.roleName}</th>
                  <td>Company</td>
                  <td>
                    {canManage && (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={mutation.working}
                        onClick={() => {
                          setRemove(assignment);
                          setReason('');
                          setRoleId('');
                        }}
                      >
                        Revoke {assignment.roleName}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </AccessTable>
          ) : (
            <p className="ticket-inset muted">No direct company roles assigned.</p>
          ))}
        {remove && (
          <form
            onSubmit={(event) => {
              void revoke(event);
            }}
          >
            <div className="ticket-fields">
              <label>
                Reason for revoking {remove.roleName}{' '}
                <input
                  required
                  minLength={5}
                  maxLength={500}
                  value={reason}
                  onChange={(event) => {
                    setReason(event.target.value);
                  }}
                />
              </label>
            </div>
            <div className="ticket-action-row">
              <Button type="submit" disabled={mutation.working}>
                Confirm revocation
              </Button>
              <Button type="button" variant="outline" disabled={mutation.working} onClick={reset}>
                Keep role
              </Button>
            </div>
          </form>
        )}
      </Panel>
      {currentUser && isActive && (
        <ReceiptPermissions key={'receipt-' + currentUser.id} user={currentUser} />
      )}
      {currentUser && access.data && roles.data && (
        <SectionEditor
          key={currentUser.id}
          user={currentUser}
          users={users.data?.items ?? []}
          grants={permissionSet}
          canManage={canManage && isActive}
        />
      )}
      {currentUser && access.data && roles.data && (
        <details className="ticket-inset" key={'role-preview-' + currentUser.id}>
          <summary>Role permissions before section limits</summary>
          <p className="muted">
            {rolePreview ? 'Preview with ' + rolePreview.name + ' added. ' : ''}
            These are the permissions from roles. The employee’s section and record limits still
            apply.
          </p>
          {labels.error && <Failure error={labels.error} />}
          <AccessTable
            title="Workflow access matrix"
            columns={['Workflow', ...actions.map(([, title]) => title)]}
          >
            {workspaceWorkflows.flatMap((key) => {
              const workflow = workflows[key];
              const event = labels.data?.items.find((item) => item.workflow === key);
              const name = event?.name ?? workflow.title;
              return [
                <tr key={key}>
                  <th scope="row">
                    {name}
                    {event && name !== workflow.title && <small>{workflow.title}</small>}
                  </th>
                  {actions.map(([action]) => {
                    const required = workflow.permissions[action];
                    const granted =
                      required !== undefined &&
                      isActive &&
                      (action === 'view' || !hasAuditorRole) &&
                      required.every((permission) => previewSet.has(permission));
                    return (
                      <td key={action}>
                        {required === undefined ? (
                          <span aria-label="Unavailable">
                            <Minus size={14} aria-hidden="true" />
                          </span>
                        ) : granted ? (
                          <span className="access-granted" aria-label="Allowed">
                            <Check size={16} aria-hidden="true" /> Allowed
                          </span>
                        ) : (
                          <span className="muted">Restricted</span>
                        )}
                      </td>
                    );
                  })}
                </tr>,
              ];
            })}
          </AccessTable>
        </details>
      )}
    </div>
  );
}
