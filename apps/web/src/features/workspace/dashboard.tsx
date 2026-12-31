'use client';
import { allowsSection } from '@erp/contracts';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { ArrowRight, ClipboardCheck, FilePlus2 } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import type { LedgerManagementReport } from '@erp/contracts';
import { localDay, summaryMoney } from '@/shared/format';
import type { Readiness } from '@/entities/workspace';
import { Failure, Notice, Panel, PageHeading, Status } from '@/shared/ui';

const checks: Record<string, string> = {
  INTERNAL_POLICY_APPROVAL: 'Record internal approval of the company accounting policy',
  PROFESSIONAL_ACCOUNTANT_APPROVAL: 'Record professional accountant sign-off for the company',
  OPEN_FISCAL_CALENDAR: 'Configure an open accounting period for the relevant dates',
  REQUIRED_CONTROL_ACCOUNTS: 'Configure and verify the required control accounts',
};
export function Dashboard({ base, readinessOnly }: { base: string; readinessOnly: boolean }) {
  const { company, caps, timezone } = useCompany();
  const permitted =
    caps.permissions.includes('accounting.configuration.read') &&
    allowsSection(caps.sectionAccess, '/readiness');
  const journal =
    caps.permissions.includes('accounting.journal.create') &&
    allowsSection(caps.sectionAccess, '/journals', 'create');
  const ledger =
    caps.permissions.includes('accounting.ledger.read') &&
    allowsSection(caps.sectionAccess, '/cash-book');
  // The complete cash book includes ticket costs. Keep restricted reviewers on their work queue.
  const showCash = ledger && !readinessOnly && caps.permissions.includes('travel.ticketing.cost');
  const [today, setDay] = useState(() => localDay(timezone));
  const cash = useCompanyQuery<LedgerManagementReport>(
    'accounting/ledger/management',
    { view: 'cash-book', from: today, to: today, limit: '1' },
    showCash,
  );
  const approvals =
    caps.permissions.includes('accounting.journal.approve') &&
    allowsSection(caps.sectionAccess, '/approvals');
  const query = useCompanyQuery<Readiness>('accounting/configuration/readiness', {}, permitted);
  const blockers = query.data?.checks.filter(
    (item) => item.severity === 'blocking' && !item.passed,
  );
  return (
    <div className="stack">
      <PageHeading
        title={readinessOnly ? 'Accounting Setup' : 'Dashboard'}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          !readinessOnly && journal ? (
            <Button asChild>
              <WorkspaceLink href={base + '/journals/new'}>
                <FilePlus2 size={16} /> New journal
              </WorkspaceLink>
            </Button>
          ) : undefined
        }
      />
      {showCash && (
        <Panel title="Cash & Bank Balance">
          <label>
            Balance as of
            <DateInput
              type="date"
              value={today}
              onChange={(e) => {
                if (e.target.value) setDay(e.target.value);
              }}
            />
          </label>
          {cash.error ? (
            <Failure error={cash.error} />
          ) : cash.data?.cashClosing !== undefined ? (
            <>
              <strong>
                {company.baseCurrency} {summaryMoney(cash.data.cashClosing, company.baseCurrency)}
              </strong>{' '}
              · {today}
              <p>
                <WorkspaceLink
                  className="text-link"
                  href={base + '/cash-book?from=' + today + '&to=' + today}
                >
                  View account balances and journals
                </WorkspaceLink>
              </p>
            </>
          ) : (
            <Notice title="Loading cash balances" />
          )}
          <p>Ticket receivables and supplier payables require travel reporting access.</p>
        </Panel>
      )}
      {permitted ? (
        query.error ? (
          <Failure error={query.error} />
        ) : query.isPending ? (
          <Notice title="Checking accounting setup" />
        ) : blockers?.length ? (
          <Notice title="Accounting setup incomplete" tone="warning">
            Company configuration and professional sign-off are separate from journal approval.
          </Notice>
        ) : (
          <Notice title="No blocking configuration checks reported" tone="success" />
        )
      ) : (
        <Notice title="Accounting setup is restricted">
          Your role can use the available company actions below.
        </Notice>
      )}
      <div className="split">
        {permitted && query.data && (
          <Panel
            title="Company accounting controls"
            aside={<ClipboardCheck size={17} aria-hidden="true" />}
          >
            <div className="table-region">
              <table>
                <thead>
                  <tr>
                    <th>Requirement</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.checks.map((item) => (
                    <tr key={item.code}>
                      <td>{checks[item.code] ?? item.code.toLowerCase().replaceAll('_', ' ')}</td>
                      <td>
                        <Status
                          value={
                            item.passed
                              ? 'complete'
                              : item.severity === 'blocking'
                                ? 'pending'
                                : 'review'
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}
        {!readinessOnly && (
          <Panel title="Available work">
            <ul className="list-actions">
              {journal && (
                <li>
                  <WorkspaceLink href={base + '/journals/new'}>
                    Prepare a journal <ArrowRight size={15} />
                  </WorkspaceLink>
                </li>
              )}
              {approvals && (
                <li>
                  <WorkspaceLink href={base + '/approvals'}>
                    Review submitted journals <ArrowRight size={15} />
                  </WorkspaceLink>
                </li>
              )}
              {ledger && (
                <>
                  <li>
                    <WorkspaceLink href={base + '/posted'}>
                      Find a posted journal <ArrowRight size={15} />
                    </WorkspaceLink>
                  </li>
                  <li>
                    <WorkspaceLink href={base + '/ledger'}>
                      Open General Ledger <ArrowRight size={15} />
                    </WorkspaceLink>
                  </li>
                  <li>
                    <WorkspaceLink href={base + '/trial-balance'}>
                      Open trial balance <ArrowRight size={15} />
                    </WorkspaceLink>
                  </li>
                </>
              )}
              {!journal && !approvals && !ledger && (
                <li className="panel-body muted">
                  Your role has no journal or ledger capabilities for this company.
                </li>
              )}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}
