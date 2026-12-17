'use client';
import { edition } from '@/shared/edition';

import { ChevronDown } from 'lucide-react';
import {
  saleCustomerPhoneSchema,
  type CashCustomerMatches,
  type TicketLookups,
  type TicketParty,
} from '@erp/contracts';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { ticketPath } from './ticketing-data';

export type ReceiptCustomer = Pick<
  TicketParty,
  'id' | 'kind' | 'name' | 'code' | 'active' | 'phone' | 'availableCredit'
>;

const names = new Intl.Collator(edition.locale, { sensitivity: 'base', numeric: true });

function digits(value: string) {
  return value.replace(/\D/g, '');
}

export function receiptCashCustomer(match: CashCustomerMatches['items'][number]): ReceiptCustomer {
  return { ...match, kind: 'direct', availableCredit: null };
}

export function ReceiptCustomerPicker({
  walkIn,
  selected,
  choices,
  phoneMatches,
  canCreate,
  disabled,
  onSelect,
}: {
  walkIn: boolean;
  selected?: ReceiptCustomer;
  choices?: ReceiptCustomer[];
  phoneMatches?: CashCustomerMatches['items'];
  canCreate: boolean;
  disabled: boolean;
  onSelect: (party: ReceiptCustomer | undefined) => void;
}) {
  const { caps } = useCompany();
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState<string>();
  const query = search.trim();
  const debounced = useDebouncedValue(query);
  const searchReady = open && query.length > 0 && query === debounced;
  const phoneSearch = walkIn && /^\+?[0-9(). -]+$/.test(query) && digits(query).length > 0;
  const mayRead = caps.permissions.includes('travel.master.read');
  const searchDirectory =
    phoneSearch && digits(query).length >= 4 && caps.permissions.includes('travel.reporting.read');
  const fullPhone = phoneSearch ? saleCustomerPhoneSchema.safeParse(query).data : undefined;
  const lookups = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: debounced },
    mayRead && searchReady && !phoneSearch,
  );
  const phoneResults = useCompanyQuery<CashCustomerMatches>(
    ticketPath + (searchDirectory ? '/cash-customers/search' : '/cash-customers/phone'),
    {},
    mayRead && searchReady && phoneSearch && (searchDirectory || Boolean(fullPhone)),
    undefined,
    searchDirectory ? { search: debounced } : { phone: fullPhone },
  );
  const kind = walkIn ? 'direct' : 'agent';
  const text = query.toLocaleLowerCase(edition.locale);
  const displayed = new Map<string, ReceiptCustomer>();
  const fill = (items: ReceiptCustomer[] | undefined) => {
    for (const party of items ?? []) {
      if (party.active && party.kind === kind && !displayed.has(party.id))
        displayed.set(party.id, party);
    }
  };
  if (open) {
    fill(
      choices?.filter(
        (party) =>
          !query ||
          (party.name + ' ' + party.code).toLocaleLowerCase(edition.locale).includes(text) ||
          (phoneSearch && digits(party.phone ?? '').includes(digits(query))),
      ),
    );
    if (walkIn && !query) fill(phoneMatches?.map(receiptCashCustomer));
    if (searchReady) {
      if (phoneSearch) fill(phoneResults.data?.items.map(receiptCashCustomer));
      else fill(lookups.data?.customers);
    }
  }
  const results = [...displayed.values()].sort(
    (a, b) =>
      names.compare(a.name, b.name) || names.compare(a.code, b.code) || a.id.localeCompare(b.id),
  );
  const clearLabel =
    walkIn && canCreate ? 'Create customer on save' : selected ? 'Clear selection' : undefined;
  const resultIds = results.map((party) => party.id);
  if (clearLabel) resultIds.push('clear');
  const active = activeId !== undefined && resultIds.includes(activeId) ? activeId : undefined;
  const pending = query
    ? query !== debounced || (phoneSearch ? phoneResults.isFetching : lookups.isFetching)
    : !choices && mayRead;
  const failed = searchReady && (phoneSearch ? phoneResults.isError : lookups.isError);
  const optionId = (id: string) => listId + '-' + id;

  useEffect(() => {
    if (open && active)
      document.getElementById(listId + '-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId, open]);

  function close() {
    setOpen(false);
    setActiveId(undefined);
    setSearch('');
  }

  function select(party?: ReceiptCustomer) {
    onSelect(party);
    // A click on a suggestion also resolves any inline validation on the field.
    input.current?.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (active === 'clear') select();
      else if (active) {
        const party = displayed.get(active);
        if (party) select(party);
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = active ? resultIds.indexOf(active) + step : step > 0 ? 0 : resultIds.length - 1;
      setActiveId(resultIds[Math.max(0, Math.min(index, resultIds.length - 1))]);
    }
  }

  const placeholder = open
    ? walkIn
      ? 'Search by name or phone'
      : 'Search by name or agent code'
    : walkIn
      ? canCreate
        ? 'Create customer on save'
        : 'Select direct customer'
      : 'Select agent';

  return (
    <div className="receipt-customer-field">
      <label htmlFor={listId + '-input'}>
        <span>
          {walkIn ? 'Direct customer' : 'Agent'} <span aria-hidden="true">*</span>
        </span>
      </label>
      <div className="receipt-customer-picker">
        <input
          ref={input}
          id={listId + '-input'}
          type="text"
          role="combobox"
          aria-label="Billed customer"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={active ? optionId(active) : undefined}
          data-validation-field="customerId"
          autoComplete="off"
          disabled={disabled}
          maxLength={100}
          placeholder={placeholder}
          value={open ? search : selected ? selected.code + ' · ' + selected.name : ''}
          onClick={() => {
            setOpen(true);
          }}
          onBlur={close}
          onKeyDown={navigate}
          onChange={(event) => {
            if (!open) return;
            setSearch(event.target.value);
            setActiveId(undefined);
          }}
        />
        <ChevronDown className="receipt-customer-chevron" size={15} aria-hidden="true" />
        {open && (
          <div className="receipt-customer-popover">
            <ul
              className="receipt-customer-options"
              id={listId}
              role="listbox"
              aria-label={walkIn ? 'Cash customers' : 'Agents'}
              aria-busy={pending}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
            >
              {results.map((party) => (
                <li
                  id={optionId(party.id)}
                  key={party.id}
                  role="option"
                  aria-selected={party.id === selected?.id}
                  data-active={active === party.id || undefined}
                  onClick={() => {
                    select(party);
                  }}
                >
                  <span>{party.name}</span>
                  <small>
                    {party.code}
                    {walkIn && party.phone ? ' · ' + party.phone : ''}
                  </small>
                </li>
              ))}
              {clearLabel && (
                <li
                  id={optionId('clear')}
                  role="option"
                  aria-selected={!selected}
                  data-active={active === 'clear' || undefined}
                  className="receipt-customer-action"
                  onClick={() => {
                    select();
                  }}
                >
                  {clearLabel}
                </li>
              )}
            </ul>
            {(pending ||
              failed ||
              !results.length ||
              (searchReady && phoneSearch && phoneResults.data?.hasMore)) && (
              <div className="receipt-customer-status" role="status">
                {pending
                  ? 'Searching…'
                  : failed
                    ? 'Directory search is unavailable.'
                    : !results.length
                      ? walkIn
                        ? 'No matching cash customers.'
                        : 'No matching agents.'
                      : 'Enter more digits to narrow the results.'}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
