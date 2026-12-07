'use client';

import { useState, type SubmitEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CreateRoleRequestSchema,
  UpdateRoleRequestSchema,
  workspaceWorkflows,
  type PermissionDto,
  type RoleDto,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { permissionKey } from '@/entities/company-queries';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import type { Capabilities } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { Failure, Panel } from '@/shared/ui';
import { AccessTable, useAccessAction } from './controls';
import { actions, workflows } from './workflows';

interface RoleDraft {
  role?: RoleDto;
  name: string;
  code: string;
  description: string;
  selected: ReadonlySet<string>;
}

const workflowCodes = new Set(
  Object.values(workflows).flatMap((workflow) => Object.values(workflow.permissions).flat()),
);

export function RoleEditor({ roles }: { roles: readonly RoleDto[] }) {
  const { profile, scope, caps, generation } = useCompany();
  const tenantScope = { tenantId: scope.tenantId };
  const tenant = useQuery({
    queryKey: permissionKey(generation, profile.id, tenantScope),
    queryFn: ({ signal }) =>
      erp<Capabilities>(generation, 'me/permissions', tenantScope, {}, { signal }),
    enabled:
      caps.permissions.includes('identity.role.create') ||
      caps.permissions.includes('identity.role.update'),
  });
  const tenantCaps = tenant.error ? undefined : tenant.data;
  const canCreate =
    tenantCaps?.activeScope.scopeLevel === 'tenant' &&
    tenantCaps.permissions.includes('identity.role.create') &&
    !tenantCaps.roles.includes('external_auditor');
  const canEdit =
    tenantCaps?.activeScope.scopeLevel === 'tenant' &&
    tenantCaps.permissions.includes('identity.role.update') &&
    !tenantCaps.roles.includes('external_auditor');
  const [draft, setDraft] = useState<RoleDraft>();
  const [roleId, setRoleId] = useState('');
  const [filter, setFilter] = useState('');
  const mutation = useAccessAction();
  const catalog = useCompanyQuery<{ items: PermissionDto[] }>(
    'permissions',
    {},
    Boolean((canCreate || canEdit) && draft),
  );
  const owned = new Set(tenantCaps?.permissions);
  const delegable = new Set(
    catalog.data?.items
      .filter(
        ({ code, isImplemented, scopeLevel }) =>
          isImplemented && scopeLevel !== 'platform' && owned.has(code),
      )
      .map(({ code }) => code),
  );
  const custom = roles.filter(
    (role) => !role.isSystem && role.tenantId === scope.tenantId && role.scopeLevel === 'company',
  );
  const chosen = custom.find((role) => role.id === roleId);

  function open(role?: RoleDto) {
    setDraft({
      role,
      name: role?.name ?? '',
      code: role?.code ?? '',
      description: role?.description ?? '',
      selected: new Set(role?.permissions),
    });
    setFilter('');
    mutation.setNotice('');
  }

  function select(codes: readonly string[], checked: boolean) {
    setDraft((current) => {
      if (!current) return current;
      const selected = new Set(current.selected);
      for (const code of codes) {
        if (checked) selected.add(code);
        else selected.delete(code);
      }
      return { ...current, selected };
    });
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !catalog.data || !(draft.role ? canEdit : canCreate)) return;
    const role = draft.role;
    const permissionCodes = [...draft.selected].sort();
    const changed =
      role?.permissions.length !== permissionCodes.length ||
      role.permissions.some((code) => !draft.selected.has(code));
    if (changed && permissionCodes.some((code) => !delegable.has(code))) {
      mutation.setNotice(
        'A Tenant Administrator who holds all selected permissions must save this change.',
      );
      return;
    }
    const fields = { name: draft.name, description: draft.description };
    const parsed = role
      ? UpdateRoleRequestSchema.safeParse({
          ...fields,
          version: role.version,
          ...(changed && { permissionCodes }),
        })
      : CreateRoleRequestSchema.safeParse({
          ...fields,
          code: draft.code,
          scopeLevel: 'company',
          permissionCodes,
        });
    if (!parsed.success) {
      mutation.setNotice(parsed.error.issues[0]?.message ?? 'Review the role and its permissions.');
      return;
    }
    const saved = await mutation.submit<RoleDto>(
      role ? 'roles/' + role.id : 'roles',
      parsed.data,
      role ? 'PATCH' : 'POST',
      tenantScope,
    );
    if (saved) {
      setRoleId(saved.id);
      setDraft(undefined);
      mutation.setNotice('Role saved. Select a user below to assign it.');
    }
  }

  return (
    <Panel title="Company roles">
      {mutation.feedback}
      {tenant.error && <Failure error={tenant.error} />}
      {!(canCreate || canEdit) && (
        <p className="ticket-inset muted">
          A Tenant Administrator can create and edit company roles.
        </p>
      )}
      {(canCreate || canEdit) && (
        <>
          <div className="ticket-fields">
            {canEdit && custom.length > 0 && (
              <label>
                Custom role
                <select
                  value={roleId}
                  onChange={(event) => {
                    setRoleId(event.target.value);
                  }}
                >
                  <option value="">Choose a role</option>
                  {custom.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="ticket-action-row">
            {canCreate && (
              <Button
                disabled={mutation.working}
                onClick={() => {
                  open();
                }}
              >
                New role
              </Button>
            )}
            {canEdit && chosen && (
              <Button
                variant="outline"
                disabled={mutation.working}
                onClick={() => {
                  open(chosen);
                }}
              >
                Edit role
              </Button>
            )}
          </div>
        </>
      )}
      {draft && (draft.role ? canEdit : canCreate) && (
        <form
          onSubmit={(event) => void save(event)}
          aria-label={draft.role ? 'Edit company role' : 'New company role'}
        >
          <div className="ticket-fields">
            <label>
              Role name
              <input
                value={draft.name}
                onChange={(event) => {
                  setDraft({ ...draft, name: event.target.value });
                }}
                required
                minLength={2}
                maxLength={150}
              />
            </label>
            <label>
              Role code
              <input
                value={draft.code}
                onChange={(event) => {
                  setDraft({ ...draft, code: event.target.value });
                }}
                readOnly={Boolean(draft.role)}
                required
                minLength={3}
                maxLength={64}
              />
            </label>
            <label>
              Description
              <input
                value={draft.description}
                onChange={(event) => {
                  setDraft({ ...draft, description: event.target.value });
                }}
                maxLength={400}
              />
            </label>
          </div>
          {catalog.error && <Failure error={catalog.error} />}
          {catalog.data && (
            <>
              <p className="ticket-inset muted">
                Tick the actions this role can perform. Actions that share a permission update
                together. Saving an existing role updates access for its assigned users.
              </p>
              <div className="ticket-fields">
                <label>
                  Filter role workflows
                  <input
                    type="search"
                    value={filter}
                    onChange={(event) => {
                      setFilter(event.target.value);
                    }}
                  />
                </label>
              </div>
              <AccessTable
                title="Role permission checkboxes"
                columns={['Workflow', ...actions.map(([, title]) => title)]}
              >
                {workspaceWorkflows
                  .map((key) => workflows[key])
                  .filter(({ title }) => title.toLowerCase().includes(filter.trim().toLowerCase()))
                  .map((workflow) => (
                    <tr key={workflow.title}>
                      <th scope="row">{workflow.title}</th>
                      {actions.map(([action, title]) => {
                        const codes = workflow.permissions[action];
                        return (
                          <td key={action}>
                            {codes?.length ? (
                              <input
                                type="checkbox"
                                aria-label={workflow.title + ' ' + title}
                                title={codes.join(', ')}
                                checked={codes.every((code) => draft.selected.has(code))}
                                disabled={
                                  mutation.working || !codes.every((code) => delegable.has(code))
                                }
                                onChange={(event) => {
                                  select(codes, event.target.checked);
                                }}
                              />
                            ) : codes ? (
                              'Included'
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </AccessTable>
              <details className="ticket-inset">
                <summary>Other permissions</summary>
                <div className="ticket-fields">
                  {catalog.data.items
                    .filter(
                      ({ code }) =>
                        !workflowCodes.has(code) &&
                        (delegable.has(code) || draft.selected.has(code)),
                    )
                    .map(({ code, description }) => (
                      <label key={code}>
                        <span>
                          <input
                            type="checkbox"
                            checked={draft.selected.has(code)}
                            disabled={mutation.working || !delegable.has(code)}
                            onChange={(event) => {
                              select([code], event.target.checked);
                            }}
                          />{' '}
                          {description}
                        </span>
                      </label>
                    ))}
                </div>
              </details>
            </>
          )}
          <div className="ticket-action-row">
            <Button
              type="submit"
              disabled={mutation.working || !catalog.data || !draft.selected.size}
            >
              Save role
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.working}
              onClick={() => {
                setDraft(undefined);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Panel>
  );
}
