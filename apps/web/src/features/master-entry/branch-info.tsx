'use client';

import { useState, type SubmitEvent } from 'react';
import { Building2, Users, Plus, Check, ArrowUpRight, LockKeyhole } from 'lucide-react';
import type { BranchAccessDirectory } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { SearchSelect } from '@/shared/search-select';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { useAccessAction } from '../user-access/controls';
import styles from './branch-info.module.css';

type Branch = BranchAccessDirectory['branches'][number];
type Member = BranchAccessDirectory['items'][number];
const directory = 'users/branch-access';
export function BranchInfo({ base }: { base: string }) {
  const { company, caps } = useCompany();
  const query = useCompanyQuery<BranchAccessDirectory>(directory);
  const action = useAccessAction();
  const [filter, setFilter] = useState('');
  const [edit, setEdit] = useState<Branch | 'new'>();
  const [deactivate, setDeactivate] = useState<Branch>();
  const [member, setMember] = useState<Member>();
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const items = query.data?.items ?? [];
  const branches = query.data?.branches ?? [];
  const match = filter.trim().toLowerCase();
  const visible = branches.filter(
    (b) => !match || (b.code + ' ' + b.name).toLowerCase().includes(match),
  );
  const active = branches.filter((b) => b.status === 'active');
  const can = (p: string) => caps.permissions.includes(p);
  function reset() {
    setEdit(undefined);
    setDeactivate(undefined);
    setReason('');
    setName('');
    setCode('');
  }
  function choose(id: string) {
    const next = items.find((m) => m.userId === id);
    setMember(next);
    setSelected(next?.branchIds.filter((id) => active.some((b) => b.id === id)) ?? []);
    action.setNotice('');
  }
  function scope(m: Member) {
    if (m.version === 0) return 'All branches';
    return (
      active
        .filter((b) => m.branchIds.includes(b.id))
        .map((b) => b.code)
        .join(', ') || 'Access blocked'
    );
  }
  const changed =
    member &&
    (member.branchIds.length !== selected.length ||
      selected.some((id) => !member.branchIds.includes(id)));
  const removesRole = member?.branchRoleIds.some((id) => !selected.includes(id));
  async function saveBranch(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const result = deactivate
      ? await action.submit('branches/' + deactivate.id + '/deactivate', {
          version: deactivate.version,
          reason,
        })
      : edit === 'new'
        ? await action.submit('branches', {
            companyId: company.id,
            code: code.trim().toUpperCase(),
            name: name.trim(),
          })
        : edit
          ? await action.submit(
              'branches/' + edit.id,
              { name: name.trim(), version: edit.version },
              'PATCH',
            )
          : undefined;
    if (!result) return;
    reset();
    setFilter('');
    choose('');
    await query.refetch();
    action.setNotice(deactivate ? 'Branch deactivated.' : 'Branch saved.');
  }
  async function saveAccess() {
    if (!member || member.protected || !changed) return;
    const result = await action.submit<BranchAccessDirectory>(directory, {
      userId: member.userId,
      version: member.version,
      branchIds: selected,
    });
    if (!result) return;
    setMember(result.items.find((m) => m.userId === member.userId));
    await query.refetch();
    action.setNotice('Branch access updated for ' + member.name + '.');
  }
  return (
    <div className="stack master-entry">
      <PageHeading
        title="Branch Info"
        subtitle={company.legalName}
        actions={
          can('platform.branch.create') && (
            <Button
              disabled={action.working}
              onClick={() => {
                reset();
                setEdit('new');
                setCode('BR-' + crypto.randomUUID().slice(0, 6).toUpperCase());
              }}
            >
              <Plus size={16} /> New branch
            </Button>
          )
        }
      />
      {action.feedback}
      {query.error && <Failure error={query.error} />}
      {query.isLoading && <Notice title="Loading branches…" />}
      {query.data && (
        <>
          <div className={styles.layout}>
            <div className="stack">
              <Panel
                title="Branches"
                icon={<Building2 size={17} />}
                aside={<span>{active.length} active</span>}
              >
                {(edit ?? deactivate) && (
                  <form
                    className={styles.editor}
                    onSubmit={(event) => {
                      void saveBranch(event);
                    }}
                  >
                    {deactivate ? (
                      <label>
                        Reason for deactivating {deactivate.code}
                        <input
                          required
                          minLength={5}
                          maxLength={500}
                          value={reason}
                          onChange={(e) => {
                            setReason(e.target.value);
                          }}
                        />
                      </label>
                    ) : (
                      <>
                        <label>
                          Branch code
                          <input
                            required
                            disabled={edit !== 'new'}
                            pattern="[A-Za-z0-9_\-]+"
                            minLength={2}
                            maxLength={64}
                            value={code}
                            onChange={(e) => {
                              setCode(e.target.value.toUpperCase());
                            }}
                          />
                        </label>
                        <label>
                          Branch name
                          <input
                            required
                            minLength={2}
                            maxLength={200}
                            value={name}
                            placeholder="Branch or office name"
                            onChange={(e) => {
                              setName(e.target.value);
                            }}
                          />
                        </label>
                      </>
                    )}
                    <div className="actions">
                      <Button type="submit" disabled={action.working}>
                        {deactivate ? 'Confirm deactivation' : 'Save branch'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={action.working}
                        onClick={reset}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                )}
                {!branches.length && (
                  <p className="ticket-inset muted">Add a branch to start assigning staff.</p>
                )}
                {branches.length > 0 && (
                  <label className="ticket-inset stack">
                    Search branches
                    <input
                      type="search"
                      placeholder="Branch name or code"
                      value={filter}
                      onChange={(e) => {
                        setFilter(e.target.value);
                      }}
                    />
                  </label>
                )}
                {branches.length > 0 && visible.length === 0 && (
                  <p className="ticket-inset muted" role="status">
                    No matching branches.
                  </p>
                )}
                {visible.map((b) => {
                  const count = items.filter((m) => m.branchIds.includes(b.id)).length;
                  return (
                    <div className={styles.row} key={b.id}>
                      <div className={styles.copy}>
                        <strong>{b.name}</strong>
                        <span>
                          {b.code} · {count} assigned
                        </span>
                      </div>
                      <Status value={b.status} />
                      {b.status === 'active' && (
                        <div className="actions">
                          {can('platform.branch.update') && (
                            <Button
                              variant="outline"
                              disabled={action.working}
                              onClick={() => {
                                reset();
                                setEdit(b);
                                setCode(b.code);
                                setName(b.name);
                              }}
                            >
                              Edit
                            </Button>
                          )}
                          {can('platform.branch.deactivate') && (
                            <button
                              className="text-link"
                              disabled={action.working || count > 0 || active.length <= 1}
                              title={
                                count
                                  ? 'Reassign staff before deactivating'
                                  : active.length === 1
                                    ? 'Keep one active branch'
                                    : 'Deactivate branch'
                              }
                              onClick={() => {
                                reset();
                                setDeactivate(b);
                              }}
                            >
                              Deactivate
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </Panel>
              {can('accounting.ledger.read') && (
                <Panel title="Consolidated reports" aside={<span>All branches</span>}>
                  <div className={styles.links}>
                    {(
                      [
                        ['Trial Balance', 'trial-balance'],
                        ['Balance Sheet', 'balance-sheet'],
                        ['Income & Expense', 'profit-loss'],
                        ['Cash Book', 'cash-book'],
                      ] as const
                    ).map(([title, path]) => (
                      <WorkspaceLink key={path} href={base + '/' + path}>
                        {title}
                        <ArrowUpRight size={14} />
                      </WorkspaceLink>
                    ))}
                  </div>
                </Panel>
              )}
            </div>
            <Panel
              title="Staff access"
              icon={<Users size={17} />}
              aside={<span>{items.length} staff</span>}
            >
              <div className={styles.staff}>
                <SearchSelect
                  label="Staff member"
                  placeholder="Search by name"
                  value={member?.userId}
                  options={items.map((m) => ({ id: m.userId, label: m.name, detail: scope(m) }))}
                  disabled={action.working}
                  onSelect={choose}
                  allowClear
                />
                {member ? (
                  <>
                    <div className={styles.summary}>
                      <span>Current access</span>
                      <strong>{scope(member)}</strong>
                    </div>
                    {member.protected ? (
                      <p className={styles.lock}>
                        <LockKeyhole size={16} />
                        Administrator access is protected.
                      </p>
                    ) : (
                      <>
                        <fieldset className={styles.choices} disabled={action.working}>
                          <legend>Assigned branches</legend>
                          {active.map((b) => (
                            <label key={b.id}>
                              <input
                                type="checkbox"
                                checked={selected.includes(b.id)}
                                onChange={(e) => {
                                  setSelected(
                                    e.target.checked
                                      ? [...selected, b.id]
                                      : selected.filter((id) => id !== b.id),
                                  );
                                }}
                              />
                              <span>{b.name}</span>
                              <small>{b.code}</small>
                            </label>
                          ))}
                        </fieldset>
                        {changed && !selected.length ? (
                          <Notice title="Removing all branches blocks access" tone="error">
                            This user will have no branch access until you assign a branch again.
                          </Notice>
                        ) : (
                          <p className="muted">
                            Staff can work only in the selected branches, within their existing
                            permissions. Reports and balances follow the selected branch.
                          </p>
                        )}
                        {removesRole && (
                          <Notice title="Branch roles will be revoked" tone="error">
                            Roles for the removed branches do not transfer to another branch.
                          </Notice>
                        )}
                        <div className="actions">
                          <Button
                            disabled={!changed || action.working}
                            onClick={() => void saveAccess()}
                          >
                            <Check size={16} />
                            {changed && !selected.length
                              ? 'Block branch access'
                              : 'Save assignment'}
                          </Button>
                          <Button
                            variant="outline"
                            disabled={action.working}
                            onClick={() => {
                              choose('');
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <p className="muted">
                    Choose a staff member to assign one or more branches. Existing company-wide
                    access stays in place until you save an assignment.
                  </p>
                )}
              </div>
              <div className={styles.roster}>
                {items.map((m) => (
                  <button
                    type="button"
                    key={m.userId}
                    onClick={() => {
                      choose(m.userId);
                    }}
                    aria-pressed={member?.userId === m.userId}
                    disabled={action.working}
                  >
                    <span>{m.name}</span>
                    <span>
                      {m.protected && <LockKeyhole size={13} />}
                      {scope(m)}
                    </span>
                  </button>
                ))}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

export function BranchHome({ base }: { base: string }) {
  const { caps, company } = useCompany();
  const branches = useCompanyQuery<{ items: { id: string; code: string; name: string }[] }>(
    'me/branches',
  );
  const allowed = branches.data?.items.filter((b) => caps.sectionAccess?.branchIds?.includes(b.id));
  return (
    <div className="stack">
      <PageHeading title="My branches" subtitle={company.legalName} />
      {branches.error && <Failure error={branches.error} />}
      {allowed?.length ? (
        <Panel title="Assigned branches">
          {allowed.map((b) => (
            <div key={b.id} className={styles.row}>
              <strong>{b.name}</strong>
              {b.code}
            </div>
          ))}
          {caps.permissions.includes('travel.ticketing.read') && (
            <div className={styles.links}>
              <WorkspaceLink href={base + '/ticketing'}>
                Receipt history <ArrowUpRight size={14} />
              </WorkspaceLink>
            </div>
          )}
        </Panel>
      ) : (
        !branches.isLoading && (
          <Notice title="No active branch">
            Ask your company administrator to assign a branch.
          </Notice>
        )
      )}
    </div>
  );
}
