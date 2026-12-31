'use client';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import styles from './assistant-frame.module.css';
export function useReadingView() {
  const [wide, set] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && wide) {
      e.preventDefault();
      e.stopPropagation();
      set(false);
      button.current?.focus();
    }
  }
  const label = wide ? 'Collapse chat' : 'Expand chat';
  return {
    wide,
    escape,
    reset: () => {
      set(false);
    },
    button: (
      <button
        type="button"
        className={styles.expand}
        ref={button}
        aria-label={label}
        title={label}
        aria-pressed={wide}
        onClick={() => {
          set(!wide);
        }}
      >
        {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>
    ),
  };
}
