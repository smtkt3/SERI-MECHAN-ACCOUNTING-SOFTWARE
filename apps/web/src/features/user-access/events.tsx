'use client';
import { edition } from '@/shared/edition';

import { unmatchedSchemaMessage } from '@/shared/form-validation';

import { useState, type SubmitEvent } from 'react';
import {
  workspaceWorkflows,
  workspaceEventFieldsSchema,
  type WorkspaceEvent,
  type WorkspaceWorkflow,
  type OffsetPaginatedResult,
  type SecurityAuditEventDto,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { AccessPages, AccessTable, useAccessAction } from './controls';
import { workflows } from './workflows';

const path = 'workspace-events';
interface EventEdit {
  saved?: WorkspaceEvent;
  name: string;
  workflow: WorkspaceWorkflow | null;
}

export function EventsPage() {
  const { caps, company, timezone } = useCompany();
  const [activity, setActivity] = useState(false);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);
  const [auditAction, setAuditAction] = useState('');
  const [edit, setEdit] = useState<EventEdit>();
  const mutation = useAccessAction();
  const canAudit = caps.permissions.includes('security.audit.read');
  const canManage =
    caps.permissions.includes('identity.role.assign') && !caps.roles.includes('external_auditor');
  const labels = useCompanyQuery<OffsetPaginatedResult<WorkspaceEvent>>(path, {
    linked: 'true',
    limit: '100',
  });
  const custom = useCompanyQuery<OffsetPaginatedResult<WorkspaceEvent>>(
    path,
    {
      linked: 'false',
      search: filter.trim(),
      page: String(page),
      limit: '25',
    },
    !activity,
  );
  const audit = useCompanyQuery<OffsetPaginatedResult<SecurityAuditEventDto>>(
    'security-audit-events',
    {
      action: auditAction,
      page: String(auditPage),
      limit: '25',
    },
    activity && canAudit,
  );
  const catalog = workspaceWorkflows.flatMap((workflow) => {
    const saved = labels.data?.items.find((item) => item.workflow === workflow);
    const entry = { saved, workflow, name: saved?.name ?? workflows[workflow].title };
    const searchable = [entry.name, workflow, saved?.id ?? '', workflows[workflow].title]
      .join(' ')
      .toLowerCase();
    return searchable.includes(filter.trim().toLowerCase()) ? [entry] : [];
  });
  const timestamp = new Intl.DateTimeFormat(edition.locale, {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit) return;
    const parsed = workspaceEventFieldsSchema.safeParse({
      name: edit.name,
      workflow: edit.workflow,
    });
    if (!parsed.success) {
      mutation.setNotice(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    const id = edit.saved?.id;
    const data = id && edit.saved ? { ...parsed.data, version: edit.saved.version } : parsed.data;
    if (
      await mutation.submit<WorkspaceEvent>(
        id ? path + '/' + id : path,
        data,
        id ? 'PATCH' : 'POST',
      )
    ) {
      setEdit(undefined);
      mutation.setNotice('Event saved.');
    }
  }

  return (
    <div className="stack access-page">
      <PageHeading
        title="Events"
        subtitle={company.legalName}
        actions={
          canManage &&
          !activity && (
            <Button
              onClick={() => {
                setEdit({ name: '', workflow: null });
              }}
            >
              New event
            </Button>
          )
        }
      />
      {canAudit && (
        <div className="actions" aria-label="Event views">
          <Button
            variant={activity ? 'outline' : 'primary'}
            aria-pressed={!activity}
            onClick={() => {
              setActivity(false);
            }}
          >
            Event catalog
          </Button>
          <Button
            variant={activity ? 'primary' : 'outline'}
            aria-pressed={activity}
            onClick={() => {
              setActivity(true);
              setEdit(undefined);
            }}
          >
            Security activity
          </Button>
        </div>
      )}
      {mutation.feedback}
      {!activity && (
        <>
          {edit && (
            <Panel title={edit.saved ? 'Edit event' : 'New event'}>
              <form
                onSubmit={(event) => {
                  void save(event);
                }}
              >
                <div className="ticket-fields">
                  <label>
                    Event ID <input readOnly value={edit.saved?.id ?? 'Assigned on save'} />
                  </label>
                  <label>
                    Event name{' '}
                    <input
                      autoComplete="off"
                      required
                      maxLength={120}
                      data-validation-field="name"
                      value={edit.name}
                      onChange={(event) => {
                        setEdit({ ...edit, name: event.target.value });
                      }}
                    />
                  </label>
                  <label>
                    Linked workflow
                    <select
                      data-validation-field="workflow"
                      value={edit.workflow ?? ''}
                      onChange={(event) => {
                        const workflow =
                          workspaceWorkflows.find((key) => key === event.target.value) ?? null;
                        setEdit({ ...edit, workflow });
                      }}
                    >
                      <option value="">None</option>
                      {workspaceWorkflows.map((workflow) => (
                        <option
                          key={workflow}
                          value={workflow}
                          disabled={labels.data?.items.some(
                            (label) => label.workflow === workflow && label.id !== edit.saved?.id,
                          )}
                        >
                          {workflows[workflow].title}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="ticket-action-row">
                  <Button type="submit" disabled={mutation.working}>
                    Save event
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={mutation.working}
                    onClick={() => {
                      setEdit(undefined);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Panel>
          )}
          <Panel title="Event catalog">
            <div className="ticket-fields">
              <label>
                Search events{' '}
                <input
                  type="search"
                  maxLength={120}
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    setPage(1);
                  }}
                />
              </label>
            </div>
            {Boolean(labels.error ?? custom.error) && (
              <Failure error={labels.error ?? custom.error} />
            )}
            {(labels.isPending || custom.isPending) && <Notice title="Loading events" />}
            {labels.data &&
              custom.data &&
              (!catalog.length && !custom.data.items.length ? (
                <p className="ticket-inset muted">No matching events.</p>
              ) : (
                <AccessTable
                  title="Events data list"
                  columns={['Event', 'ID or workflow code', 'Linked workflow', 'Actions']}
                >
                  {catalog.map((entry) => (
                    <tr key={entry.workflow}>
                      <th scope="row">{entry.name}</th>
                      <td className="mono">{entry.saved?.id ?? entry.workflow}</td>
                      <td>{workflows[entry.workflow].title}</td>
                      <td>
                        {canManage && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEdit(entry);
                            }}
                          >
                            Edit {entry.name}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {custom.data.items.map((entry) => (
                    <tr key={entry.id}>
                      <th scope="row">{entry.name}</th>
                      <td className="mono">{entry.id}</td>
                      <td>—</td>
                      <td>
                        {canManage && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEdit({ saved: entry, name: entry.name, workflow: null });
                            }}
                          >
                            Edit {entry.name}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </AccessTable>
              ))}
            <AccessPages pagination={custom.data?.pagination} onPage={setPage} />
          </Panel>
        </>
      )}
      {activity && canAudit && (
        <Panel title="Security activity">
          <div className="ticket-fields">
            <label>
              Action
              <select
                value={auditAction}
                onChange={(event) => {
                  setAuditAction(event.target.value);
                  setAuditPage(1);
                }}
              >
                <option value="">All security actions</option>
                {[
                  'workspace_event.created',
                  'workspace_event.updated',
                  'invitation.created',
                  'invitation.cancelled',
                  'role.assigned',
                  'role.revoked',
                ].map((value) => (
                  <option key={value} value={value}>
                    {value.replaceAll('_', ' ').replace('.', ' ')}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {audit.error && <Failure error={audit.error} />}
          {audit.isPending && <Notice title="Loading security activity" />}
          {audit.data?.items.length === 0 && (
            <p className="ticket-inset muted">No matching security events.</p>
          )}
          {!!audit.data?.items.length && (
            <AccessTable
              title="Security activity"
              columns={['Time', 'Action', 'Outcome', 'Target', 'Reference']}
            >
              {audit.data.items.map((event) => (
                <tr key={event.id}>
                  <td>{timestamp.format(new Date(event.occurredAt))}</td>
                  <th scope="row">{event.action}</th>
                  <td>{event.outcome}</td>
                  <td>{event.targetType.replaceAll('_', ' ')}</td>
                  <td className="mono">{event.correlationId}</td>
                </tr>
              ))}
            </AccessTable>
          )}
          <AccessPages pagination={audit.data?.pagination} onPage={setAuditPage} />
        </Panel>
      )}
    </div>
  );
}
