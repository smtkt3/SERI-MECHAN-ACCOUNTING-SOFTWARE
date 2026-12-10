'use client';

import { useState } from 'react';
import {
  AccountClassificationSchema,
  AccountGroupCommandSchema,
  type AccountClassification,
  type AccountGroupDto,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Failure, Notice, Panel } from '@/shared/ui';
import { RegisterTable, useMasterSave } from './controls';

export const accountGroupPath = 'accounting/accounts/groups';
export const subgroupName = (subgroup: AccountGroupDto) =>
  subgroup.name + (subgroup.status === 'archived' ? ' (archived)' : '');
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
type SubgroupAction = 'rename' | 'move' | 'archive' | 'restore' | 'delete';

export function AccountSubgroups({
  subgroups,
  initialClassification,
  loading,
  error,
}: {
  subgroups: readonly AccountGroupDto[];
  initialClassification: AccountClassification;
  loading: boolean;
  error: unknown;
}) {
  const [classification, setClassification] = useState(initialClassification);
  const [newName, setNewName] = useState('');
  const [operation, setOperation] = useState<{ action: SubgroupAction; row: AccountGroupDto }>();
  const mutation = useMasterSave();
  const [issue, setIssue] = useState('');
  const rows = subgroups.filter((item) => item.classification === classification);
  const busy = mutation.working || loading || Boolean(error);

  function targets(source: AccountGroupDto) {
    return rows.filter((item) => item.id !== source.id && item.status === 'active');
  }

  async function save(input: unknown) {
    const parsed = AccountGroupCommandSchema.safeParse(input);
    setIssue(
      parsed.success
        ? ''
        : (parsed.error.issues[0]?.message ?? 'Check the reporting category details.'),
    );
    return parsed.success && mutation.save(accountGroupPath, parsed.data);
  }

  function actionButton(row: AccountGroupDto, action: SubgroupAction, label: string) {
    return (
      <Button
        type="button"
        variant="ghost"
        disabled={busy}
        aria-label={label + ' ' + row.name}
        onClick={() => {
          setOperation({ action, row });
        }}
      >
        {label}
      </Button>
    );
  }

  return (
    <Panel title="Manage Reporting Categories">
      {mutation.feedback}
      {issue && (
        <Notice title="Check the reporting category details" tone="error">
          {issue}
        </Notice>
      )}
      {Boolean(error) && <Failure error={error} />}
      {loading && <Notice title="Loading reporting categories" />}
      <div className="master-entry-controls">
        <form
          className="ticket-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void save({
              action: 'create',
              classification,
              name: newName,
            }).then((saved) => {
              if (saved) setNewName('');
            });
          }}
        >
          <label>
            Group Type
            <select
              aria-label="Group type for reporting categories"
              value={classification}
              disabled={mutation.working}
              onChange={(event) => {
                setClassification(AccountClassificationSchema.parse(event.target.value));
                setOperation(undefined);
              }}
            >
              {AccountClassificationSchema.options.map((type) => (
                <option key={type} value={type}>
                  {capitalize(type)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reporting Category name
            <input
              name="name"
              required
              maxLength={120}
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
              }}
            />
          </label>
          <div className="ticket-action-row">
            <Button type="submit" disabled={busy}>
              Add reporting category
            </Button>
          </div>
        </form>
        {operation && (
          <form
            className="ticket-fields"
            key={operation.row.id + operation.action}
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              void save({
                ...Object.fromEntries(new FormData(form)),
                action: operation.action,
                id: operation.row.id,
                version: operation.row.version,
              }).then((saved) => {
                if (saved) setOperation(undefined);
              });
            }}
          >
            {operation.action === 'rename' ? (
              <label>
                Rename {operation.row.name}
                <input name="name" defaultValue={operation.row.name} required maxLength={120} />
              </label>
            ) : operation.action === 'move' ? (
              <label>
                Move {operation.row.accountCount}{' '}
                {operation.row.accountCount === 1 ? 'account' : 'accounts'} from{' '}
                {operation.row.name}
                <select name="targetId" defaultValue="" required>
                  <option value="">Choose destination reporting category</option>
                  {targets(operation.row).map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>
                {capitalize(operation.action)} <strong>{operation.row.name}</strong>?
                {operation.action === 'archive' && ' Existing accounts keep their assignments.'}
              </p>
            )}
            <div className="ticket-action-row">
              <Button type="submit" disabled={busy}>
                Confirm {operation.action}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={mutation.working}
                onClick={() => {
                  setOperation(undefined);
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}
        {!loading && !error && rows.length === 0 && (
          <p className="ticket-inset muted">
            No reporting categories for {capitalize(classification)} yet.
          </p>
        )}
        {rows.length > 0 && (
          <RegisterTable
            title={capitalize(classification) + ' reporting categories'}
            headings={['Reporting Category', 'Accounts', 'Status', 'Actions']}
          >
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.name}</td>
                <td>{row.accountCount}</td>
                <td>{row.status === 'archived' ? 'Archived' : 'Active'}</td>
                <td>
                  {actionButton(row, 'rename', 'Rename')}
                  {row.status === 'active'
                    ? actionButton(row, 'archive', 'Archive')
                    : actionButton(row, 'restore', 'Restore')}
                  {row.accountCount > 0 &&
                    targets(row).length > 0 &&
                    actionButton(row, 'move', 'Move accounts')}
                  {row.accountCount === 0 && actionButton(row, 'delete', 'Delete')}
                </td>
              </tr>
            ))}
          </RegisterTable>
        )}
      </div>
    </Panel>
  );
}
