'use client';

import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { ChevronDown } from 'lucide-react';
import './readable-choice.css';

/** Keep native selection and form behavior, while letting the chosen label wrap. */
export function ReadableChoice({ children }: { children: ReactElement }) {
  const wrapper = useRef<HTMLSpanElement>(null);
  const caption = useRef<HTMLSpanElement>(null);
  function sync() {
    const native = wrapper.current?.querySelector('select');
    if (!native || !caption.current) return;
    const label = native.selectedOptions[0]?.label ?? '';
    if (caption.current.dataset.caption !== label) caption.current.dataset.caption = label;
    wrapper.current?.setAttribute('data-ready', '');
  }
  useLayoutEffect(sync);
  return (
    <span className="readable-choice" ref={wrapper} onChange={sync}>
      {children}
      <span className="choice-face" aria-hidden="true">
        <span ref={caption} />
        <ChevronDown size={15} />
      </span>
    </span>
  );
}
