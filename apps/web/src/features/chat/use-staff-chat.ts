'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  ChatAttachment,
  StaffChatRequest,
  StaffContact,
  StaffMessage,
  StaffTarget,
} from '@erp/contracts';
import { ApiError } from '@/shared/api';
import type { StaffChannel } from './channel';

export const threadKey = ({ peer, branchId }: StaffTarget) => peer + '/' + (branchId ?? 'company');
const targetOf = ({ peer, branchId }: StaffTarget) => ({ peer, branchId });
const empty: StaffMessage[] = [];
export function useStaffChat(channel: StaffChannel) {
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [target, select] = useState<StaffTarget>();
  const [contacts, setContacts] = useState<StaffContact[]>();
  const [messages, setMessages] = useState<StaffMessage[]>(empty);
  const [older, setOlder] = useState<StaffMessage[]>(empty);
  const [more, setMore] = useState(false);
  const paged = useRef<boolean | undefined>(undefined);
  const [unavailable, setUnavailable] = useState(false);
  const [offline, setOffline] = useState(false);
  const [sending, setSending] = useState(false);
  const [paging, setPaging] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  const [toast, setToast] = useState<StaffContact>();
  const [refresh, trigger] = useState(0);
  const retry = useCallback(() => {
    trigger((n) => n + 1);
  }, []);
  const previous = useRef<StaffContact[] | undefined>(undefined);
  const outgoing = useRef(new Map<string, Extract<StaffChatRequest, { action: 'send' }>>());
  const active = useRef<AbortController | null>(null);
  const typed = useRef(0);
  const seen = useRef<string | undefined>(undefined);
  const lock = useRef(false);
  const key = target ? threadKey(target) : '';
  const current = contacts?.find((c) => threadKey(c) === key);
  const [assets, setAssets] = useState<
    Record<string, { file?: ChatAttachment; quote?: StaffMessage }>
  >({});
  const [issue, warn] = useState('');
  const asset = assets[key];
  function attach(file?: ChatAttachment, quote?: StaffMessage) {
    outgoing.current.delete(key);
    setFailed(false);
    warn('');
    setAssets((list) => ({ ...list, [key]: { file, quote } }));
  }
  const draft = drafts[key] ?? '';
  function resetThread() {
    active.current?.abort();
    warn('');
    setOlder(empty);
    setMessages(empty);
    setMore(false);
    paged.current = undefined;
    seen.current = undefined;
    typed.current = 0;
    setFailed(false);
  }
  function choose(contact?: StaffContact) {
    if (lock.current) return;
    resetThread();
    setToast(undefined);
    setOpen(true);
    if (contact && outgoing.current.has(threadKey(contact))) setFailed(true);
    select(contact ? targetOf(contact) : undefined);
    retry();
  }
  function edit(value: string) {
    typed.current = value.trim() ? Date.now() : 0;
    if (outgoing.current.get(key)?.text !== value.trim()) {
      outgoing.current.delete(key);
      setFailed(false);
    }
    setDrafts((all) => ({ ...all, [key]: value }));
  }
  function clearPrivateState() {
    setContacts(undefined);
    setOlder(empty);
    setMessages(empty);
    select(undefined);
    setToast(undefined);
    setAssets({});
    setDrafts({});
    outgoing.current.clear();
    previous.current = undefined;
    seen.current = undefined;
    typed.current = 0;
  }
  function applyDirectory(list: StaffContact[]) {
    const before = previous.current;
    if (before) {
      const counts = new Map(before.map((c) => [threadKey(c), c.unread]));
      const incoming = list.find(
        (c) => c.unread > (counts.get(threadKey(c)) ?? 0) && (!open || threadKey(c) !== key),
      );
      if (incoming) {
        setToast(incoming);
        playFeedback('chat');
      }
    }
    previous.current = list;
    setContacts(list);
    setUnavailable(false);
    setOffline(false);
  }
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => {
      setToast(undefined);
    }, 5000);
    return () => {
      clearTimeout(id);
    };
  }, [toast]);
  useEffect(() => {
    let alive = true,
      failures = 0,
      working = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Presence is a database write. A collapsed chat must not put a sync
    // ahead of the user's first report, especially in the BD action queue.
    let deferredAt: number | undefined;
    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), ms);
    };
    const run = async () => {
      if (!alive || working || lock.current || document.hidden) return;
      if (!open && (queries.isFetching() || queries.isMutating())) {
        deferredAt ??= performance.now();
        if (performance.now() - deferredAt < 8000) {
          schedule(900 + Math.floor(Math.random() * 600));
          return;
        }
      }
      deferredAt = undefined;
      working = true;
      clearTimeout(timer);
      const request = new AbortController();
      active.current = request;
      const isCurrent = () => alive && !request.signal.aborted;
      const focused = open && target;
      const controller = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
      try {
        const result = await channel.exchange(
          {
            channel: 'staff',
            action: 'sync',
            ...(focused
              ? {
                  target,
                  typing: document.hasFocus() && Date.now() - typed.current < 3200,
                  ...(document.hasFocus() && seen.current ? { seen: seen.current } : {}),
                }
              : {}),
          },
          controller,
        );
        if (!isCurrent()) return;
        applyDirectory(result.contacts);
        if (
          !focused &&
          target &&
          !result.contacts.some((row) => threadKey(row) === threadKey(target))
        ) {
          resetThread();
          select(undefined);
          setAssets({});
          setDrafts({});
          outgoing.current.clear();
        }
        if (focused) {
          const page = result.messages;
          setMessages((old) => {
            if (!old.length) return page;
            // Preserve scrollback across rolling 50-message windows.
            if (!page.length || !page.some((m) => m.sequence === old[old.length - 1]?.sequence))
              return page;
            const overlap = old.findIndex((m) => m.sequence === page[0]?.sequence);
            return overlap > 0 ? [...old.slice(0, overlap), ...page] : page;
          });
          setMore(paged.current ?? result.more);
        }
        failures = 0;
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          clearPrivateState();
          if (!focused) {
            setUnavailable(true);
            return;
          }
        } else {
          setOffline(true);
          failures++;
        }
      } finally {
        working = false;
      }
      if (!isCurrent()) return;
      const jitter = Math.floor(Math.random() * 3000);
      if (failures) schedule(Math.min(60000, 3000 * 2 ** failures + jitter));
      else if (open) schedule(2000);
      else schedule(30000 + jitter);
    };
    const wake = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      if (open) void run();
      else schedule(750 + Math.floor(Math.random() * 1500));
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    if (open || refresh) void run();
    else schedule(8000 + Math.floor(Math.random() * 8000));
    return () => {
      alive = false;
      clearTimeout(timer);
      if (!lock.current) active.current?.abort();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [channel, open, target, refresh, queries]);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  async function execute(action: 'send' | 'older') {
    if (!target || lock.current) return;
    const before = older[0]?.sequence ?? messages[0]?.sequence;
    if (action === 'send' ? !draft.trim() && !asset?.file : !before) return;
    lock.current = true;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    try {
      if (action === 'send') {
        setSending(true);
        typed.current = 0;
        const payload = outgoing.current.get(key) ?? {
          channel: 'staff' as const,
          action: 'send' as const,
          clientId: crypto.randomUUID(),
          text: draft.trim() || (asset?.file?.name ?? ''),
          ...(asset?.file ? { file: asset.file } : {}),
          ...(asset?.quote ? { reply: asset.quote.sequence } : {}),
          target,
        };
        outgoing.current.set(key, payload);
        const result = await channel.exchange(payload, signal);
        if (request.signal.aborted) return;
        applyDirectory(result.contacts);
        setMessages((old) => [
          ...old.filter((m) => BigInt(m.sequence) < BigInt(result.messages[0]?.sequence ?? '0')),
          ...result.messages,
        ]);
        setMore(paged.current ?? result.more);
        outgoing.current.delete(key);
        setFailed(false);
        attach();
        setDrafts((all) => ({ ...all, [key]: '' }));
      } else {
        setPaging(true);
        const result = await channel.exchange(
          { channel: 'staff', action: 'sync', target, before },
          signal,
        );
        if (request.signal.aborted) return;
        paged.current = result.more;
        setOlder((old) => [...result.messages, ...old]);
        setMore(result.more);
      }
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof ApiError && [401, 403].includes(error.status)) clearPrivateState();
      else if (action === 'send') setFailed(true);
      else setOffline(true);
    } finally {
      lock.current = false;
      setSending(false);
      setPaging(false);
      retry();
    }
  }
  async function interact(cmd: Extract<StaffChatRequest, { action: 'download' | 'react' }>) {
    if (lock.current || !current || threadKey(cmd.target) !== key) return;
    warn('');
    try {
      const data = await channel.exchange(cmd, AbortSignal.timeout(15000));
      if (cmd.action === 'download' && data.file) {
        const anchor = document.createElement('a');
        const blob = new Blob([Uint8Array.from(atob(data.file.data), (v) => v.charCodeAt(0))], {
          type: 'application/octet-stream',
        });
        anchor.href = URL.createObjectURL(blob);
        anchor.download = data.file.name;
        anchor.click();
        playFeedback('exported');
        setTimeout(() => {
          URL.revokeObjectURL(anchor.href);
        }, 10000);
      } else if (cmd.action === 'react') {
        const found = data.messages.find((m) => m.sequence === cmd.sequence);
        const apply = (m: StaffMessage) =>
          m.sequence !== cmd.sequence
            ? m
            : (found ?? {
                ...m,
                reactions: cmd.emoji ? [{ emoji: cmd.emoji, count: 1, mine: true }] : [],
              });
        setMessages((all) => all.map(apply));
        setOlder((all) => all.map(apply));
        retry();
      }
    } catch {
      warn('This action could not be confirmed. Refresh the conversation.');
    }
  }
  return {
    issue,
    warn,
    asset,
    attach,
    interact,
    target,
    open,
    setOpen,
    contacts,
    current,
    choose,
    messages: [...older, ...messages],
    more,
    offline,
    unavailable,
    sending,
    paging,
    draft,
    edit,
    failed,
    toast,
    setToast,
    execute,
    retry,
    seen,
  };
}
