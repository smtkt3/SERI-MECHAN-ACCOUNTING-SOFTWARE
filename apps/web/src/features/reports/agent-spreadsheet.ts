import { playFeedback } from '@/shared/sound-feedback';
import { transactionLabel } from '@erp/contracts';
import type { TicketStatement } from '@erp/contracts';

// Use the same Excel XML format as Flown Statement. Treat imported references as literal text.
export function statementXml(
  pages: TicketStatement[],
  synthetic: boolean,
  supplier = false,
  customer = false,
) {
  const first = pages[0];
  if (!first?.party || !first.opening || !first.closing)
    throw new Error('Missing statement totals');
  const escape = (text: string) =>
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const row = (items: string[], financial = false) =>
    '<Row>' +
    items
      .map(
        (v, i) =>
          '<Cell><Data ss:Type="' +
          (financial && i >= 3 && /^-?\d+(\.\d+)?$/.test(v) ? 'Number' : 'String') +
          '">' +
          escape(v) +
          '</Data></Cell>',
      )
      .join('') +
    '</Row>';
  return (
    '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="' +
    (customer ? 'Customer' : supplier ? 'Supplier' : 'Agent') +
    ' Statement"><Table>' +
    row([
      first.party.name,
      first.currency,
      first.from,
      first.to,
      synthetic ? 'Synthetic data' : '',
    ]) +
    row(['Date', 'Document', 'Type', 'Debit', 'Credit', 'Balance']) +
    row([first.from, '', 'Opening', '', '', first.opening], true) +
    pages
      .flatMap((p) =>
        p.entries.map((e) =>
          row(
            [
              e.date,
              e.documentNumber,
              transactionLabel(e.kind),
              e.debit,
              e.credit,
              e.runningBalance ?? '',
            ],
            true,
          ),
        ),
      )
      .join('') +
    row(
      [
        first.to,
        '',
        'Closing',
        first.activityDebit ?? '',
        first.activityCredit ?? '',
        first.closing,
      ],
      true,
    ) +
    '</Table></Worksheet></Workbook>'
  );
}
export function downloadStatement(
  pages: TicketStatement[],
  synthetic: boolean,
  supplier = false,
  customer = false,
) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([statementXml(pages, synthetic, supplier, customer)], { type: 'application/xml' }),
  );
  link.download = customer
    ? 'customer-statement.xml'
    : supplier
      ? 'supplier-statement.xml'
      : 'agent-statement.xml';
  link.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(link.href);
  }, 30000);
}
