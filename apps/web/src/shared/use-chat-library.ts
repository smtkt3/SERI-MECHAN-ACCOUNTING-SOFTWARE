'use client';
import { playFeedback } from './sound-feedback';
import { useState, useRef, useEffect } from 'react';
import { seriResult, type SeriChat, type SeriCommand } from '@erp/contracts';
import type { Chat } from './conversation-library';
import type { Exchange } from './seri-actions';
import type { LibraryChange } from './chat-library';
interface Active {
  id: string;
  revision: number;
  chain: Promise<void>;
  failed: boolean;
}
const threads = new WeakMap<Exchange, Active>();
const fresh = (id: string = crypto.randomUUID(), revision = 0): Active => ({
  id,
  revision,
  chain: Promise.resolve(),
  failed: false,
});
export function useChatLibrary(
  enabled: boolean,
  timezone: string,
  last: Exchange | undefined,
  send: (cmd: SeriCommand) => Promise<unknown>,
  restore: (turns: Exchange[]) => void,
) {
  const active = useRef<Active | undefined>(last ? threads.get(last) : undefined);
  const [activeId, mark] = useState<string | undefined>(() =>
    last ? threads.get(last)?.id : undefined,
  );
  const [chats, save] = useState<SeriChat[]>([]);
  const [message, show] = useState('');
  const [pending, wait] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    if (!enabled) {
      active.current = undefined;
      save([]);
      show('');
    }
    return () => {
      generation.current++;
    };
  }, [enabled]);
  const clear = () => {
    active.current = undefined;
    mark(undefined);
    show('');
    generation.current++;
    wait(false);
  };
  async function execute(cmd: SeriCommand) {
    const response = seriResult.parse(await send(cmd));
    if (response.status !== 'ok') throw Error(response.status);
    return response;
  }
  function failed(e: unknown) {
    const reason = e instanceof Error ? e.message : '';
    show(
      reason === 'conflict'
        ? 'Chat changed elsewhere. Reopen History before editing.'
        : reason === 'private'
          ? 'Sensitive question kept out of history.'
          : reason === 'full'
            ? 'Conversation full. Start a new chat.'
            : 'Could not confirm history. Check History before continuing.',
    );
  }
  function append(turn: Exchange) {
    if (!enabled) return;
    const target = active.current ?? fresh();
    active.current = target;
    mark(target.id);
    threads.set(turn, target);
    const check = generation.current;
    target.chain = target.chain.then(async () => {
      if (target.failed) return;
      try {
        const saved = await execute({
          op: 'append',
          id: target.id,
          revision: target.revision,
          turn,
        });
        const chat = saved.chats[0];
        if (!chat) throw Error('unavailable');
        target.revision = chat.revision;
        if (check !== generation.current) return;
        save((prev) => [chat, ...prev.filter((r) => r.id !== chat.id)]);
        show('');
      } catch (e) {
        if (!(e instanceof Error && e.message === 'private')) target.failed = true;
        if (check === generation.current) failed(e);
      }
    });
  }
  function reload() {
    if (!enabled) return;
    const check = ++generation.current;
    wait(true);
    save([]);
    show('');
    void (async () => {
      try {
        await active.current?.chain;
        let after: string | undefined;
        const rows: SeriChat[] = [];
        do {
          const page = await execute({ op: 'list', ...(after ? { after } : {}) });
          if (check !== generation.current) return;
          rows.push(...page.chats);
          if (after && page.next && after >= page.next) throw Error('cursor');
          after = page.next;
        } while (after);
        save(rows);
      } catch (e) {
        if (check === generation.current) failed(e);
      } finally {
        if (check === generation.current) wait(false);
      }
    })();
  }
  function open(chat?: Chat) {
    const current = chats.find((r) => r.id === chat?.id);
    if (chat && !current) return;
    clear();
    restore(current?.turns ?? []);
    if (current) {
      const target = fresh(current.id, current.revision);
      active.current = target;
      mark(target.id);
      for (const turn of current.turns) threads.set(turn, target);
      show('Previous replies are snapshots. Ask again for current figures.');
    }
  }
  function change(chat: Chat, action: LibraryChange) {
    const row = chats.find((r) => r.id === chat.id);
    if (!row || pending) return;
    const check = generation.current;
    wait(true);
    void execute({
      id: row.id,
      revision: row.revision,
      ...(typeof action === 'string'
        ? { op: action }
        : { op: 'rename' as const, title: action.title }),
    })
      .then((result) => {
        if (check !== generation.current) return;
        save((prev) => [...prev.filter((v) => v.id !== row.id), ...result.chats]);
        playFeedback(action === 'delete' ? 'deleted' : 'updated');
        if (active.current?.id === row.id) {
          if (action === 'delete' || action === 'archive') open();
          else active.current.revision = row.revision + 1;
        }
      })
      .catch((e: unknown) => {
        if (check === generation.current) failed(e);
      })
      .finally(() => {
        if (check === generation.current) wait(false);
      });
  }
  return {
    clear,
    shortcut: enabled ? send : undefined,
    append,
    props: {
      chats,
      activeId,
      timezone,
      pending,
      message,
      reload,
      open,
      change,
    },
  };
}
