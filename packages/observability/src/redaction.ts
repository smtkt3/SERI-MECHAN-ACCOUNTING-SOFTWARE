/**
 * Mandatory sensitive-field redaction paths for Pino structured logging (ADR-022, MED-05).
 * Prevents secrets, auth credentials, banking details, passenger passport/NRIC identifiers,
 * Malaysian statutory tax/payroll IDs (TIN, EPF, SOCSO, EIS, PCB), salaries, and raw
 * request bodies from leaking into operational logs.
 */
const SENSITIVE_FIELD_NAMES: readonly string[] = [
  'password',
  'token',
  'rawToken',
  'invitationToken',
  'inviteToken',
  'accessToken',
  'refreshToken',
  'idToken',
  'authorization',
  'secret',
  'totpSecret',
  'otpCode',
  'recoveryCode',
  'qrCode',
  'apiKey',
  'serviceRoleKey',
  'supabaseServiceRoleKey',
  'databaseUrl',
  'bankAccount',
  'bankAccountNumber',
  'accountNumber',
  'iban',
  'cardNumber',
  'cvv',
  'passportNumber',
  'nationalId',
  'passport',
  'visa',
  'MASTER_ENTRY_PROFILE_KEY',
  'nric',
  'icNumber',
  'tin',
  'taxIdentificationNumber',
  'epfNumber',
  'kwspNumber',
  'socsoNumber',
  'perkesoNumber',
  'eisNumber',
  'pcbNumber',
  'employeeIdNumber',
  'salary',
  'grossPay',
  'netPay',
];

const NESTED_FIELD_PATHS: readonly string[] = SENSITIVE_FIELD_NAMES.flatMap((field) => [
  field,
  `*.${field}`,
  `*.*.${field}`,
  `*.*.*.${field}`,
]);

export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-calendar-worker-token"]',
  'req.headers["x-supabase-auth"]',
  'req.body',
  'req.url',
  'req.query',
  'req.params',
  'req.headers.referer',
  'req.headers["x-forwarded-uri"]',
  'req.headers["x-original-url"]',
  'res.headers["set-cookie"]',
  ...NESTED_FIELD_PATHS,
];

export const LOG_REDACT_CENSOR = '[REDACTED]';
