import {
  AsYouType,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  validatePhoneNumberLength,
  type CountryCode,
} from 'libphonenumber-js/max';

export const fitPassengerLimit = 9;
export type PhoneCountry = CountryCode;
export const receiptPhoneCountries = getCountries();
export const callingCode = getCountryCallingCode;

export function receiptPhone(value: string, fallback: CountryCode) {
  const digits = value.replace(/\D/g, '');
  const international = value.trim().startsWith('+') || value.trim().startsWith('00');
  const number = international ? '+' + digits.replace(/^00/, '') : digits;
  const formatter = new AsYouType(fallback);
  const display = formatter.input(number);
  const parsed = parsePhoneNumberFromString(number, fallback);
  const country =
    parsed?.country ??
    formatter.getCountry() ??
    (international
      ? receiptPhoneCountries.find((code) => callingCode(code) === formatter.getCallingCode())
      : undefined) ??
    fallback;
  const valid = !!parsed?.isValid() && !parsed.ext && /^[+0-9 ().-]+$/.test(value);
  return {
    country,
    valid,
    display: valid && parsed ? parsed.formatNational() : display,
    tooLong: digits.length > 15 || validatePhoneNumberLength(number, fallback) === 'TOO_LONG',
    canonical: valid && parsed ? parsed.number : number,
  };
}

export function receiptRoute(path: string, airline?: string) {
  const clean = path.toUpperCase().replace(/\s+/g, '');
  const match = /^([A-Z]{3}(?:\/[A-Z]{3})+)(?:-([A-Z0-9]{2,3}))?$/.exec(clean);
  const sector =
    match?.[1] ?? (/^[A-Z]{3}(?:-[A-Z]{3})+$/.test(clean) ? clean.replaceAll('-', '/') : '');
  const carrier = (airline?.length ? airline : (match?.[2] ?? '')).toUpperCase();
  const airports = sector.split('/');
  return {
    sector,
    carrier,
    route: sector && /^[A-Z0-9]{2,3}$/.test(carrier) ? sector + '-' + carrier : sector,
    destination: airports[1],
    multi: airports.length > 2,
  };
}
