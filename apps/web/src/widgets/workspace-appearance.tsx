'use client';

import { useId, useLayoutEffect, useState } from 'react';
import { Button } from '@erp/ui/button';
import { AlignJustify, Moon, Rows3, SlidersHorizontal, Sun, X } from 'lucide-react';

const defaults = { theme: 'light', density: 'standard' } as const;
interface Preferences {
  theme: 'light' | 'dark';
  density: 'standard' | 'compact';
}
const key = 'erp-workspace-appearance';

function readPreferences(): Preferences {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (stored && typeof stored === 'object') {
      return {
        theme: 'theme' in stored && stored.theme === 'dark' ? 'dark' : 'light',
        density: 'density' in stored && stored.density === 'compact' ? 'compact' : 'standard',
      };
    }
  } catch {
    // Storage may be disabled or contain an old format.
  }
  return defaults;
}

export function WorkspaceAppearance() {
  const id = useId();
  const [preferences, setPreferences] = useState<Preferences>(defaults);

  useLayoutEffect(() => {
    setPreferences(readPreferences());
  }, []);

  useLayoutEffect(() => {
    // Native dialogs and portalled lookups share the workspace palette.
    const root = document.documentElement;
    root.dataset.workspaceTheme = preferences.theme;
    root.dataset.workspaceDensity = preferences.density;
    return () => {
      delete root.dataset.workspaceTheme;
      delete root.dataset.workspaceDensity;
    };
  }, [preferences]);

  function update(change: Partial<Preferences>) {
    const next = { ...preferences, ...change };
    setPreferences(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Preferences still work for this session in private browsing.
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        className="appearance-trigger"
        aria-label="Workspace appearance"
        title="Workspace appearance"
        popoverTarget={id}
      >
        <SlidersHorizontal size={17} aria-hidden="true" />
      </Button>
      <section
        id={id}
        className="appearance-panel"
        popover="auto"
        aria-label="Workspace appearance"
      >
        <header>
          <h2>Appearance</h2>
          <button
            type="button"
            aria-label="Close appearance"
            popoverTarget={id}
            popoverTargetAction="hide"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <fieldset>
          <legend>Theme</legend>
          <div>
            <button
              type="button"
              aria-pressed={preferences.theme === 'light'}
              onClick={() => {
                update({ theme: 'light' });
              }}
            >
              <Sun size={16} aria-hidden="true" /> Light
            </button>
            <button
              type="button"
              aria-pressed={preferences.theme === 'dark'}
              onClick={() => {
                update({ theme: 'dark' });
              }}
            >
              <Moon size={16} aria-hidden="true" /> Dark
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>Density</legend>
          <div>
            <button
              type="button"
              aria-pressed={preferences.density === 'standard'}
              onClick={() => {
                update({ density: 'standard' });
              }}
            >
              <Rows3 size={16} aria-hidden="true" /> Standard
            </button>
            <button
              type="button"
              aria-pressed={preferences.density === 'compact'}
              onClick={() => {
                update({ density: 'compact' });
              }}
            >
              <AlignJustify size={16} aria-hidden="true" /> Compact
            </button>
          </div>
        </fieldset>
      </section>
    </>
  );
}
