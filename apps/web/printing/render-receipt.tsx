// Private local worker entry point. Only accepts the server's scoped print projection over stdin.
import { readFile } from 'node:fs/promises';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  companyPrintingSchema,
  defaultPrinting,
  printedBrand,
  type TicketDetail,
  type TicketSaleView,
  type TicketRefundRecord,
  type ReceiptCopyKind,
} from '@erp/contracts';
import { ReceiptPaper } from '../src/features/ticketing/receipt-paper';
import { totalMoney } from '../src/features/ticketing/receipt-a5-data';
import { parseFinancialDecimal } from '@erp/financial-math';

interface Snapshot {
  company: string;
  brand: unknown;
  data: TicketDetail & {
    preparedBy: string;
    registrationNumber: string | null;
    refunds: TicketRefundRecord[];
  };
}
async function render() {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) input += String(chunk);
  const { source, copies, concealed } = JSON.parse(input) as {
    source: Snapshot;
    copies: ReceiptCopyKind[];
    concealed: boolean;
  };
  const { company, brand, data } = source;
  const marks = printedBrand(
    companyPrintingSchema.parse(brand ?? defaultPrinting),
    { document: 'receipt' },
    true,
  );
  const fallbackLogo =
    'data:image/jpeg;base64,' +
    (await readFile('apps/web/src/features/reports/seri-mechan-travel.jpg')).toString('base64');
  if (
    copies.includes('payment') &&
    !parseFinancialDecimal(totalMoney((data.paymentHistory ?? []).map((p) => p.amount))).eq(
      data.receiptEdit?.collected ?? '0',
    )
  )
    throw Error('Incomplete payment history');
  const output = copies.map((kind) =>
    renderToStaticMarkup(
      <ReceiptPaper
        detail={data}
        sale={data.draft as TicketSaleView}
        fallbackLogo={fallbackLogo}
        company={{ legalName: company, registrationNumber: data.registrationNumber }}
        status="Posted"
        preparedBy={data.preparedBy}
        journal={null}
        marks={marks}
        refunds={data.refunds}
        summary={kind === 'summary'}
        manifest={kind === 'manifest'}
        payment={kind === 'payment'}
        detailed={kind === 'detailed' || kind === 'manifest'}
        hideNumbers={concealed || kind === 'summary' || kind === 'payment'}
      />,
    ),
  );
  process.stdout.write(JSON.stringify(output));
}
void render().catch(() => {
  process.exitCode = 1;
});
