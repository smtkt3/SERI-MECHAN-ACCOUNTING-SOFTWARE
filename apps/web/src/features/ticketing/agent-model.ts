import type { TicketParty } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';

export function agentStatus(agent: TicketParty) {
  if (!agent.active) return 'Inactive';
  if (typeof agent.availableCredit === 'string' && dec(agent.availableCredit).lt(0))
    return 'Over limit';
  if (dec(agent.overdue || '0').gt(0)) return 'Overdue';
  return 'Active';
}
export function utilization(agent: TicketParty) {
  if (!agent.creditLimit || !agent.outstanding || !dec(agent.creditLimit).gt(0)) return null;
  return dec(agent.outstanding).times('100').div(agent.creditLimit).toFixed(1);
}
export function safePhone(value: string | null) {
  const clean = value?.replace(/[\s()-]/g, '');
  return clean && /^\+?[0-9]{6,16}$/.test(clean) ? 'tel:' + clean : undefined;
}
