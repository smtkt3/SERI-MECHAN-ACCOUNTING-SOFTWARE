'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import styles from './search-select.module.css';

export interface SearchOption {
  id: string;
  label: string;
  detail?: string;
  /** Additional search term that is never rendered as part of the option. */
  searchText?: string;
  group?: string;
  disabled?: boolean;
}

interface SearchSelectProps {
  label: string;
  ariaLabel?: string;
  hideLabel?: boolean;
  name?: string;
  validationField?: string;
  value?: string | null;
  selectedLabel?: string;
  placeholder?: string;
  searchHint?: string;
  emptyMessage?: string;
  options: readonly SearchOption[];
  disabled?: boolean;
  required?: boolean;
  allowClear?: boolean;
  descriptionId?: string;
  controlsId?: string;
  invalid?: boolean;
  pending?: boolean;
  maxLength?: number;
  inputRef?: (element: HTMLInputElement | null) => void;
  onBlur?: () => void;
  onSearch?: (search: string) => void;
  onSelect: (id: string) => void;
  /** Opened by an explicit interaction with a native single-select. */
  initialSearch?: string;
  onDismiss?: () => void;
}

export function SearchSelect({
  label,
  ariaLabel,
  hideLabel,
  name,
  validationField,
  value,
  selectedLabel,
  placeholder = 'Choose an option',
  searchHint = 'Type to search',
  emptyMessage = 'No matching options.',
  options,
  disabled,
  required,
  allowClear = !required,
  descriptionId,
  controlsId,
  invalid,
  pending,
  maxLength = 100,
  inputRef,
  onBlur,
  onSearch,
  onSelect,
  initialSearch,
  onDismiss,
}: SearchSelectProps) {
  const id = useId();
  const listId = id + '-options';
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(initialSearch !== undefined);
  const [search, setSearch] = useState(initialSearch ?? '');
  const [activeId, setActiveId] = useState<string>();
  const [lastChoice, setLastChoice] = useState<SearchOption>();
  const open = expanded && !disabled;
  const term = search.trim().toLocaleLowerCase();
  const matches = pending
    ? []
    : options.filter(
        (option) =>
          onSearch !== undefined ||
          !term ||
          [option.label, option.detail, option.group, option.searchText].some((part) =>
            part?.toLocaleLowerCase().includes(term),
          ),
      );
  const choices =
    allowClear && value && !pending && !term
      ? [...matches, { id: '', label: 'Clear selection' }]
      : matches;
  const enabled = choices.filter((item) => !item.disabled);
  const active = enabled.find((item) => item.id === activeId);
  const displayed =
    options.find((item) => item.id === value)?.label ??
    (lastChoice?.id === value ? lastChoice?.label : undefined) ??
    selectedLabel ??
    '';
  const optionId = (option: SearchOption) => listId + '-' + option.id;

  useLayoutEffect(() => {
    input.current?.setCustomValidity(required && !value ? 'Choose an option.' : '');
  }, [required, value]);
  useLayoutEffect(() => {
    if (!open || !input.current || !popup.current) return;
    const anchor = input.current;
    const list = popup.current;
    function position() {
      const rect = anchor.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const upwards = below < 192 && above > below;
      const width = Math.min(Math.max(rect.width, 200), window.innerWidth - 16);
      list.style.width = String(width) + 'px';
      list.style.left =
        String(Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))) + 'px';
      list.style.maxHeight = String(Math.max(0, Math.min(300, upwards ? above : below))) + 'px';
      list.style.top = upwards ? 'auto' : String(rect.bottom + 4) + 'px';
      list.style.bottom = upwards ? String(window.innerHeight - rect.top + 4) + 'px' : 'auto';
      list.style.visibility =
        rect.bottom < 0 || rect.top > window.innerHeight ? 'hidden' : 'visible';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
    };
  }, [open]);
  useEffect(() => {
    if (open && activeId !== undefined) {
      const element = document.getElementById(listId + '-' + activeId);
      const viewport = popup.current;
      if (!element || !viewport) return;
      const item = element.getBoundingClientRect();
      const menu = viewport.getBoundingClientRect();
      if (item.top < menu.top) viewport.scrollTop -= menu.top - item.top;
      if (item.bottom > menu.bottom) viewport.scrollTop += item.bottom - menu.bottom;
    }
  }, [activeId, listId, open]);

  function changeSearch(text: string) {
    setSearch(text);
    setActiveId(undefined);
    onSearch?.(text);
  }
  function close() {
    setExpanded(false);
    changeSearch('');
    onDismiss?.();
  }
  function choose(option: SearchOption) {
    if (option.disabled) return;
    setLastChoice(option.id ? option : undefined);
    onSelect(option.id);
    input.current?.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Tab' && onDismiss) {
      close();
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!open) setExpanded(true);
      else if (active) choose(active);
      else if (enabled.length === 1 && enabled[0]) choose(enabled[0]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setExpanded(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = active ? enabled.indexOf(active) + step : step > 0 ? 0 : enabled.length - 1;
      setActiveId(enabled[Math.max(0, Math.min(index, enabled.length - 1))]?.id);
    }
  }

  return (
    <div className={styles.field}>
      {initialSearch === undefined && (
        <label htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>
          {label}
          {required && !hideLabel && !label.endsWith('*') && (
            <span className="required-mark" aria-hidden="true">
              {' '}
              *
            </span>
          )}
        </label>
      )}
      <div className={styles.control} data-choice-control="">
        <input
          ref={(element) => {
            input.current = element;
            inputRef?.(element);
          }}
          id={id}
          type="text"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open ? listId : controlsId}
          aria-describedby={descriptionId}
          aria-invalid={invalid}
          aria-activedescendant={open && active ? optionId(active) : undefined}
          aria-required={required}
          data-validation-field={validationField ?? name}
          data-selected-value={value ?? ''}
          autoComplete="off"
          disabled={disabled}
          maxLength={maxLength}
          placeholder={open ? searchHint : placeholder}
          title={open ? undefined : displayed || placeholder}
          value={open ? search : displayed}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
          onClick={() => {
            setExpanded(true);
          }}
          onBlur={() => {
            close();
            onBlur?.();
          }}
          onKeyDown={navigate}
          onChange={(event) => {
            setExpanded(true);
            changeSearch(event.target.value);
          }}
        />
        <ChevronDown className={styles.chevron} size={15} aria-hidden="true" />
      </div>
      {name && <input type="hidden" name={name} value={value ?? ''} disabled={disabled} />}
      {open &&
        createPortal(
          <div
            ref={popup}
            className={styles.popup}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
          >
            <ul
              id={listId}
              role="listbox"
              aria-label={(ariaLabel ?? label) + ' choices'}
              aria-busy={pending}
            >
              {choices.map((option, index) => (
                <li
                  id={optionId(option)}
                  key={option.id}
                  role="option"
                  data-value={option.id}
                  aria-label={option.detail ? option.label + ' · ' + option.detail : option.label}
                  aria-selected={option.id === value}
                  aria-disabled={option.disabled}
                  data-active={option.id === active?.id || undefined}
                  onClick={() => {
                    choose(option);
                  }}
                >
                  {option.group && option.group !== choices[index - 1]?.group && (
                    <small className={styles.group}>{option.group}</small>
                  )}
                  <span>{option.label}</span>
                  {option.detail && <small>{option.detail}</small>}
                </li>
              ))}
            </ul>
            {!choices.length && (
              <div className={styles.status} role="status">
                {pending ? 'Searching…' : emptyMessage}
              </div>
            )}
          </div>,
          input.current?.closest('dialog[open]') ?? document.body,
        )}
    </div>
  );
}
