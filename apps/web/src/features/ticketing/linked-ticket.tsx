'use client';
export function LinkedTicket() {
  return (
    <input
      name="linkedTicket"
      maxLength={13}
      onInput={(e) => {
        const field = e.currentTarget;
        field.value = field.value.replace(/\D/g, '').slice(0, 13);
        field.setCustomValidity('');
      }}
      onPaste={(e) => {
        const digits = e.clipboardData.getData('text').replace(/[\s-]/g, '');
        const field = e.currentTarget;
        e.preventDefault();
        const next =
          field.value.slice(0, field.selectionStart ?? 0) +
          digits +
          field.value.slice(field.selectionEnd ?? 0);
        if (!/^\d{1,13}$/.test(next)) {
          field.setCustomValidity('Use at most 13 digits. Check the original ticket.');
          field.reportValidity();
          return;
        }
        field.setCustomValidity('');
        field.value = next;
      }}
      required
      inputMode="numeric"
      pattern="[0-9]{8,13}"
      title="Enter 8 to 13 digits"
    />
  );
}
