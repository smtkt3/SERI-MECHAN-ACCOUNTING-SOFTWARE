'use client';
import { useInboxSound } from '@/shared/use-sounds';
import { BellRing } from 'lucide-react';
import { allowsSection, payrollPermissions, type PayrollTask } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { Panel } from '@/shared/ui';

const labels: Record<PayrollTask['kind'], string> = {
  policy: 'Review payroll policy',
  review: 'Review payroll',
  additional: 'Additional payroll review',
  returned: 'Returned for correction',
  payment: 'Record outstanding payment',
  advance: 'Review salary advance',
  disburse: 'Record advance movement',
};
function useTasks() {
  const { caps } = useCompany();
  const can = (key: string) => allowsSection(caps.sectionAccess, key, 'post');
  const enabled =
    payrollPermissions.some((p) => caps.permissions.includes(p)) &&
    allowsSection(caps.sectionAccess, '/payroll');
  const tasks = useCompanyQuery<{ items?: PayrollTask[] }>(
    'business/payroll',
    { tab: 'tasks' },
    enabled,
    () => 15000,
  );
  return {
    ready: enabled && !!tasks.data && !tasks.error,
    error: enabled && tasks.error,
    items: (tasks.data?.items ?? []).filter((t) =>
      t.kind === 'policy'
        ? can('/settings#payroll')
        : t.kind === 'returned'
          ? allowsSection(caps.sectionAccess, '/payroll', 'create')
          : can('/payroll'),
    ),
  };
}
export function PayrollBell({ base }: { base: string }) {
  const { items, ready } = useTasks();
  useInboxSound(ready ? items.length : undefined);
  if (!items.length) return null;
  const label = 'Payroll tasks · ' + String(items.length) + ' waiting';
  return (
    <Button asChild variant="outline">
      <WorkspaceLink
        className="exception-bell"
        href={base + '/payroll'}
        title={label}
        aria-label={label}
      >
        <BellRing size={17} />
        <b aria-hidden="true">{items.length}</b>
      </WorkspaceLink>
    </Button>
  );
}
export function PayrollTasks({ base }: { base: string }) {
  const { items, error } = useTasks();
  if (error)
    return <p role="status">Payroll tasks could not refresh. Reopen Payroll Dashboard to retry.</p>;
  if (!items.length) return null;
  return (
    <Panel title={'Payroll tasks · ' + String(items.length)}>
      <div className="panel-body stack">
        {items.map((t) => (
          <WorkspaceLink
            className="text-link"
            key={t.kind + (t.id ?? '')}
            href={
              base +
              '/payroll/' +
              (t.kind === 'policy'
                ? 'settings'
                : t.kind === 'advance' || t.kind === 'disburse'
                  ? 'advances?task=' + (t.id ?? '')
                  : (t.id ?? ''))
            }
          >
            {labels[t.kind]}
            {t.period ? ' · ' + t.period : ''}
          </WorkspaceLink>
        ))}
      </div>
    </Panel>
  );
}
