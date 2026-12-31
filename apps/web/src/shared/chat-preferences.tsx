'use client';
import { useState } from 'react';
import { seriShortcut, seriResult, type SeriCommand } from '@erp/contracts';
export type ShortcutSender = (command: SeriCommand) => Promise<unknown>;
export function useShortcut(send?: ShortcutSender) {
  const [pin, set] = useState(''),
    [revision, update] = useState<number>(),
    [status, say] = useState(''),
    [pending, wait] = useState(false);
  async function change(name?: string) {
    if (pending) return;
    if (!send) {
      if (name !== undefined) set(name);
      return;
    }
    wait(true);
    try {
      const result = seriResult.parse(
        await send(
          name === undefined
            ? { op: 'shortcut' }
            : {
                op: 'shortcut',
                change: { name: seriShortcut.parse(name), revision: revision ?? 0 },
              },
        ),
      );
      if (result.status !== 'shortcut') throw Error();
      set(result.name);
      update(result.revision);
      say(name === undefined ? '' : 'Shortcut saved privately.');
    } catch {
      say('Shortcut unavailable. Reopen to refresh.');
    } finally {
      wait(false);
    }
  }
  return {
    pin,
    pending,
    status,
    load: () => void change(),
    pick: (name: string) => void change(name),
  };
}
