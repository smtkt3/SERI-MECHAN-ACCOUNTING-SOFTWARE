import { DateInput } from '@/shared/date-input';
export function input(
  label: string,
  value: string,
  apply: (value: string) => void,
  options: {
    date?: boolean;
    readOnly?: boolean;
    money?: boolean;
    ticketNumber?: boolean;
    caption?: string;
    field?: string;
  } = {},
) {
  return (
    <label>
      {options.caption ?? label}
      <DateInput
        aria-label={label}
        readOnly={options.readOnly}
        data-validation-field={options.field}
        type={options.date ? 'date' : 'text'}
        inputMode={options.money ? 'decimal' : options.ticketNumber ? 'numeric' : undefined}
        pattern={
          options.ticketNumber
            ? '[0-9]{8,13}'
            : options.field === 'pnr'
              ? '[A-Za-z0-9]{1,6}'
              : undefined
        }
        value={value}
        onChange={(event) => {
          const raw = event.target.value;
          apply(options.ticketNumber && /^[0-9 -]+$/.test(raw) ? raw.replace(/[ -]/g, '') : raw);
        }}
      />
    </label>
  );
}
