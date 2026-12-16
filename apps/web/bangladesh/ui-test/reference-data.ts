import { ticketReceiptOptionsSchema, type TicketLookups } from '@erp/contracts';

// UI-only lookup choices. They have no corresponding IDs in either installation.
const branch = 'fefefefe-0000-7000-8010-000000004868';
const sector = 'fefefefe-0000-7000-8011-000000004868';
const carrier = 'fefefefe-0000-7000-8012-000000004868';
export const receiptOptions = ticketReceiptOptionsSchema.parse({
  sources: [
    {
      id: 'fefefefe-0000-7000-8013-000000004868',
      kind: 'source',
      name: 'Test source',
      code: 'TEST',
      sector: null,
    },
  ],
  routes: [
    {
      id: 'fefefefe-0000-7000-8014-000000004868',
      kind: 'route',
      name: 'DAC/CGP · BG',
      code: 'DAC-CGP-BG',
      sector: 'DAC/CGP',
      details: { sectorId: sector, carrierId: carrier },
    },
  ],
  sectors: [
    {
      id: sector,
      kind: 'sector',
      code: 'DAC-CGP',
      name: 'DAC/CGP',
      sector: null,
      details: { flightType: 'domestic' },
    },
  ],
  carriers: [{ id: carrier, kind: 'carrier', code: 'BG', name: 'BG', sector: null }],
});
export const lookups: TicketLookups = {
  currency: 'BDT',
  branches: [{ id: branch, name: 'Dhaka HQ', code: 'DAC' }],
  customers: [
    {
      id: 'fefefefe-0000-7000-8015-000000004868',
      kind: 'agent',
      code: 'TEST',
      name: 'Test agent',
      active: true,
      termsDays: 0,
      creditLimit: null,
      phone: null,
      outstanding: '0',
      overdue: '0',
      availableCredit: null,
      applicableCredits: '0',
    },
  ],
  suppliers: [],
  accounts: [
    {
      id: 'fefefefe-0000-7000-8016-000000004868',
      code: 'CASH',
      name: 'Test cash',
      method: 'cash',
      defaultCash: true,
    },
    { id: 'fefefefe-0000-7000-8017-000000004868', code: 'BANK', name: 'Test bank', method: 'bank' },
  ],
};
