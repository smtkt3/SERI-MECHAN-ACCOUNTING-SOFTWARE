export interface Field {
  name: string;
  kind:
    | 'text'
    | 'day'
    | 'month'
    | 'time'
    | 'money'
    | 'check'
    | 'select'
    | 'percent'
    | 'readonly'
    | 'email'
    | 'whole';
  options?: string[];
  required: boolean;
}
const field =
  (kind: Field['kind']) =>
  (name: string, required = false): Field => ({ kind, name, required });
export const text = field('text'),
  money = field('money'),
  day = field('day'),
  check = field('check'),
  month = field('month'),
  time = field('time'),
  percent = field('percent'),
  read = field('readonly'),
  email = field('email'),
  whole = field('whole');
export const choose = (name: string, options: string[], required = false): Field => ({
  kind: 'select',
  name,
  options,
  required,
});
export interface Section {
  name: string;
  fields: Field[];
}
export interface Sheet {
  key: string;
  sections: Section[];
  detail?: Section;
  note?: string;
}
export const section = (name: string, ...fields: Field[]): Section => ({ name, fields });
export const sheet = (key: string, ...sections: Section[]): Sheet => ({ key, sections });
const date = day('Entry date', true),
  note = text('Note'),
  reference = text('Reference'),
  account = text('Account', true),
  amount = money('Amount', true);
const person = text('Party', true),
  code = text('Code', true),
  name = text('Name', true),
  active = check('Active');
const service = choose(
  'Service',
  ['Ticket', 'Service fee', 'Commission', 'Hotel', 'Visa', 'Other'],
  true,
);
const bank = [text('Bank', true), text('Branch'), text('Account reference')];
const environment = choose('Environment', ['Sandbox', 'Production']);
const dates = [day('Effective from', true), day('Effective until')];
const coverage = choose('Scope', ['Company', 'Branch', 'Assigned records', 'Own records']);
const link = choose('Connection', ['Disabled', 'Test configuration']);
const accountFields = [
  text('Receivables'),
  text('Payables'),
  text('Sales'),
  text('Cost of sales'),
  text('Cash'),
  text('Bank'),
];
const partyInfo = [text('Address'), text('Phone'), email('Email')];
const funding = choose(
  'Method',
  ['Cash', 'Bank transfer', 'Cheque', 'Card', 'Mobile banking'],
  true,
);
const reg = text('Legal name', true);
const taxIdentity = [text('BIN'), text('e-TIN'), text('Registered address')];
export const taxForms: Record<string, Sheet> = {
  'tax-profile': {
    ...sheet(
      'Legal name',
      section('Business registration', reg, ...taxIdentity),
      section(
        'VAT registration',
        choose(
          'Registration status',
          ['Under review', 'Registered', 'Enlisted', 'Unregistered'],
          true,
        ),
        text('Commissionerate'),
        text('Division'),
        text('Circle'),
        text('Branch'),
        ...dates,
      ),
      section(
        'Review contact',
        text('Responsible person'),
        email('Email'),
        text('Evidence reference'),
        note,
      ),
    ),
    note: 'Registration details are for review only. Use test identifiers.',
  },
  'tax-rules': {
    ...sheet(
      'Treatment name',
      section(
        'Service and scope',
        text('Treatment name', true),
        service,
        choose('Supply', ['Domestic', 'International', 'Mixed', 'Other']),
        choose('Capacity', ['Agent', 'Principal', 'To review']),
        text('Service code'),
        text('Taxable base', true),
      ),
      section(
        'Treatment and evidence',
        choose(
          'Tax type',
          [
            'VAT',
            'VAT deducted at source (VDS)',
            'Income tax deducted at source (TDS)',
            'Supplementary duty',
          ],
          true,
        ),
        choose(
          'Treatment',
          ['Pending review', 'Taxable', 'Zero-rated', 'Exempt', 'Outside scope'],
          true,
        ),
        percent('Proposed rate'),
        ...dates,
        text('Law or SRO reference'),
        text('Ledger account'),
        text('Reviewer'),
      ),
    ),
    note: 'No preset rates. Finance must confirm the basis, rate and effective dates before use.',
  },
  'tax-invoices': {
    ...sheet(
      'Invoice reference',
      section(
        'Mushak 6.3 · Supplier',
        text('Invoice reference', true),
        day('Issue date', true),
        time('Issue time'),
        reg,
        text('Supplier BIN'),
        text('Supply address'),
      ),
      section(
        'Buyer and transaction',
        text('Buyer', true),
        text('Buyer BIN'),
        text('Buyer address'),
        text('Destination'),
        text('Ticket or voucher'),
        text('Transport reference'),
      ),
    ),
    detail: section(
      'Supply',
      text('Description', true),
      text('Unit'),
      whole('Quantity'),
      money('Unit price'),
      money('Value excl. VAT', true),
      money('SD'),
      percent('VAT rate'),
      money('VAT', true),
    ),
    note: 'Enter the reviewed amounts for each supply. No automatic tax assessment or invoice issuance.',
  },
  'vat-purchases': sheet(
    'Invoice reference',
    section(
      'Purchase evidence',
      text('Invoice reference', true),
      day('Purchase date', true),
      text('Supplier', true),
      text('Supplier BIN'),
      text('Address'),
      text('Challan reference'),
    ),
    section(
      'Input VAT',
      service,
      money('Value excl. VAT', true),
      money('VAT', true),
      money('Eligible input VAT'),
      text('Eligibility basis'),
      note,
    ),
  ),
  'vat-sales': sheet(
    'Invoice reference',
    section(
      'Sales evidence',
      text('Invoice reference', true),
      day('Issue date', true),
      text('Buyer', true),
      text('Buyer BIN'),
      text('Ticket reference'),
      service,
    ),
    section(
      'Output VAT',
      money('Value excl. VAT', true),
      money('SD'),
      money('VAT', true),
      text('Treatment reference'),
      note,
    ),
  ),
  'vat-notes': sheet(
    'Note number',
    section(
      'Correction',
      text('Note number', true),
      choose('Document', ['Credit note', 'Debit note'], true),
      day('Note date', true),
      text('Original invoice', true),
      person,
      text('Reason', true),
    ),
    section(
      'Adjustment',
      money('Change in value', true),
      money('Change in VAT', true),
      money('Change in SD'),
      reference,
    ),
  ),
  withholding: sheet(
    'Certificate reference',
    section(
      'Withholding evidence',
      text('Certificate reference', true),
      choose('Type', ['VDS · VAT', 'TDS · Income tax'], true),
      choose('Direction', ['Deducted by us', 'Deducted from us'], true),
      day('Deduction date', true),
      person,
      text('BIN or e-TIN'),
      text('Invoice reference'),
      service,
    ),
    section(
      'Deposit and supporting details',
      money('Basis', true),
      percent('Rate'),
      money('Withheld', true),
      day('Deposit date'),
      text('Treasury challan'),
      text('Legal reference'),
      note,
    ),
  ),
  'vat-return': {
    ...sheet(
      'Tax period',
      section(
        'Mushak 9.1 · Review worksheet',
        month('Tax period', true),
        text('BIN'),
        choose('Return type', ['Original', 'Revised']),
        text('Reviewer'),
      ),
      section(
        'Declared figures',
        money('Output VAT'),
        money('Eligible input VAT'),
        money('Increasing adjustments'),
        money('Decreasing adjustments'),
        money('Opening credit'),
        money('Payments'),
        text('Evidence reference'),
        note,
      ),
      section(
        'Reconciliation checks',
        check('Sales reviewed'),
        check('Purchases reviewed'),
        check('Withholding reviewed'),
        check('Adjustments reviewed'),
      ),
    ),
    note: 'Review worksheet only. Figures stay in this tab and cannot be filed with NBR.',
  },
};
function commercial(title: string, fields: Field[]): Sheet {
  return {
    ...sheet('Reference', section(title, text('Reference', true), date, person, ...fields, note)),
    detail: section('Service', text('Description', true), money('Cost'), money('Sell price', true)),
  };
}
function cash(direction: string): Sheet {
  return sheet(
    'Reference',
    section(
      direction,
      text('Reference', true),
      date,
      person,
      funding,
      text('Cash or bank account', true),
      account,
      amount,
      text('Payment reference'),
      note,
    ),
  );
}
function cheque(direction: string): Sheet {
  return sheet(
    'Cheque number',
    section(
      direction,
      text('Cheque number', true),
      day('Cheque date', true),
      person,
      amount,
      ...bank,
    ),
    section(
      'Settlement',
      date,
      text('Clearing account'),
      reference,
      day('Expected clearing'),
      note,
    ),
  );
}
const statement = [
  day('Statement date', true),
  money('Statement amount', true),
  money('Book amount', true),
  text('Evidence reference'),
  text('Variance reason'),
];
export const forms: Record<string, Sheet> = {
  ...taxForms,
  payroll: sheet(
    'Period',
    section('Payroll run', month('Period', true), day('Pay date', true), note),
  ),
  'payroll-settings': sheet(
    'Scheme',
    section(
      'Payroll settings',
      ...dates,
      text('Scheme', true),
      text('Treatment'),
      text('Payable account'),
    ),
  ),
  'approval-rules': sheet(
    'Workflow',
    section(
      'Approval rules',
      text('Workflow', true),
      text('Primary reviewer', true),
      text('Backup reviewer', true),
      text('Second reviewer'),
      check('Queue approval emails'),
    ),
  ),
  'voucher-builder': {
    ...sheet(
      'Service name',
      section(
        'Voucher identity',
        text('Service name', true),
        text('Invoice prefix', true),
        whole('Sidebar order'),
        active,
      ),
      section(
        'Accounting',
        text('Customer receivable', true),
        text('Income', true),
        text('Supplier cost'),
        text('Supplier payable'),
        text('Tax account'),
      ),
    ),
    detail: section(
      'Custom fields',
      text('Field label', true),
      choose('Input type', ['Text', 'Long text', 'Date', 'Number', 'Checkbox', 'Dropdown'], true),
      check('Required'),
      check('Print'),
    ),
  },
  services: {
    ...sheet(
      'Service',
      section(
        'Invoice',
        text('Service', true),
        date,
        text('Customer', true),
        text('Supplier'),
        reference,
        note,
      ),
    ),
    detail: section(
      'Service lines',
      text('Description', true),
      whole('Quantity', true),
      money('Unit selling', true),
      money('Unit cost'),
      money('Line tax'),
    ),
  },
  receipt: {
    ...sheet(
      'PNR',
      section(
        'Receipt details',
        read('Receipt no.'),
        check('Walk-in customer'),
        date,
        read('Fiscal year'),
        day('Travel date', true),
        text('Source', true),
      ),
      section(
        'Agent and itinerary',
        text('Agent', true),
        read('Credit limit'),
        money('Margin'),
        text('Route', true),
        read('Sector'),
        read('Type'),
        read('Carrier'),
        text('PNR'),
        read('Tickets'),
        text('Tax invoice'),
        note,
      ),
      section(
        'Route pricing',
        money('Fare'),
        percent('Commission'),
        money('Net'),
        money('Tax'),
        read('Cost'),
        money('Sell'),
      ),
      section(
        'Sub total',
        read('Tax total'),
        read('Costing'),
        read('Selling'),
        money('Luggage fare'),
        money('Reissue'),
        read('Net total'),
        money('Advance'),
        read('Balance'),
        text('Account'),
      ),
      section(
        'Bank details',
        check('Card'),
        day('Bank transaction date'),
        money('Bank cost'),
        text('Bank cost account'),
      ),
    ),
    detail: section(
      'Ticket',
      choose('Type', ['Adult', 'Child', 'Infant'], true),
      text('Ticket no.', true),
      choose('Prefix', ['Mr', 'Ms', 'Mrs', 'Miss', 'Master', 'Dr']),
      text('PAX name'),
      money('Cost price', true),
      money('Sell price', true),
    ),
  },
  'receipt-voucher': {
    ...sheet(
      'Receipt',
      section(
        'Voucher details',
        read('Voucher no.'),
        date,
        read('Fiscal year'),
        choose('Direction', ['Receive', 'Payment'], true),
      ),
      section(
        'Receive Voucher information',
        text('Receipt', true),
        check('Cash'),
        day('Issue date'),
        day('Travel date'),
        text('Source'),
        text('Agent'),
        text('Route'),
        text('PNR'),
        whole('Tickets'),
        money('Cost price'),
        money('Sell price'),
        reference,
        ...partyInfo,
        text('Receipt note'),
      ),
      section('Balances', money('Net total', true), money('Paid'), read('Due'), note),
    ),
    detail: section(
      'Payment',
      funding,
      text('Receive account', true),
      amount,
      text('Payment note'),
    ),
  },
  refund: sheet(
    'Ticket no.',
    section(
      'Original ticket',
      text('Ticket no.', true),
      date,
      text('Receipt'),
      text('PNR'),
      person,
      money('Sell price', true),
      money('Paid', true),
    ),
    section(
      'Refund terms',
      choose('Refund type', ['Partial', 'Full'], true),
      money('Refund value', true),
      money('Supplier refund amount'),
      money('Airline penalty'),
      choose('Penalty paid by', ['Customer', 'Agency'], true),
      money('Agency fee'),
      text('Reason', true),
      reference,
      note,
    ),
  ),
  'sabre-imports': {
    ...sheet(
      'PNR',
      section(
        'Booking preview',
        text('PNR', true),
        day('Issue date', true),
        day('Travel date'),
        text('Airline'),
        text('Route'),
        text('Source'),
      ),
    ),
    detail: section(
      'Ticket',
      text('Ticket no.', true),
      text('Passenger'),
      money('Fare'),
      money('Taxes'),
    ),
    note: 'Manual preview. No Sabre connection or file transfer.',
  },
  'contra-vouchers': sheet(
    'Reference',
    section(
      'Transfer',
      text('Reference', true),
      date,
      text('From account', true),
      text('To account', true),
      amount,
      note,
    ),
  ),
  'hotel-invoices': commercial('Hotel invoice', [
    text('Hotel', true),
    day('Check-in', true),
    day('Check-out', true),
    text('Guest'),
    text('Room type'),
  ]),
  'incentive-invoices': commercial('Incentive invoice', [
    text('Airline'),
    day('From'),
    day('To'),
    text('Contract'),
  ]),
  quotations: commercial('Quotation', [day('Valid until'), text('Route'), text('Contact')]),
  journals: {
    ...sheet(
      'Reference',
      section(
        'Journal details',
        text('Reference', true),
        date,
        text('Narration', true),
        read('Fiscal year'),
      ),
    ),
    detail: section('Line', account, text('Description'), money('Debit'), money('Credit')),
  },
  'payment-vouchers': cash('Paid to'),
  'receive-vouchers': cash('Received from'),
  'supplier-payments': {
    ...cash('Supplier settlement'),
    detail: section(
      'Allocation',
      text('Invoice or ticket', true),
      money('Outstanding', true),
      money('Allocated', true),
    ),
  },
  'cheque-deposit': cheque('Deposit to bank'),
  'cheque-payment': cheque('Issue cheque'),
  'cheque-receive': cheque('Receive cheque'),
  account: sheet(
    'Name',
    section(
      'Chart of accounts',
      code,
      name,
      choose('Class', ['Asset', 'Liability', 'Equity', 'Income', 'Expense'], true),
      text('Parent account'),
      choose('Usage', ['Group', 'Posting']),
      active,
    ),
  ),
  asset: sheet(
    'Name',
    section(
      'Asset details',
      code,
      name,
      day('Acquired on'),
      money('Purchase price'),
      money('Residual value'),
      whole('Useful life in months'),
      text('Location'),
      account,
      active,
    ),
  ),
  'fiscal-year': sheet(
    'Year name',
    section(
      'Reporting calendar',
      text('Year name', true),
      day('From', true),
      day('To', true),
      text('Period label'),
      note,
    ),
  ),
  branch: sheet('Name', section('Branch details', code, name, text('Address'), active)),
  supplier: sheet(
    'Name',
    section(
      'Supplier details',
      code,
      name,
      text('Payable account', true),
      text('Booking source'),
      active,
    ),
  ),
  source: sheet('Name', section('Booking source', code, name, account, text('Supplier'), active)),
  'bank-review': {
    ...sheet(
      'Bank reference',
      section(
        'Statement evidence',
        text('Bank reference', true),
        choose('Channel', ['Bank', 'Gateway', 'Mobile banking']),
        account,
        ...statement,
      ),
    ),
    detail: section(
      'Match',
      text('Voucher reference', true),
      money('Matched amount', true),
      money('Fee'),
      note,
    ),
  },
  'airline-review': sheet(
    'Ticket no.',
    section(
      'BSP statement',
      text('Ticket no.', true),
      text('Airline', true),
      text('Billing period'),
      choose('Type', ['Sale', 'Refund', 'ADM', 'ACM']),
      ...statement,
    ),
    section(
      'Commission and disputes',
      money('Commission'),
      money('Override'),
      text('Memo number'),
      day('Dispute deadline'),
      text('Owner'),
      note,
    ),
  ),
  'close-review': sheet(
    'Period',
    section(
      'Month-end review',
      month('Period', true),
      text('Preparer'),
      text('Reviewer'),
      reference,
    ),
    section(
      'Evidence checklist',
      ...[
        'Bank reconciled',
        'Airlines reconciled',
        'Receivables reviewed',
        'Payables reviewed',
        'VAT reviewed',
        'Trial balance reviewed',
        'Evidence collected',
      ].map((label) => check(label)),
      note,
    ),
  ),
  readiness: sheet(
    'Review name',
    section('Opening review', text('Review name', true), day('Review date'), text('Owner'), note),
    section(
      'Setup checklist',
      ...[
        'Fiscal year',
        'Chart of accounts',
        'Control accounts',
        'Opening balances',
        'Tax profile',
        'Refund policy',
        'Separation of duties',
        'Document numbering',
      ].map((label) => check(label)),
    ),
  ),
  calendar: sheet(
    'Title',
    section(
      'Schedule',
      text('Title', true),
      day('Date', true),
      time('Time'),
      choose('Category', ['Task', 'Travel', 'Payment', 'Tax', 'Review']),
      text('Owner'),
      note,
    ),
  ),
  exceptions: sheet(
    'Case',
    section(
      'Exception details',
      text('Case', true),
      choose('Severity', ['Critical', 'High', 'Medium', 'Low'], true),
      reference,
      text('Owner'),
      day('Due date'),
      choose('Status', ['Open', 'Investigating', 'Awaiting review', 'Resolved']),
      text('Evidence'),
      note,
    ),
  ),
  register: sheet(
    'Username',
    section(
      'Staff profile',
      text('Username', true),
      name,
      email('Email', true),
      text('Phone'),
      text('Department'),
      text('Branch'),
      text('Role'),
      coverage,
    ),
  ),
  roles: sheet(
    'Name',
    section('Role details', name, coverage, text('Description'), day('Expires on')),
  ),
  permissions: sheet(
    'Role',
    section('Access preview', text('Role', true), text('Staff'), coverage, day('Expires on')),
    section(
      'Private fields',
      ...[
        'Ticket cost',
        'Margin',
        'Customer balances',
        'Supplier balances',
        'Bank balances',
        'Profit',
      ].map((label) => check(label)),
    ),
  ),
  events: sheet(
    'Name',
    section('Workflow event', name, text('Module'), text('Description'), active),
  ),
  currencies: sheet(
    'Currency',
    section(
      'Exchange rate',
      read('Base currency'),
      text('Currency', true),
      text('BDT per unit', true),
      day('Rate date', true),
      text('Rate source'),
    ),
  ),
  'report-settings': sheet(
    'Mapping name',
    section(
      'Accounting setup',
      text('Mapping name', true),
      read('Base currency'),
      read('Time zone'),
      text('Fiscal year'),
      text('Number prefix'),
      ...dates,
    ),
    section(
      'Default accounts',
      ...accountFields,
      text('Input VAT'),
      text('Output VAT'),
      text('VDS'),
      text('TDS'),
    ),
  ),
  'refund-posting-policy': sheet(
    'Policy name',
    section(
      'Policy review',
      text('Policy name', true),
      ...dates,
      text('Reviewer'),
      text('Tax treatment'),
    ),
    section(
      'Posting accounts',
      ...[
        'Supplier recovery',
        'Due adjustment',
        'Payout liability',
        'Airline penalty',
        'Agency fee',
        'VAT adjustment',
      ].map((label) => text(label)),
    ),
  ),
  'refund-rules': sheet(
    'Rule name',
    section(
      'Refund rules',
      text('Rule name', true),
      text('Airline'),
      choose('Penalty borne by', ['Choose on refund', 'Customer', 'Agency']),
      money('Agency fee'),
      ...dates,
      check('Allow partial refunds'),
      check('Require separate approval'),
    ),
  ),
  bsplink: sheet(
    'Office',
    section(
      'BSPlink',
      text('Office', true),
      text('IATA code'),
      environment,
      choose('Billing source', ['Portal download', 'Secure transfer']),
      link,
    ),
  ),
  sabre: sheet('Office', section('Sabre', text('Office', true), text('PCC'), environment, link)),
  'sign-in': sheet(
    'Username',
    section(
      'Account preferences',
      text('Username', true),
      email('Contact email'),
      read('Time zone'),
      choose('Language', ['English', 'বাংলা']),
    ),
  ),
  'receipt-pricing': sheet(
    'Pricing method',
    section(
      'Receipt Configuration',
      choose('Pricing method', ['Manual', 'Calculator'], true),
      choose('Estimated AIT basis', ['Off', 'Commission', 'Eligible ticket value']),
      percent('AIT %'),
    ),
  ),
  branding: sheet(
    'Authorised signatory',
    section(
      'Company artwork',
      text('Authorised signatory'),
      text('Designation'),
      text('Address or contact line'),
      text('Footer message'),
      choose('Image size', ['Compact', 'Standard', 'Large']),
    ),
    section('Receipt printing', check('Logo'), check('Signature'), check('Stamp')),
  ),
  'client-demo': sheet(
    'Walkthrough',
    section(
      'Read-only tour',
      text('Walkthrough', true),
      check('Sales charts'),
      check('Ticket summary'),
      check('Split payments'),
      check('Refunds'),
      check('Due list'),
    ),
  ),
};
const staff = forms.register;
if (staff) forms.staff = staff;
