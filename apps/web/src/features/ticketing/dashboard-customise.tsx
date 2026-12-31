import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, RotateCcw, X } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  readLayout,
  reorder,
  sectionNames,
  type SectionId,
  type Section,
} from './dashboard-layout';
import styles from './business-dashboard.module.css';

export function CustomiseDashboard({
  layout,
  allowed,
  onSave,
  onClose,
}: {
  layout: Section[];
  allowed: SectionId[];
  onSave: (next: Section[]) => void;
  onClose: () => void;
}) {
  const [draft, change] = useState(layout);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const available = draft.filter((s) => allowed.includes(s.id));
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="layout-title" onClose={onClose}>
      <div className={styles.dialogHeader}>
        <h2 id="layout-title">Customise dashboard</h2>
        <button
          type="button"
          className={styles.icon}
          onClick={() => dialog.current?.close()}
          aria-label="Close customisation"
        >
          <X size={17} />
        </button>
      </div>
      <p>Choose the sections and their order for this company on this browser.</p>
      <ol>
        {available.map(({ id, hidden, collapsed }, index) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                checked={!hidden}
                onChange={() => {
                  change(
                    draft.map((s) =>
                      s.id === id ? { ...s, hidden: !hidden, collapsed: false } : s,
                    ),
                  );
                }}
              />
              {sectionNames[id]}
              {!hidden && collapsed && <small>Collapsed</small>}
            </label>
            {([-1, 1] as const).map((direction) => {
              const Icon = direction === -1 ? ArrowUp : ArrowDown;
              return (
                <button
                  className={styles.icon}
                  type="button"
                  key={direction}
                  aria-label={'Move ' + sectionNames[id] + (direction === -1 ? ' up' : ' down')}
                  disabled={!available[index + direction]}
                  onClick={() => {
                    change(reorder(draft, id, direction, allowed));
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                </button>
              );
            })}
          </li>
        ))}
      </ol>
      <div className={styles.dialogFooter}>
        <button
          className={styles.reset}
          type="button"
          onClick={() => {
            change(readLayout(null));
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
          Restore defaults
        </button>
        <Button variant="outline" type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={available.every((s) => s.hidden)}
          onClick={() => {
            onSave(draft);
            dialog.current?.close();
          }}
        >
          Save layout
        </Button>
      </div>
    </dialog>
  );
}
