// Only predefined public labels may appear in the answer. Never inspect form values.
const labels = new Map<string, string>([
  ['Ticket number', 'Use at most 13 digits. Check for an existing ticket.'],
  ['PNR', 'Use up to six letters or digits.'],
  ['Entry date', 'Check the fiscal year and open accounting period.'],
  ['Accounting date', 'Choose an open period.'],
  ['Fiscal year', 'Check the first and last months for overlap.'],
  ['Bank reference', 'Enter the reference for this bank transfer.'],
  ['Bank transaction date', 'Check when the account became available.'],
  ['Agent', 'Select a matching agent from the list.'],
  ['Supplier', 'Select the supplier linked to this source.'],
  ['Email', 'Check the email format.'],
  ['Company name', 'Enter the registered name.'],
  ['Plan', 'Select an available plan.'],
  ['Payment amount', 'Check the currency and the amount available to allocate.'],
  ...[
    'Source',
    'Passenger name',
    'Customer phone',
    'Travel date',
    'Branch',
    'Account',
    'Route',
    'Sector',
    'Name',
    'Due date',
    'Username',
    'Currency',
    'Issuing branch',
    'Sell price',
    'Cost',
  ].map((name): [string, string] => [name, 'Check the highlighted field and its format.']),
]);
export function fieldAdvice(names: string[]) {
  const hints = new Set<string>();
  for (const name of names) {
    const key = name
      .replace(/\s*\*?\s*\d*\s*$/, '')
      .trim()
      .toLowerCase();
    for (const [title, tip] of labels)
      if (key === title.toLowerCase()) hints.add(title + ' · ' + tip);
  }
  if (!names.length)
    return 'No visible field is marked invalid. Check required fields and any message beside Save. If the error persists, ask about the page or share the error without personal details.';
  return [
    'Check the highlighted fields',
    ...Array.from(hints).slice(0, 6),
    ...(hints.size === 0 ? ['Follow the validation note beside each highlighted field.'] : []),
    'Correct the fields and try again. I have not changed the form.',
  ].join('\n');
}
export function diagnose(question: string) {
  if (
    !/^(?:check (?:this|my) form|why (?:can[’']?t i|cannot i|can i not) (?:save|submit)(?: this)?|why (?:is|did) (?:this|save|submission) (?:invalid|fail|failing)|which fields are required|what did i miss|কেন সেভ হচ্ছে না|kenapa tak boleh simpan)[?.!]*$/i.test(
      question.trim(),
    )
  )
    return;
  const names: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(
    '[aria-invalid="true"],input:user-invalid,textarea:user-invalid,select:user-invalid',
  )) {
    if (
      el.closest('.seri-chat,[data-seri-panel],[hidden],[inert],[aria-hidden="true"]') ||
      !el.getClientRects().length
    )
      continue;
    const label =
      el.closest('label') ??
      (el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
        ? el.labels?.[0]
        : null);
    const caption = label
      ? Array.from(label.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent)
          .join(' ')
      : '';
    names.push(el.getAttribute('aria-label') ?? caption);
  }
  return fieldAdvice(names);
}
