import { createHash } from 'node:crypto';

const field = (line, start, width) => line.slice(start - 1, start - 1 + width).trim();
const category = { ADT: 'adult', CHD: 'child', CNN: 'child', INF: 'infant' };
const customerCode = /^[A-Z0-9][A-Z0-9.*_-]{0,39}$/;

// Sabre IUR v40 positions are one-based byte offsets. Preserve every CR-delimited
// empty field, especially the M2 original-issue and issued-in-exchange fields.
export function parseIur(bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const lines = bytes.toString('latin1').split(/\r\n|\r|\n/);
  const headers = lines.filter((line) => line.slice(11, 13) === 'M0');
  const header = headers.length === 1 ? headers[0] : '';
  const warnings = new Set();
  const codes = new Set();
  const passengers = new Map();
  const tickets = [];
  const counts = Array(10).fill(0);
  const transaction = field(header, 14, 1) || null;
  const shortVoid = ['5', 'C'].includes(transaction);
  const pcc = shortVoid ? '' : field(header, 127, 5);
  const reference = field(header, shortVoid ? 43 : 54, 8);
  if (!header || bytes.includes(0) || !/^[0-9]{2}$/.test(field(header, 15, 2)))
    warnings.add('layout');
  if (!shortVoid && !/^[A-Z0-9]{4}$/.test(pcc)) warnings.add('layout');
  // An unidentified source can be counted for review without exporting customer data.
  if (!/^[A-Z0-9]{4}$/.test(pcc)) {
    return {
      digest,
      pcc: null,
      reference: null,
      transaction: /^[A-Z0-9]$/.test(transaction ?? '') ? transaction : null,
      customerCodes: [],
      warnings: ['layout'],
      tickets: [],
    };
  }
  const dk = field(header, 17, 10);
  if (dk && !/^0+$/.test(dk)) {
    if (customerCode.test(dk)) codes.add(dk);
    else warnings.add('customer');
  }
  for (const line of lines) {
    if (/^\s*AGENTSID\b/.test(line)) {
      const code = /^\s*AGENTSID[ \t]+(\S+)(?:[ \t]|$)/.exec(line)?.[1];
      if (code && customerCode.test(code)) codes.add(code);
      else warnings.add('customer');
    }
    if (/^MG\d{2}/.test(line)) warnings.add('mixed-documents');
    if (!/^M[1-9]\d{2}/.test(line)) continue;
    counts[Number(line[1])]++;
    if (line.startsWith('M1')) {
      const passenger = field(line, 5, 64);
      const index = field(line, 3, 2);
      if (passengers.has(index) || !passenger || /[\x00-\x1f\x7f]/.test(passenger))
        warnings.add('ticket');
      else passengers.set(index, passenger);
    }
  }
  if (transaction === '1') {
    if (
      field(header, 32, 1) === 'Y' ||
      field(header, 87, 1) === '2' ||
      field(header, 88, 1) === 'D'
    )
      warnings.add('reprint');
    for (let n = 1; n <= 9; n++) {
      const expected = field(header, 187 + (n - 1) * 3, 3);
      if (!/^\d{1,3}$/.test(expected) || Number(expected) !== counts[n]) warnings.add('counts');
    }
    for (const [i, line] of lines.entries()) {
      if (!/^M2\d{2}/.test(line)) continue;
      const passenger = passengers.get(field(line, 3, 2));
      const type = category[field(line, 5, 3)];
      const carrier = field(line, 232, 2);
      const serial = field(line, 234, 10);
      if (
        line.length < 244 ||
        !passenger ||
        !type ||
        !/^[A-Z0-9]{2}$/.test(carrier) ||
        !/^\d{10}$/.test(serial)
      ) {
        warnings.add('ticket');
        continue;
      }
      if (!['', '0'].includes(field(line, 244, 1))) warnings.add('conjunction');
      const continuations = lines.slice(i + 1, i + 6);
      if (continuations.length < 5 || continuations.some((v) => /^M[0-9A-Z]\d{2}/.test(v)))
        warnings.add('layout');
      else if (continuations[3].trim() || continuations[4].trim()) warnings.add('exchange');
      if (tickets.some((t) => t.serial === serial && t.carrier === carrier)) warnings.add('ticket');
      tickets.push({ passenger, category: type, serial, carrier });
    }
    if (!tickets.length || tickets.length > 60) warnings.add('ticket');
  }
  if (codes.size > 1) warnings.add('customer');
  return {
    digest,
    pcc: /^[A-Z0-9]{4}$/.test(pcc) ? pcc : null,
    reference: /^[A-Z0-9]{6}$/.test(reference) ? reference : null,
    transaction: /^[A-Z0-9]$/.test(transaction ?? '') ? transaction : null,
    customerCodes: [...codes].slice(0, 8),
    warnings: [...warnings],
    tickets: tickets.slice(0, 60),
  };
}
