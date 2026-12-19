'use client';
import { edition, localMinute } from '@/shared/edition';

import { useEffect, useState } from 'react';
import { Copy, Eye, Save, Search, X } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  accessSections,
  sectionActions,
  privacyKeys,
  sectionAvailable,
  emptyAccess,
  allowsSection,
  expiredAccess,
  type AccessSection,
  type AccessRevision,
  type AccessPolicy,
  type AccessScope,
  type PrivacyKey,
  type SectionAction,
  type UserSummaryDto,
  type RoleDto,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useQueryClient } from '@tanstack/react-query';
import { refreshAuthorization } from '@/entities/company-queries';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { Authenticator } from '@/features/auth/authenticator';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { useAccessAction } from './controls';
import { RoleEditor } from './role-editor';
import './section-editor.css';

const labels = {
  view: 'View',
  create: 'Create',
  edit: 'Edit',
  cancel: 'Cancel / delete',
  post: 'Post',
  print: 'Print / export',
};
const sensitive = {
  cost: 'Ticket costs',
  margin: 'Sale margins',
  customerBalance: 'Customer balances',
  supplierBalance: 'Supplier balances',
  bankBalance: 'Bank balances',
  profit: 'Company profit',
};
const scopes = {
  company: 'Entire company',
  own: 'Own records',
  assigned: 'Assigned to user',
  branch: 'Assigned branches',
};
const groups = [...new Set(accessSections.map((row) => row.group))];
interface History {
  items: AccessRevision[];
}
function displayDate(date: string) {
  return new Date(date).toLocaleString(edition.locale, {
    timeZone: edition.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}
const full = (): AccessPolicy => ({
  sections: Object.fromEntries(accessSections.map((row) => [row.path, row.actions])),
  privateFields: [...privacyKeys],
  scope: 'company',
  expiresAt: null,
});
const templates: Record<string, string[]> = {
  'Ticketing officer': [
    '/',
    '/calendar',
    '/ticketing',
    '/ticketing/new-receipt',
    '/master-entry/customer',
    '/master-entry/agent',
  ],
  Cashier: [
    '/',
    '/calendar',
    '/ticketing/new-receipt',
    '/payment-vouchers',
    '/receive-vouchers',
    '/cash-book',
  ],
  Accountant: accessSections
    .filter((row) =>
      ['Voucher', 'Reports', 'Cheque', 'Master Entry', 'Workspace'].includes(row.group),
    )
    .map((row) => row.path),
  Manager: accessSections
    .filter((row) => !['User Accessibility', 'Settings', 'Developer'].includes(row.group))
    .map((row) => row.path),
  Auditor: accessSections.filter((row) => row.group === 'Reports').map((row) => row.path),
};
function template(name: string): AccessPolicy {
  if (name === 'All role permissions') return full();
  const policy = emptyAccess();
  policy.privateFields =
    name === 'Ticketing officer'
      ? ['customerBalance', 'cost']
      : name === 'Cashier'
        ? ['customerBalance', 'bankBalance']
        : name === 'Custom'
          ? []
          : [...privacyKeys];
  for (const row of accessSections)
    if (templates[name]?.includes(row.path)) {
      policy.sections[row.path] = row.actions.filter(
        (a) =>
          a === 'view' ||
          a === 'print' ||
          (name !== 'Auditor' && !row.path.startsWith('/master-entry/') && a !== 'cancel'),
      );
    }
  return policy;
}

function VerifyStaffAccess({ label }: { label: string }) {
  const workspace = useCompany();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <div className="ticket-inset">
      <Button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open && (
        <Authenticator
          generation={workspace.generation}
          onClose={() => {
            setOpen(false);
          }}
          onVerified={async () => {
            await refreshAuthorization(client, workspace, { tenantId: workspace.scope.tenantId });
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

export function AccessTools({ history = false }: { history?: boolean }) {
  const { company, caps } = useCompany();
  const needsVerification = caps.mfaLevel === 'aal1' && !workspaceAssuranceSatisfied(caps);
  const data = useCompanyQuery<History>('users/section-history', {}, history && !needsVerification);
  const roles = useCompanyQuery<{ items: RoleDto[] }>('roles', {}, !history);
  return (
    <div className="stack access-page">
      <PageHeading title={history ? 'Activity log' : 'Roles'} subtitle={company.legalName} />
      {history ? (
        <Panel title="Latest 100 permission changes">
          {needsVerification && <VerifyStaffAccess label="Verify to view activity log" />}
          {data.error && <Failure error={data.error} />}
          {!needsVerification && data.isPending && <p className="ticket-inset">Loading changes…</p>}
          {data.data?.items.length === 0 && (
            <p className="ticket-inset muted">No permission changes recorded yet.</p>
          )}
          {data.data?.items.map((row) => (
            <details className="access-revision" key={row.userId + String(row.version)}>
              <summary>
                <strong>{row.name}</strong> · {row.changedBy} · {displayDate(row.changedAt)}{' '}
                {edition.zoneLabel} · Version {row.version}
              </summary>
              {row.policy ? <Preview policy={row.policy} /> : <p>Restored role permissions</p>}
            </details>
          ))}
        </Panel>
      ) : (
        <>
          {roles.error && <Failure error={roles.error} />}
          {roles.data && (
            <>
              <RoleEditor roles={roles.data.items} />
              <Panel title="Available roles">
                <div className="access-role-list">
                  {roles.data.items.map((role) => (
                    <details key={role.id}>
                      <summary>
                        {role.name} · {role.permissions.length} permissions
                      </summary>
                      <p>{role.permissions.join(' · ')}</p>
                    </details>
                  ))}
                </div>
              </Panel>
            </>
          )}
        </>
      )}
    </div>
  );
}

function canChoose(
  row: AccessSection,
  a: SectionAction,
  grants: Set<string>,
  policy: AccessPolicy,
) {
  if (
    !row.actions.includes(a) ||
    !row.requires.every((code) => grants.has(code)) ||
    !sectionAvailable(policy, row.path)
  )
    return false;
  if (a === 'view' || a === 'print') return true;
  const path = row.path;
  if (path === '/ticketing' && a === 'create')
    return (
      grants.has('travel.ticketing.draft') &&
      grants.has('travel.ticketing.cost') &&
      policy.privateFields.includes('cost') &&
      policy.scope !== 'assigned'
    );
  if (a === 'post') {
    if (path === '/approvals') return grants.has('accounting.journal.approve');
    if (path === '/ticketing')
      return (
        grants.has('travel.ticketing.post') ||
        (grants.has('travel.ticketing.draft') &&
          policy.privateFields.includes('cost') &&
          grants.has('travel.ticketing.cost'))
      );
    if (path.startsWith('/ticketing/') || path === '/payment-vouchers/supplier')
      return grants.has('travel.ticketing.post') || grants.has('travel.ticketing.approve');
    if (row.group === 'Voucher') return grants.has('accounting.journal.post');
  }
  if (path === '/master-entry/account')
    return grants.has(
      'accounting.account.' + (a === 'create' ? 'create' : a === 'edit' ? 'update' : 'deactivate'),
    );
  if (path === '/master-entry/fiscal-year') return grants.has('accounting.financial_year.manage');
  if (path === '/master-entry/asset' || row.group === 'Cheque')
    return grants.has('accounting.journal.create');
  if (row.group === 'Master Entry') return grants.has('travel.master.manage');
  if (['/payment-vouchers', '/receive-vouchers', '/contra-vouchers', '/journals'].includes(path))
    return (
      grants.has('accounting.journal.create') &&
      (path === '/journals' || grants.has('accounting.account.read'))
    );
  if (path === '/user-access/roles')
    return grants.has(a === 'create' ? 'identity.role.create' : 'identity.role.update');
  if (path === '/user-access/register' && a === 'create') return grants.has('identity.user.invite');
  if (path === '/payment-vouchers/supplier' || path === '/ticketing/new-receipt') return true;
  if (row.group === 'Ticketing' || row.group === 'Voucher')
    return grants.has('travel.ticketing.draft');
  return true;
}

function effectivePolicy(policy: AccessPolicy, grants: Set<string>): AccessPolicy {
  const sections: AccessPolicy['sections'] = {};
  for (const row of accessSections) {
    const actions = policy.sections[row.path]?.filter((a) => canChoose(row, a, grants, policy));
    if (actions?.includes('view')) sections[row.path] = actions;
  }
  return { ...policy, sections };
}

function Preview({ policy, grants }: { policy: AccessPolicy; grants?: Set<string> }) {
  if (expiredAccess(policy)) return <p>Access expired.</p>;
  const rows = accessSections.filter(
    (row) =>
      allowsSection(policy, row.path) &&
      (!grants || row.requires.every((code) => grants.has(code))),
  );
  return (
    <div className="access-preview">
      <strong>
        {scopes[policy.scope]} · {rows.length} {rows.length === 1 ? 'section' : 'sections'}
      </strong>
      {policy.expiresAt && (
        <p>
          Expires {displayDate(policy.expiresAt)} {edition.zoneLabel}
        </p>
      )}
      {groups.map((group) => {
        const items = rows.filter((row) => row.group === group);
        return items.length ? (
          <div key={group}>
            <b>{group}</b>
            {items.map((row) => (
              <div key={row.path}>
                {row.title}
                <small>{policy.sections[row.path]?.map((a) => labels[a]).join(' · ')}</small>
              </div>
            ))}
          </div>
        ) : null;
      })}
    </div>
  );
}

export function SectionEditor({
  user,
  users,
  grants,
  canManage,
}: {
  user: UserSummaryDto;
  users: readonly UserSummaryDto[];
  grants: Set<string>;
  canManage: boolean;
}) {
  const { profile, caps } = useCompany();
  const url = 'users/' + user.id + '/sections';
  const protectedAccount =
    !canManage || profile.id === user.id || grants.has('identity.role.assign');
  const needsVerification = caps.mfaLevel === 'aal1' && !workspaceAssuranceSatisfied(caps);
  const data = useCompanyQuery<History>(url, {}, !protectedAccount && !needsVerification);
  if (protectedAccount)
    return (
      <Notice title="Protected account">
        Choose another active employee without administrator access.
      </Notice>
    );
  if (needsVerification) return <VerifyStaffAccess label="Verify to view staff permissions" />;
  if (data.isPending) return <Notice title="Loading permissions" />;
  if (data.error) return <Failure error={data.error} />;
  return (
    <Editor
      key={user.id}
      url={url}
      user={user}
      users={users}
      grants={grants}
      initial={data.data.items[0]}
    />
  );
}

function Editor({
  user,
  users,
  grants,
  initial,
  url,
}: {
  user: UserSummaryDto;
  users: readonly UserSummaryDto[];
  grants: Set<string>;
  initial?: AccessRevision;
  url: string;
}) {
  const [policy, set] = useState<AccessPolicy>(() => initial?.policy ?? full());
  const [version, setVersion] = useState(initial?.version ?? 0);
  const [custom, setCustom] = useState(!!initial?.policy);
  const [filter, search] = useState('');
  const [preview, showPreview] = useState(false);
  const [from, copyFrom] = useState('');
  const [changed, dirty] = useState(false);
  const [preset, setPreset] = useState('');
  const [problem, issue] = useState('');
  const { dirty: mark } = useCompany();
  useEffect(
    () => () => {
      mark(false);
    },
    [mark],
  );
  const copy = useCompanyQuery<History>(from ? 'users/' + from + '/sections' : '', {}, !!from);
  const mutation = useAccessAction();
  const visible = accessSections.filter((row) => row.requires.every((code) => grants.has(code)));
  function change(next: AccessPolicy) {
    set(next);
    dirty(true);
    mark(true);
    setPreset('');
    issue('');
    mutation.setNotice('');
  }
  function select(rows: AccessSection[], active: boolean) {
    const sections = { ...policy.sections };
    for (const row of rows) {
      if (!active) Reflect.deleteProperty(sections, row.path);
      else if (visible.includes(row) && sectionAvailable(policy, row.path))
        sections[row.path] = row.actions.filter((a) => canChoose(row, a, grants, policy));
    }
    change({ ...policy, sections });
  }
  function toggle(row: AccessSection, a: SectionAction, checked: boolean) {
    const next = new Set(policy.sections[row.path]);
    if (checked) {
      next.add('view');
      next.add(a);
      if (a === 'post' && row.actions.includes('create')) next.add('create');
    } else if (a === 'view') {
      select([row], false);
      return;
    } else {
      next.delete(a);
      if (a === 'create') next.delete('post');
    }
    change({
      ...policy,
      sections: { ...policy.sections, [row.path]: sectionActions.filter((key) => next.has(key)) },
    });
  }
  function privacy(field: PrivacyKey, enabled: boolean) {
    const fields = new Set(policy.privateFields);
    if (enabled) fields.add(field);
    else fields.delete(field);
    if (field === 'margin' && enabled) fields.add('cost');
    if (field === 'cost' && !enabled) fields.delete('margin');
    change({ ...policy, privateFields: [...fields] });
  }
  async function save(reset = false) {
    if (!reset && expiredAccess(policy)) {
      issue('Select a future expiry time or clear it.');
      return;
    }
    if (reset && !window.confirm('Restore all permissions included in this employee’s roles?'))
      return;
    const next = effectivePolicy(policy, grants);
    if (
      !reset &&
      !Object.keys(next.sections).length &&
      !window.confirm(
        'This will hide every workspace page for ' + user.displayName + '. Save these permissions?',
      )
    )
      return;
    const result = await mutation.submit<History>(url, { version, policy: reset ? null : next });
    const latest = result?.items[0];
    if (!latest) return;
    setVersion(latest.version);
    setCustom(!!latest.policy);
    set(latest.policy ?? full());
    dirty(false);
    mark(false);
    mutation.setNotice('Updated permissions for ' + user.displayName + '.');
  }
  const active = visible.filter((row) => allowsSection(policy, row.path)).length;
  const matched = accessSections.filter((row) =>
    (row.group + ' ' + row.title).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <Panel
      title={'Permissions · ' + user.displayName}
      aside={
        <span className="access-badge">
          {active} of {visible.length} pages
        </span>
      }
    >
      <div className="section-editor">
        <p className="muted">
          {custom ? 'Custom access' : 'Using role permissions'} ·{' '}
          {changed ? 'Unsaved changes' : 'Version ' + String(version)}. Roles set the maximum
          access. Clear View to hide a page and its actions. Only enabled permissions are saved.
        </p>
        <fieldset disabled={mutation.working}>
          <div className="access-options">
            <label>
              Start with
              <select
                value={preset}
                onChange={(e) => {
                  if (e.target.value) {
                    change(template(e.target.value));
                    setPreset(e.target.value);
                  }
                }}
              >
                <option value="">Choose a template</option>
                {['Custom', 'All role permissions', ...Object.keys(templates)].map((key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
            </label>
            <label>
              Record access
              <select
                value={policy.scope}
                onChange={(e) => {
                  change({ ...policy, scope: e.target.value as AccessScope });
                }}
              >
                {Object.entries(scopes).map(([s, name]) => (
                  <option value={s} key={s}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Expires at · {edition.timeLabel}
              <input
                type="datetime-local"
                value={policy.expiresAt ? localMinute(policy.expiresAt) : ''}
                onChange={(e) => {
                  change({
                    ...policy,
                    expiresAt: e.target.value
                      ? new Date(e.target.value + ':00' + edition.offset).toISOString()
                      : null,
                  });
                }}
              />
            </label>
            <div className="access-copy">
              <label>
                Copy from
                <select
                  value={from}
                  onChange={(e) => {
                    copyFrom(e.target.value);
                  }}
                >
                  <option value="">Select employee</option>
                  {users
                    .filter((u) => u.id !== user.id)
                    .map((u) => (
                      <option value={u.id} key={u.id}>
                        {u.displayName}
                      </option>
                    ))}
                </select>
              </label>
              <Button
                variant="outline"
                disabled={!from || !copy.data?.items[0]?.policy}
                onClick={() => {
                  const source = copy.data?.items[0]?.policy;
                  if (source) change(source);
                }}
              >
                <Copy size={15} /> Copy
              </Button>
            </div>
          </div>
          {copy.error && <Failure error={copy.error} />}
          {from && copy.data && !copy.data.items[0]?.policy && (
            <small>
              This employee uses their role permissions. Choose an employee with custom permissions
              to copy.
            </small>
          )}
          {policy.expiresAt && (
            <small>All selected access stops at expiry. An administrator can renew it here.</small>
          )}
          <p className="muted">
            {policy.scope === 'assigned' || policy.scope === 'own'
              ? 'Personal access limits records to the preparer or assigned staff member. Reports covering other staff are hidden.'
              : 'Branch assignments apply to every selected section, including reports. Manage assignments in Master Entry → Branch Info.'}
          </p>
          <div className="access-fields">
            <strong>Financial visibility</strong>
            <div>
              {privacyKeys.map((key) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={policy.privateFields.includes(key)}
                    onChange={(e) => {
                      privacy(key, e.target.checked);
                    }}
                  />
                  {sensitive[key]}
                </label>
              ))}
            </div>
          </div>
          {!policy.privateFields.includes('cost') && (
            <small>
              Full ledger reports that include ticket postings require ticket cost access.
            </small>
          )}
          {policy.sections['/ticketing']?.includes('create') &&
            !policy.sections['/ticketing'].includes('post') && (
              <small>
                New Receipt submits a sale immediately. Select Post for Receipt to enable it.
              </small>
            )}
          {policy.privateFields.includes('cost') && !policy.privateFields.includes('margin') && (
            <small>Staff who see cost and selling price can calculate the margin.</small>
          )}
          <div className="access-bar">
            <label>
              <Search size={15} />
              <input
                aria-label="Filter permissions"
                placeholder="Find a section or page"
                value={filter}
                onChange={(e) => {
                  search(e.target.value);
                }}
              />
            </label>
            <Button
              variant="outline"
              onClick={() => {
                select(matched, true);
              }}
            >
              Select all
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                select(matched, false);
              }}
            >
              Clear all
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                showPreview(!preview);
              }}
            >
              {preview ? <X size={15} /> : <Eye size={15} />}
              {preview ? 'Close preview' : 'Preview access'}
            </Button>
          </div>
          {preview ? (
            <Preview policy={effectivePolicy(policy, grants)} grants={grants} />
          ) : (
            <div className="access-matrix">
              {groups.map((group) => {
                const rows = matched.filter((row) => row.group === group);
                if (!rows.length) return null;
                const available = rows.filter(
                  (row) => visible.includes(row) && sectionAvailable(policy, row.path),
                );
                const count = available.filter((row) => policy.sections[row.path]).length;
                return (
                  <details
                    key={group + String(!!filter)}
                    open={!!filter || group === 'Workspace' || group === 'Ticketing'}
                  >
                    <summary>
                      {group}
                      <span>
                        {count} / {available.length}
                      </span>
                    </summary>
                    <div className="access-table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>
                              <label>
                                <input
                                  type="checkbox"
                                  disabled={!available.length}
                                  checked={
                                    !!available.length &&
                                    available.every((row) =>
                                      row.actions.every(
                                        (a) =>
                                          !canChoose(row, a, grants, policy) ||
                                          policy.sections[row.path]?.includes(a),
                                      ),
                                    )
                                  }
                                  onChange={(e) => {
                                    select(rows, e.target.checked);
                                  }}
                                />
                                All in {group}
                              </label>
                            </th>
                            {sectionActions.map((a) => (
                              <th key={a}>{labels[a]}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => {
                            const disabled = !available.includes(row);
                            return (
                              <tr key={row.path}>
                                <th scope="row">
                                  {row.title}
                                  {disabled && (
                                    <small>
                                      {!visible.includes(row)
                                        ? 'Requires a role permission'
                                        : 'Limited by scope or financial visibility'}
                                    </small>
                                  )}
                                </th>
                                {sectionActions.map((a) => (
                                  <td key={a}>
                                    {row.actions.includes(a) ? (
                                      <input
                                        type="checkbox"
                                        aria-label={row.title + ' · ' + labels[a]}
                                        disabled={disabled || !canChoose(row, a, grants, policy)}
                                        title={
                                          canChoose(row, a, grants, policy)
                                            ? undefined
                                            : 'Requires a role permission, record scope or financial field'
                                        }
                                        checked={
                                          !disabled &&
                                          canChoose(row, a, grants, policy) &&
                                          policy.sections[row.path]?.includes(a) === true
                                        }
                                        onChange={(e) => {
                                          toggle(row, a, e.target.checked);
                                        }}
                                      />
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </details>
                );
              })}
              {!matched.length && <p>No matching pages</p>}
            </div>
          )}
        </fieldset>
        {problem && <Notice tone="error" title={problem} />}
        {mutation.feedback}
        <div className="access-footer">
          {custom && (
            <Button
              variant="outline"
              disabled={mutation.working}
              onClick={() => {
                void save(true);
              }}
            >
              Restore role permissions
            </Button>
          )}
          <Button
            disabled={!changed || mutation.working}
            onClick={() => {
              void save();
            }}
          >
            <Save size={16} /> {mutation.working ? 'Saving…' : 'Save permissions'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
