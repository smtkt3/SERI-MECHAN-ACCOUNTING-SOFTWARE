import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { allowsSection, type TicketParty } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { visibleAmount } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { PrintRegister } from '@/features/master-entry/controls';
import { agentStatus } from './agent-model';
import { controlName } from './party-account';
import './agent-centre.css';

export function AgentDirectory({
  agents,
  base,
  edit,
  advance,
  available,
  canEdit,
  canCollect,
}: {
  agents: TicketParty[];
  base: string;
  edit: (p: TicketParty) => void;
  advance: (p: TicketParty) => void;
  available: Map<string, string> | undefined;
  canEdit: boolean;
  canCollect: boolean;
}) {
  const { company, caps } = useCompany();
  const [state, filter] = useState('');
  const rows = agents.filter((p) => !state || agentStatus(p) === state);
  return (
    <div className="agent-centre">
      <Panel
        title={'Agents · ' + company.baseCurrency}
        aside={
          <div className="actions">
            <select
              aria-label="Filter agents"
              value={state}
              onChange={(e) => {
                filter(e.target.value);
              }}
            >
              <option value="">All statuses</option>
              {['Active', 'Overdue', 'Over limit', 'Inactive'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            {allowsSection(caps.sectionAccess, '/master-entry/agent', 'print') && <PrintRegister />}
          </div>
        }
      >
        <div className="table-region" tabIndex={0} aria-label="Counterparty accounts">
          <table>
            <thead>
              <tr>
                <th>Agent</th>
                <th>Receivable account</th>
                <th>Terms</th>
                {['Credit limit', 'Outstanding', 'Overdue', 'Advance'].map((s) => (
                  <th className="amount" key={s}>
                    {s}
                  </th>
                ))}
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const status = agentStatus(p);
                const href =
                  base +
                  '/master-entry/agent?agent=' +
                  p.id +
                  '&search=' +
                  encodeURIComponent(p.code);
                return (
                  <tr key={p.id}>
                    <td>
                      <WorkspaceLink className="text-link" href={href}>
                        {p.name}
                      </WorkspaceLink>
                      <small>{p.code}</small>
                    </td>
                    <td>{p.control ? controlName(p.control) : '—'}</td>
                    <td>{p.termsDays} days</td>
                    <td className="amount">{visibleAmount(p.creditLimit)}</td>
                    <td className="amount">
                      <b>{visibleAmount(p.outstanding)}</b>
                    </td>
                    <td className="amount">{visibleAmount(p.overdue)}</td>
                    <td className="amount">
                      {visibleAmount(available ? (available.get(p.id) ?? '0') : null)}
                    </td>
                    <td>
                      <span className="agent-state" data-state={status}>
                        {status}
                      </span>
                    </td>
                    <td>
                      <div className="actions">
                        <WorkspaceLink className="text-link" href={href}>
                          Open
                        </WorkspaceLink>
                        {canEdit && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              edit(p);
                            }}
                          >
                            Edit
                          </Button>
                        )}
                        {canCollect && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              advance(p);
                            }}
                          >
                            Advance drafts
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <p className="panel-body muted">
            {agents.length || state
              ? 'No matching agents.'
              : 'No agents found. Add an agent or change the search.'}
          </p>
        )}
      </Panel>
    </div>
  );
}
