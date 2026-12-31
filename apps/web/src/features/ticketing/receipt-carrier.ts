// Some existing masters put the stock prefix in code and the airline in name.
// Keep the master ID and the original record intact.
export function receiptCarrier<T extends { code: string; name: string }>(entry: T): T {
  const code = entry.name.trim().toUpperCase();
  return /^\d{3}$/.test(entry.code) && /^(?=.*[A-Z])[A-Z0-9]{2,3}$/.test(code)
    ? { ...entry, code, name: entry.code }
    : entry;
}
