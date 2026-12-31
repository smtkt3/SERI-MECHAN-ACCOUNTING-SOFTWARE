import { DateInput } from '@/shared/date-input';
export function input(
  label: string,
  value: string,
  apply: (value: string) => void,
  options: {
    date?: boolean;
    min?: string;
    max?: string;
    readOnly?: boolean;
    money?: boolean;
    ticketNumber?: boolean;
    caption?: string;
    placeholder?: string;
    field?: string;
  } = {},
) {
  const pnr = options.field === 'pnr' || options.field?.endsWith('.pnr');
  return (
    <label>
      {options.caption ?? label}
      <DateInput
        aria-label={label}
        placeholder={options.placeholder}
        readOnly={options.readOnly}
        min={options.min}
        max={options.max}
        data-validation-field={options.field}
        type={options.date ? 'date' : 'text'}
        inputMode={options.money ? 'decimal' : options.ticketNumber ? 'numeric' : undefined}
        pattern={options.ticketNumber ? '[0-9]{8,13}' : pnr ? '[A-Za-z0-9]{1,6}' : undefined}
        value={value}
        onChange={(event) => {
          const raw = event.target.value;
          if (options.ticketNumber || pnr) {
            const formatted = options.ticketNumber
              ? raw.replace(/[ -]/g, '')
              : raw.toUpperCase().trim();
            const valid = options.ticketNumber
              ? /^\d{0,13}$/.test(formatted)
              : /^[A-Z0-9]{0,6}$/.test(formatted);
            if (!valid) {
              event.target.setCustomValidity(
                options.ticketNumber
                  ? 'Enter up to 13 digits.'
                  : 'Enter up to 6 letters or digits.',
              );
              event.target.reportValidity();
              event.target.setCustomValidity('');
              return;
            }
            apply(formatted);
          } else apply(raw);
        }}
      />
    </label>
  );
}
