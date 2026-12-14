// Only confirmed mutation endpoints produce a notification. Some register reads also use POST.
export function savedMessage(path: string, method: string, result: unknown) {
  if (method === 'PATCH' || method === 'PUT') return 'Changes saved';
  if (method !== 'POST') return;
  if (path.endsWith('/post') || path === 'accounting/journal-workflows/direct') {
    return result && typeof result === 'object' && 'journalId' in result && result.journalId
      ? 'Transaction posted'
      : undefined;
  }
  if (path === 'travel/ticketing/documents') {
    return result && typeof result === 'object' && 'journalId' in result && result.journalId
      ? 'Transaction posted'
      : 'Document saved';
  }
  switch (path) {
    case 'accounting/journal-workflows':
    case 'accounting/journal-workflows/reversals':
      return 'Draft saved';
    case 'accounting/accounts':
    case 'accounting/accounts/groups':
    case 'accounting/financial-years':
    case 'accounting/exchange-rates/receipt':
    case 'assets/register':
    case 'operations/calendar':
    case 'finance/cheques':
    case 'travel/ticketing/vouchers':
    case 'travel/ticketing/masters':
    case 'travel/ticketing/masters/routine':
    case 'travel/ticketing/masters/routine/parties':
    case 'travel/ticketing/parties':
    case 'travel/ticketing/refunds':
    case 'travel/ticketing/receiving-accounts':
    case 'workspace-events':
      return 'Changes saved';
    default:
      return undefined;
  }
}

type Listener = (message: string, generation: string, companyId: string) => void;
const subscribers = new Set<Listener>();

export function onSaved(listener: Listener) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

export function notifySaved(
  path: string,
  method: string,
  result: unknown,
  generation: string,
  companyId: string,
) {
  const message = savedMessage(path, method, result);
  if (message)
    subscribers.forEach((listener) => {
      listener(message, generation, companyId);
    });
}
