import type { SyntheticEvent } from 'react';

// Only human-entered business labels. Never apply to a reference, secret, URL or search field.
const labelPattern =
  /^(?:(?:passenger|account|asset|party|supplier|agent|branch|employee|staff|client|customer|hotel|route|carrier|source|company|business|sector|department|first|last|full|legal|contact|bank|reporting category|fiscal year|voucher type|payee|billed customer|direct customer)(?: name| code)?|name|code|pnr|flight)(?: \d+)?$/i;
export function normalizeBusinessInput(label: string, raw: string, finish = false) {
  const key = label.replace(/\s*\*\s*$/, '').trim();
  if (!labelPattern.test(key)) return raw;
  const text = raw
    .normalize('NFC')
    .replace(/[\s\u00a0]+/gu, ' ')
    .trimStart()
    .toUpperCase();
  return finish || key.toLowerCase() === 'pnr' ? text.trimEnd() : text;
}
export function formatEntry(event: SyntheticEvent<HTMLElement>) {
  const input = event.target;
  if (
    !(input instanceof HTMLInputElement) ||
    input.type !== 'text' ||
    input.readOnly ||
    input.disabled ||
    input.getAttribute('role') === 'combobox' ||
    input.closest('[role="search"]') ||
    input.autocomplete === 'username' ||
    ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing)
  )
    return;
  const label =
    [input.getAttribute('aria-label'), input.labels?.[0]?.textContent].find(Boolean) ?? '';
  const raw = input.value;
  const text = normalizeBusinessInput(label, raw, event.type === 'blur');
  if (raw === text) return;
  const caret = normalizeBusinessInput(
    label,
    raw.slice(0, input.selectionStart ?? raw.length),
  ).length;
  // Set the DOM value before React's change extraction so controlled inputs receive the normalized event.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
  input.setSelectionRange(caret, caret);
  if (event.type === 'blur') input.dispatchEvent(new Event('input', { bubbles: true }));
}
