// Webpack pre-loader restricted to Malaysia's shared UI, only for the 4868 build.
// The original components, routes, event handlers and form validators remain the source.
module.exports = function localize(source) {
  const file = this.resourcePath.replaceAll('\\', '/');
  let text = source
    .replaceAll("'en-MY'", "'en-BD'")
    .replaceAll('Asia/Kuala_Lumpur', 'Asia/Dhaka')
    .replaceAll('Malaysia time', 'Dhaka time')
    .replaceAll('MYT', 'Dhaka time');
  if (file.endsWith('/shared/format.ts'))
    text = text.replace("currency !== 'MYR'", "currency !== 'BDT'");
  if (file.endsWith('/widgets/workspace.tsx'))
    text = text
      .replace("'use client';", "'use client';\nimport { RecordsSwitch } from 'bd-record-switch';")
      .replace('const canSearch =', "const canSearch = !generation.startsWith('records.') &&")
      .replace(
        'Local synthetic data',
        "{generation.startsWith('records.') ? 'BD records · posting off' : 'BD UI test · posting off'}",
      )
      .replace(
        /(BD UI test · posting off'\}\s*<\/span>\s*\)\})/,
        '$1<RecordsSwitch generation={generation} />',
      );
  if (file.endsWith('/widgets/workspace-navigation.tsx'))
    text =
      "import { useSessionState } from './workspace-session';\n" +
      text
        .replace(
          "{ title: 'MyInvois', path: '/settings#myinvois' },",
          "{ title: 'Tax & VAT', path: '/settings#bd-vat' },",
        )
        .replace(
          'const fragment = useUrlFragment();',
          "const records = useSessionState().generation.startsWith('records.'); const fragment = useUrlFragment();",
        )
        .replace(
          'allowsSection(access, calendar.path)',
          '!records && allowsSection(access, calendar.path)',
        )
        .replace(
          "if (item.path === '/settings#staff')",
          "if (records && (item.path.startsWith('/settings') || item.path === '/ticketing/sabre')) return false; if (item.path === '/settings#staff')",
        );
  // No external import feeds are connected to the development company's register.
  if (file.endsWith('/features/ticketing/ticket-sale-register.tsx')) {
    for (const inbox of ['SabreReceiptInbox', 'IurInbox']) {
      const tag = '<' + inbox + ' base={base} />';
      if (!text.includes(tag)) throw new Error('Review Bangladesh receipt import boundaries');
      text = text.replace(tag, "{!generation.startsWith('records.') && " + tag + '}');
    }
  }
  if (file.endsWith('/features/settings/workspace-settings.tsx')) {
    text = text
      .replace("useCompanyPortalSettings(show('myinvois'))", 'useCompanyPortalSettings(false)')
      .replace(
        /{show\('myinvois'\) && \([\s\S]*?(?=\{show\('bsplink'\))/,
        '{show("myinvois") && <div id="bd-vat"><Panel title="Bangladesh Tax & VAT"><div className="panel-body"><WorkspaceLink className="text-link" href={base+"/settings/bd-vat"}>Tax & VAT worksheets</WorkspaceLink></div></Panel></div>}\n',
      );
  }
  if (file.endsWith('/features/ticketing/commercial-voucher.tsx')) {
    text = text
      .replace(/<MyInvoisReview\s[\s\S]*?\/>/, '')
      .replaceAll('MyInvois review', 'VAT review');
  }
  if (file.endsWith('/features/finance-review/close-review.tsx'))
    text = text.replace('MyInvois validation and corrections', 'VAT review and corrections');
  if (file.endsWith('/shared/server/session.ts'))
    text = text.replace("'erp-loopback-workspace'", "'erp-bd-ui-workspace'");
  if (file.endsWith('/shared/ui.tsx'))
    text = text.replace(
      'VOUCHER_POSTING_ABSENT:',
      "BD_UI_TEST_ONLY: 'UI test only. No changes were sent to the accounting service.', VOUCHER_POSTING_ABSENT:",
    );
  if (file.endsWith('/features/settings/refund-rule-settings.tsx'))
    text = text.replaceAll('MyInvois', 'VAT');
  if (file.includes('/features/client-demo/')) text = text.replaceAll('MYR', 'BDT');
  if (file.endsWith('/features/ticketing/ticket-compare-data.ts'))
    text = text.replace("=== 'RM' ? 'MYR'", "=== 'TK' ? 'BDT'");
  if (file.endsWith('/features/ticketing/ticket-editor.tsx'))
    text = text.replaceAll('+60 12-345 6789', '+880 1XXX-XXXXXX');
  if (file.endsWith('/shared/server/client-demo.ts'))
    text = text.replace("'erp-client-walkthrough'", "'erp-bd-ui-walkthrough'");
  if (file.includes('/features/client-demo/'))
    text = text.replaceAll("'RM '", "'৳ '").replaceAll('KUL–', 'DAC–');
  if (file.endsWith('/features/reports/financial-statement.tsx'))
    text = text.replace('MPERS or MFRS framework', 'financial reporting framework');
  // Hydrate the inbox with browser query parameters just as in the shared development build.
  if (file.endsWith('/widgets/workspace-content.tsx'))
    text = text.replace("ssr: process.env.NODE_ENV !== 'development',", 'ssr: false,');
  // Fail the BD build if a shared component changes and the country adapter stops matching.
  if (
    file.endsWith('/features/settings/workspace-settings.tsx') &&
    (!text.includes('Tax & VAT worksheets') || text.includes('Sign in to MyInvois'))
  )
    throw new Error('Review the Bangladesh tax settings adapter');
  if (file.endsWith('/shared/server/session.ts') && !text.includes("'erp-bd-ui-workspace'"))
    throw new Error('Review the Bangladesh session cookie boundary');
  if (file.endsWith('/widgets/workspace.tsx') && !text.includes('<RecordsSwitch generation='))
    throw new Error('Missing the isolated UI indicator');
  return text;
};
