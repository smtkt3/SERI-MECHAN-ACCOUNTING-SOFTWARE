'use client';
import { ArrowRight, ClipboardCheck, FilePlus2 } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import type { Readiness } from '@/entities/workspace';
import { Failure, Notice, Panel, PageHeading, Status } from '@/shared/ui';

const checks: Record<string, string> = {
  INTERNAL_POLICY_APPROVAL: 'Record internal approval of the company accounting policy',
  PROFESSIONAL_ACCOUNTANT_APPROVAL: 'Record professional accountant sign-off for the company',
  OPEN_FISCAL_CALENDAR: 'Configure an open accounting period for the relevant dates',
  REQUIRED_CONTROL_ACCOUNTS: 'Configure and verify the required control accounts',
};
export function Dashboard({ base, readinessOnly }: { base: string; readinessOnly: boolean }) {
  const { company, caps } = useCompany();
  const permitted = caps.permissions.includes('accounting.configuration.read');
  const journal = caps.permissions.includes('accounting.journal.create');
  const ledger = caps.permissions.includes('accounting.ledger.read');
  const approvals = caps.permissions.includes('accounting.journal.approve');
  const query = useCompanyQuery<Readiness>('accounting/configuration/readiness', {}, permitted);
  const blockers = query.data?.checks.filter(
    (item) => item.severity === 'blocking' && !item.passed,
  );
  return (
    <div className="stack">
      <PageHeading
        title={readinessOnly ? 'Accounting readiness' : 'Workspace'}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          !readinessOnly && journal ? (
            <Button asChild>
              <a href={base + '/journals/new'}>
                <FilePlus2 size={16} /> New journal
              </a>
            </Button>
          ) : undefined
        }
      />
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
                  <a href={base + '/journals/new'}>
                    Prepare a journal <ArrowRight size={15} />
                  </a>
                </li>
              )}
              {approvals && (
                <li>
                  <a href={base + '/approvals'}>
                    Review submitted journals <ArrowRight size={15} />
                  </a>
                </li>
              )}
              {ledger && (
                <>
                  <li>
                    <a href={base + '/posted'}>
                      Find a posted journal <ArrowRight size={15} />
                    </a>
                  </li>
                  <li>
                    <a href={base + '/ledger'}>
                      Open General Ledger <ArrowRight size={15} />
                    </a>
                  </li>
                  <li>
                    <a href={base + '/trial-balance'}>
                      Open trial balance <ArrowRight size={15} />
                    </a>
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
