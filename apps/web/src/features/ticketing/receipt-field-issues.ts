import { ApiError } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import type { FormIssue } from '@/shared/form-validation';

const fields = {
  accountingDate: 'Enter a valid entry date.',
  businessDate: 'Enter a valid entry date.',
  travelDate: 'Enter a valid travel date.',
  branchId: 'Select the issuing branch.',
  sourceId: 'Select the purchase source.',
  purchaseSource: 'Select the purchase source.',
  customerId: 'Select the billed customer.',
  customerPhone: 'Enter a customer phone number with 7 to 15 digits.',
  sector: 'Enter the sector.',
  pnr: 'Enter a PNR with 1 to 6 letters or digits.',
} as Record<string, string>;

export function receiptSchemaIssue(path: readonly PropertyKey[], message: string): FormIssue {
  const [group, index, name] = path;
  if (group === 'extraBookings' && typeof index === 'number') {
    const key = String(name);
    const target = key === 'purchaseSource' ? 'sourceId' : key;
    return {
      field: ['extraBookings', index, target],
      message: fields[target] ?? 'Check the details for this booking.',
    };
  }
  if (group === 'allocations' && typeof index === 'number') {
    return {
      field: path,
      message:
        name === 'itemId' ? 'Select an open receipt.' : 'Enter a positive allocation amount.',
    };
  }
  if (group === 'lines' && typeof index === 'number') {
    switch (name) {
      case 'issuer':
        // The issuer is inferred from the ticket number. Missing digits must never
        // mark an otherwise valid booking carrier or take focus away from its row.
        return {
          field: ['lines', index, 'ticketNumber'],
          message: 'Enter a ticket number with 8 to 13 digits.',
        };
      case 'carrier':
        return { field: 'carrier', message: 'Select the ticket carrier.' };
      case 'ticketNumber':
        return { field: path, message: 'Enter a ticket number with 8 to 13 digits.' };
      case 'passenger':
        return { field: path, message: 'Enter the passenger name.' };
      case 'cost':
      case 'sell':
        return { field: path, message: 'Must be above 0.' };
      case 'supplierTax':
        return { field: ['lines', index, 'cost'], message: 'Check the supplier cost and tax.' };
    }
  }
  if (group === 'payments' && typeof index === 'number') {
    if (name === 'accountId') return { field: path, message: 'Select a receiving account.' };
    if (name === 'valueDate')
      return { field: path, message: 'Enter the payment transaction date.' };
    if (name === 'reference') return { field: path, message: 'Enter a payment reference.' };
    if (name === 'amount') return { field: path, message: 'Enter a positive payment amount.' };
  }
  const nameKey = String(group);
  const aliases = { businessDate: 'accountingDate', purchaseSource: 'sourceId' } as Record<
    string,
    string
  >;
  return { field: aliases[nameKey] ?? path, message: fields[nameKey] ?? message };
}

export function receiptSaveIssue(
  error: unknown,
  dates: { accountingDate: string; businessDate: string },
  today: string,
  ticketCount: number,
): FormIssue | undefined {
  if (!(error instanceof ApiError)) return;
  switch (error.code) {
    case 'TICKET_COLLECTION_NOT_ENABLED':
      return {
        field: 'payments.0.accountId',
        message:
          error.detail ??
          'Nothing was posted. Ask Finance to enable payment posting for this ticket sale policy, then submit again.',
      };
    case 'TICKET_DATE_INELIGIBLE':
      return {
        field: 'accountingDate',
        message:
          dates.accountingDate > today || dates.businessDate > today
            ? 'Entry date must be on or before ' + accountingDay(today) + '.'
            : 'Choose an entry date allowed by the company’s accounting calendar.',
      };
    case 'POSTING_PERIOD_NOT_OPEN':
      return {
        field: 'accountingDate',
        message: 'Choose an entry date in an open accounting period.',
      };
    case 'JOURNAL_BACKDATE_REASON_REQUIRED':
    case 'JOURNAL_BACKDATE_PERMISSION_REQUIRED':
      return {
        field: 'accountingDate',
        message: 'Use today’s entry date or follow the approved backdating workflow.',
      };
    case 'TICKET_DIRECT_POLICY_INACTIVE':
    case 'TICKET_POLICY_REQUIRED':
      return {
        field: 'accountingDate',
        message: 'The entry date must be covered by an approved ticket posting policy.',
      };
    case 'TICKET_BRANCH_REQUIRED':
    case 'TICKET_BRANCH_INELIGIBLE':
    case 'TICKET_DIRECT_BRANCH_NOT_ENABLED':
      return { field: 'branchId', message: error.detail ?? 'Select an eligible issuing branch.' };
    case 'TICKET_WALK_IN_PHONE_MATCH':
      return {
        field: 'customerPhone',
        message: error.detail ?? 'Select the customer who matches this phone number.',
      };
    case 'TICKET_CREDIT_LIMIT_EXCEEDED':
    case 'TICKET_AGENT_HOLD':
    case 'TICKET_CUSTOMER_INELIGIBLE':
      return {
        field: 'customerId',
        message: error.detail ?? 'Check the selected billed customer.',
      };
    case 'TICKET_DUPLICATE_OCCURRENCE':
      if (ticketCount === 1)
        return {
          field: 'lines.0.ticketNumber',
          message: 'This ticket number is already recorded for this issuer.',
        };
      return;
    default:
      return;
  }
}
