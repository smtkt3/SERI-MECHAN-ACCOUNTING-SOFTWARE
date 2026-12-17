import type { ServiceSetup, ServiceTemplate, ServiceReport } from '@erp/contracts';

// The display company has no matching ledger, staff accounts or command routes.
const sampleId = (suffix: string) => 'fefefefe-0000-7000-8018-' + suffix.padStart(12, '0');
const visa: ServiceTemplate = {
  id: sampleId('1'),
  revision: 1,
  name: 'Visa Processing',
  prefix: 'VISA',
  active: true,
  recognition: 'gross',
  position: 1,
  accounts: { receivable: sampleId('2'), income: sampleId('3') },
  fields: [
    {
      key: sampleId('4'),
      type: 'text',
      label: 'Applicant name',
      required: true,
      print: true,
      options: [],
    },
    {
      key: sampleId('5'),
      type: 'text',
      label: 'Destination country',
      required: true,
      print: true,
      options: [],
    },
    {
      key: sampleId('6'),
      type: 'date',
      label: 'Application date',
      required: false,
      print: true,
      options: [],
    },
  ],
};

export function voucherExample(view?: string) {
  switch (view) {
    case 'setup':
      return {
        walkthrough: true,
        templates: [visa],
        accounts: [
          { id: sampleId('2'), name: 'Service receivables', code: 'EX-AR', kind: 'asset' },
          { id: sampleId('3'), name: 'Service income', code: 'EX-SALES', kind: 'income' },
        ],
        reviewers: [],
        parties: [],
        globalRouting: true,
      } satisfies ServiceSetup & { walkthrough: true };
    case 'menu':
      return [{ id: visa.id, name: visa.name, prefix: visa.prefix }];
    case 'register':
      return { items: [], nextCursor: null };
    case 'report':
      return {
        items: [
          {
            id: visa.id,
            name: visa.name,
            count: 0,
            sale: '0',
            cost: '0',
            margin: '0',
            tax: '0',
            income: '0',
            due: '0',
            payable: '0',
            paid: '0',
            received: '0',
          },
        ],
      } satisfies ServiceReport;
    default:
      return undefined;
  }
}
