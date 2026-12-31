import { z } from 'zod';

export const brandingPath = 'integrations/portal-settings/branding';
export const brandQuerySchema = z.strictObject({
  document: z.enum(['settings', 'receipt', 'voucher', 'invoice', 'report', 'workspace']),
  journalId: z.uuid().optional(),
  journalNumber: z.string().trim().min(1).max(192).optional(),
  voucherId: z.uuid().optional(),
});
export type BrandQuery = z.infer<typeof brandQuerySchema>;
// Only small, browser-normalised prints are saved. No source files, HTML, SVG or external URLs.
const mark = z
  .string()
  .max(120000)
  .regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/);
const label = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .refine((s) => Array.from(s).every((ch) => ch.charCodeAt(0) >= 32));
const useMark = z.strictObject({ logo: z.boolean(), signature: z.boolean(), stamp: z.boolean() });
export const referenceCurrencySchema = z.strictObject({
  enabled: z.boolean(),
  code: z.string().regex(/^[A-Z]{3}$/),
  manual: z.boolean(),
  print: z.boolean(),
});
export type ReferenceCurrency = z.infer<typeof referenceCurrencySchema>;
export const defaultReference: ReferenceCurrency = {
  enabled: true,
  code: 'BDT',
  manual: false,
  print: false,
};
export const companyPrintingSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  logo: mark.optional(),
  stamp: mark.optional(),
  signature: mark.optional(),
  signatory: label(42),
  designation: label(42),
  contact: label(96),
  footer: label(78),
  size: z.enum(['compact', 'standard', 'large']),
  position: z.enum(['left', 'right']),
  receipt: useMark,
  voucher: useMark,
  invoice: useMark,
  reportLogo: z.boolean(),
  referenceCurrency: referenceCurrencySchema.optional(),
  workspaceIdentity: z.boolean().optional(),
  compactLogo: mark.max(12000).optional(),
  displayName: label(54).optional(),
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});
export type CompanyPrinting = z.infer<typeof companyPrintingSchema>;
const on = { logo: true, signature: true, stamp: true };
export const defaultPrinting: CompanyPrinting = {
  version: 0,
  signatory: '',
  designation: '',
  contact: '',
  footer: '',
  position: 'left',
  size: 'standard',
  receipt: { ...on },
  voucher: { ...on },
  invoice: { ...on },
  reportLogo: true,
};
export function printedBrand(
  profile: CompanyPrinting,
  query: BrandQuery,
  posted: boolean,
): CompanyPrinting {
  if (query.document === 'settings') return profile;
  const policy =
    query.document === 'workspace'
      ? { logo: profile.workspaceIdentity === true, signature: false, stamp: false }
      : query.document === 'report'
        ? { logo: profile.reportLogo, stamp: false, signature: false }
        : profile[query.document];
  return {
    ...profile,
    compactLogo: query.document === 'workspace' && policy.logo ? profile.compactLogo : undefined,
    logo: policy.logo ? profile.logo : undefined,
    stamp: posted && policy.stamp ? profile.stamp : undefined,
    signature: posted && policy.signature ? profile.signature : undefined,
    signatory: posted && policy.signature ? profile.signatory : '',
    designation: posted && policy.signature ? profile.designation : '',
  };
}
