'use client';
import type { Exchange } from '../../shared/seri-actions';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronUp,
  MessageCircle,
  MessagesSquare,
  Minus,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import { TaskFromChat, MessageBody } from './task-from-chat';
import { messageLink, recordRef } from './record-links';
import { companyPath } from '@/entities/workspace';
import { usePathname } from 'next/navigation';
import { CalendarPlus, Link2 } from 'lucide-react';
import type { StaffMessage } from '@erp/contracts';
import { useBriefing, preferenceKey } from '../../shared/daily-brief';
import { SeriAssistant } from './seri-assistant';
import { mayAsk } from './seri-insights';
import { StaffSupport } from './staff-support';
import { GroupEditor } from './group-editor';
import { Users, Paperclip, Reply, SmilePlus, AtSign, Megaphone } from 'lucide-react';
import { staffChatRequestSchema, allowsSection, type StaffContact } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { staffChannel } from './channel';
import { threadKey, useStaffChat } from './use-staff-chat';
import './floating-chat.css';

function Avatar({ person }: { person: StaffContact }) {
  return (
    <span className="sc-avatar" aria-hidden>
      {person.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word[0])
        .join('')
        .toUpperCase()}
      <i data-active={person.online} />
    </span>
  );
}
const badge = (n: number) => (n > 99 ? '99+' : String(n));

export function FloatingChat({
  dock,
  guides,
  current: currentPage,
}: {
  dock: HTMLDivElement | null;
  guides: { title: string; path: string; group: string }[];
  current: string;
}) {
  const { generation, scope, caps, timezone, company, profile } = useCompany();
  const { tenantId, companyId, viewBranch } = scope;
  const schedule = useBriefing(
    timezone,
    preferenceKey(profile.id, tenantId, companyId, viewBranch),
  );
  const ready = mayAsk(caps) && Boolean(schedule.due);
  const channel = useMemo(
    () => staffChannel({ generation, scope: { tenantId, companyId, viewBranch } }),
    [generation, tenantId, companyId, viewBranch],
  );
  const chat = useStaffChat(channel);
  const { current, contacts, open, offline, messages, seen } = chat;
  const { toast } = chat;
  const identity = [
    generation,
    profile.id,
    tenantId,
    companyId,
    viewBranch,
    caps.permissions.join(','),
    caps.sectionAccess?.privateFields.join(','),
    caps.sectionAccess?.version,
  ].join(':');
  const [log, storeLog] = useState<{ scope: string; items: Exchange[] }>({
    scope: identity,
    items: [],
  });
  useEffect(() => {
    if (log.scope !== identity || !mayAsk(caps)) {
      if (log.items.length) storeLog({ scope: identity, items: [] });
      return;
    }
    if (!log.items.length) return;
    const timeout = setTimeout(
      () => {
        storeLog({ scope: identity, items: [] });
      },
      15 * 60 * 1000,
    );
    return () => {
      clearTimeout(timeout);
    };
  }, [log, identity, caps]);
  const [filter, setFilter] = useState('');
  const [atEnd, setAtEnd] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const offset = useRef<number | undefined>(undefined);
  const selected = current ? threadKey(current) : undefined;
  const latest = messages.at(-1);
  const total = contacts?.reduce((n, c) => n + c.unread, 0) ?? 0;
  const online = contacts?.filter((c) => c.online).length ?? 0;
  const [tab, show] = useState<'staff' | 'groups' | 'help' | 'ai'>('staff');
  const [planned, plan] = useState<{ thread: string; message: StaffMessage }>();
  const pathname = usePathname();
  const root = companyPath(company) + '/';
  const page = pathname.startsWith(root) ? recordRef(pathname.slice(root.length - 1)) : undefined;
  const [creating, create] = useState(false);
  const [reactTo, reactions] = useState('');
  const [mentions, suggest] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const people = contacts?.filter((c) => !c.group) ?? [];
  const canAnnounce = caps.permissions.includes('identity.role.assign');
  const rows = contacts
    ?.filter((c) => Boolean(c.group) === (tab === 'groups'))
    .filter((c) =>
      (c.name + ' ' + (c.branchName ?? ''))
        .toLocaleLowerCase()
        .includes(filter.toLocaleLowerCase().trim()),
    );
  const canSend =
    allowsSection(caps.sectionAccess, '/chat', 'create') &&
    (!current?.group?.announcement || (current.group.owner && canAnnounce));
  const canManage = canSend && allowsSection(caps.sectionAccess, '/chat', 'edit');
  async function chooseFile(file: File) {
    try {
      if (file.size > 307200 || !file.size) throw Error();
      const bytes = new Uint8Array(await file.arrayBuffer());
      let raw = '';
      for (const byte of bytes) raw += String.fromCharCode(byte);
      const check = staffChatRequestSchema.safeParse({
        channel: 'staff',
        action: 'send',
        text: file.name,
        target: chat.target,
        clientId: crypto.randomUUID(),
        file: { type: file.type, name: file.name, data: btoa(raw) },
      });
      if (!check.success || check.data.action !== 'send' || !check.data.file) throw Error();
      chat.attach(check.data.file, chat.asset?.quote);
    } catch {
      chat.warn('Choose a PNG, JPG or TXT file up to 300 KB with a short, valid name.');
    }
  }
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }),
    [timezone],
  );
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }),
    [timezone],
  );
  function bottom() {
    if (!scroll.current) return;
    scroll.current.scrollTop = scroll.current.scrollHeight;
    seen.current = latest?.sequence;
    setAtEnd(true);
  }
  useLayoutEffect(() => {
    if (!open) return;
    offset.current = undefined;
    if (selected) {
      textarea.current?.focus({ preventScroll: true });
      bottom();
    } else search.current?.focus({ preventScroll: true });
  }, [open, selected]);
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box || !open) return;
    if (offset.current !== undefined && !chat.paging) {
      box.scrollTop = box.scrollHeight - offset.current;
      offset.current = undefined;
    } else if (!chat.paging && (atEnd || latest?.mine)) bottom();
  }, [latest?.sequence, chat.paging, open]);
  function close() {
    chat.setOpen(false);
    requestAnimationFrame(() => launch.current?.focus());
  }
  function back() {
    plan(undefined);
    suggest(false);
    reactions('');
    show(current?.group ? 'groups' : 'staff');
    setFilter('');
    chat.choose();
  }
  if (chat.unavailable) return null;
  return (
    <div
      className="seri-chat"
      data-open={open}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          close();
        }
      }}
    >
      {toast && contacts?.some((c) => threadKey(c) === threadKey(toast) && c.unread > 0) && (
        <div className="sc-toast" role="status">
          <button
            type="button"
            onClick={() => {
              chat.choose(toast);
            }}
          >
            <MessageCircle size={18} />
            <span>
              New message from <b>{toast.name}</b>
            </span>
          </button>
          <button
            type="button"
            aria-label="Dismiss message notification"
            onClick={() => {
              chat.setToast(undefined);
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {!open ? (
        dock &&
        createPortal(
          <button
            type="button"
            ref={launch}
            aria-expanded={false}
            aria-label={
              'Open staff chat' +
              (total ? ', ' + String(total) + ' unread' : '') +
              (ready ? ', daily briefing ready' : '')
            }
            title={offline ? 'Staff chat · reconnecting' : 'Staff chat'}
            className="sc-launch"
            onClick={() => {
              chat.setToast(undefined);
              chat.setOpen(true);
            }}
          >
            <MessagesSquare size={19} />
            {total > 0 && <span>{badge(total)}</span>}
            {offline && <i />}
            {ready && <b className="sc-signal" title="Daily briefing ready" />}
          </button>,
          dock,
        )
      ) : (
        <section aria-label="Staff chat" className="sc-panel">
          <div className="sc-top">
            {current ? (
              <>
                <button
                  type="button"
                  aria-label="Back to staff"
                  onClick={back}
                  disabled={chat.sending || chat.paging}
                >
                  <ArrowLeft />
                </button>
                {current.group ? <Users size={19} /> : <Avatar person={current} />}
              </>
            ) : (
              <MessagesSquare size={22} />
            )}
            <div className="sc-heading">
              <strong>{current?.name ?? 'Staff chat'}</strong>
              <small>
                {current
                  ? [
                      current.branchName,
                      current.group
                        ? current.group.announcement
                          ? 'Announcements'
                          : current.group.members.join(', ')
                        : current.typing
                          ? 'Typing…'
                          : current.online
                            ? 'Online'
                            : 'Offline',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : company.legalName}
              </small>
            </div>
            <button type="button" aria-label="Minimize chat" onClick={close}>
              <Minus />
            </button>
          </div>
          {offline && (
            <div className="sc-warning" role="status">
              Reconnecting…
              <button type="button" onClick={chat.retry}>
                <RefreshCw size={14} />
                Retry
              </button>
            </div>
          )}
          {current && planned?.thread === threadKey(current) ? (
            <TaskFromChat
              message={planned.message}
              close={() => {
                plan(undefined);
              }}
              share={(link) => {
                if (chat.draft || chat.asset?.file || !canSend) {
                  chat.warn('Finish your draft before sharing from Calendar.');
                  plan(undefined);
                  return;
                }
                chat.edit(link);
                plan(undefined);
              }}
            />
          ) : current ? (
            <>
              <div
                className="sc-log"
                ref={scroll}
                role="log"
                aria-label="Private conversation"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const end = el.scrollHeight - el.scrollTop - el.clientHeight < 18;
                  setAtEnd(end);
                  if (end) seen.current = latest?.sequence;
                }}
              >
                {chat.more && (
                  <button
                    type="button"
                    className="sc-more"
                    disabled={chat.paging || chat.sending}
                    onClick={() => {
                      if (scroll.current)
                        offset.current = scroll.current.scrollHeight - scroll.current.scrollTop;
                      void chat.execute('older');
                    }}
                  >
                    <ChevronUp size={15} />
                    {chat.paging ? 'Loading…' : 'Earlier messages'}
                  </button>
                )}
                {!latest && (
                  <p className="sc-empty">Start a private conversation with {current.name}.</p>
                )}
                {messages.map((msg, i) => {
                  const prev = messages[i - 1];
                  const day = date.format(new Date(msg.sentAt));
                  return (
                    <div key={msg.sequence}>
                      {(!prev || day !== date.format(new Date(prev.sentAt))) && (
                        <div className="sc-date">{day}</div>
                      )}
                      <div className={'sc-line' + (msg.mine ? ' sc-sent' : '')}>
                        {current.group && !msg.mine && <b>{msg.sender}</b>}
                        {msg.reply && <blockquote>{msg.reply}</blockquote>}
                        <MessageBody text={msg.text} close={close} />
                        {msg.attachment && (
                          <button
                            type="button"
                            className="sc-file"
                            onClick={() => {
                              if (chat.target)
                                void chat.interact({
                                  channel: 'staff',
                                  action: 'download',
                                  target: chat.target,
                                  sequence: msg.sequence,
                                });
                            }}
                          >
                            <Paperclip size={12} /> {msg.attachment}
                          </button>
                        )}
                        {!!msg.reactions?.length && (
                          <span>
                            {msg.reactions.map((r) => (
                              <span key={r.emoji}>
                                {r.emoji} {r.count}{' '}
                              </span>
                            ))}
                          </span>
                        )}
                        <small>
                          {allowsSection(caps.sectionAccess, '/calendar', 'create') && (
                            <button
                              type="button"
                              aria-label="Add to Calendar"
                              title="Add to Calendar"
                              onClick={() => {
                                plan({ thread: threadKey(current), message: msg });
                              }}
                            >
                              <CalendarPlus size={14} />
                            </button>
                          )}
                          {canSend && (
                            <>
                              <button
                                type="button"
                                aria-label="Reply to message"
                                onClick={() => {
                                  chat.attach(chat.asset?.file, msg);
                                  textarea.current?.focus();
                                }}
                              >
                                <Reply size={13} />
                              </button>
                              <button
                                type="button"
                                aria-label="React to message"
                                onClick={() => {
                                  reactions(reactTo === msg.sequence ? '' : msg.sequence);
                                }}
                              >
                                <SmilePlus size={13} />
                              </button>
                            </>
                          )}
                          <time dateTime={msg.sentAt}>{time.format(new Date(msg.sentAt))}</time>
                          {msg.mine &&
                            (msg.read ? (
                              <CheckCheck aria-label="Read" size={15} />
                            ) : (
                              <Check aria-label="Sent" size={14} />
                            ))}
                        </small>
                        {reactTo === msg.sequence && (
                          <div className="sc-tools">
                            {(['👍', '❤️', '✅', '👏'] as const).map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => {
                                  reactions('');
                                  if (chat.target)
                                    void chat.interact({
                                      channel: 'staff',
                                      action: 'react',
                                      target: chat.target,
                                      sequence: msg.sequence,
                                      emoji: msg.reactions?.some((r) => r.mine && r.emoji === emoji)
                                        ? null
                                        : emoji,
                                    });
                                }}
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {!atEnd && (
                <button type="button" className="sc-bottom" onClick={bottom}>
                  Latest messages ↓
                </button>
              )}
              {chat.failed && (
                <div role="alert" className="sc-warning">
                  Send unconfirmed. Your message is here.
                  <button
                    type="button"
                    disabled={chat.sending}
                    onClick={() => void chat.execute('send')}
                  >
                    Retry
                  </button>
                </div>
              )}
              {chat.issue && (
                <div className="sc-warning" role="alert">
                  {chat.issue}
                </div>
              )}
              {chat.asset?.quote && (
                <button
                  type="button"
                  className="sc-file"
                  onClick={() => {
                    chat.attach(chat.asset?.file);
                  }}
                >
                  Reply · {chat.asset.quote.text.slice(0, 60)} ×
                </button>
              )}
              {chat.asset?.file && (
                <button
                  type="button"
                  className="sc-file"
                  onClick={() => {
                    chat.attach(undefined, chat.asset?.quote);
                  }}
                >
                  {chat.asset.file.name} ×
                </button>
              )}
              {mentions && current.group && (
                <div className="sc-options">
                  {current.group.members.map((name) => (
                    <button
                      type="button"
                      key={name}
                      onClick={() => {
                        chat.edit((chat.draft + ' @' + name + ' ').trimStart().slice(0, 2000));
                        suggest(false);
                        textarea.current?.focus();
                      }}
                    >
                      @{name}
                    </button>
                  ))}
                </div>
              )}
              {canSend ? (
                <div className="sc-compose">
                  {page && (
                    <button
                      type="button"
                      className="sc-icon"
                      disabled={!!chat.draft || chat.sending || !!chat.asset?.file}
                      aria-label="Share current page"
                      title={'Prepare link to ' + page.label}
                      onClick={() => {
                        chat.edit(messageLink(page.path));
                      }}
                    >
                      <Link2 size={15} />
                    </button>
                  )}
                  <input
                    type="file"
                    hidden
                    ref={upload}
                    accept=".png,.jpg,.jpeg,.txt"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = '';
                      if (file) void chooseFile(file);
                    }}
                  />
                  <button
                    className="sc-icon"
                    type="button"
                    disabled={chat.sending}
                    aria-label="Attach image or text"
                    title="Chat only · PNG, JPG or TXT · 300 KB"
                    onClick={() => upload.current?.click()}
                  >
                    <Paperclip size={16} />
                  </button>
                  {current.group && (
                    <button
                      className="sc-icon"
                      type="button"
                      aria-label="Mention member"
                      onClick={() => {
                        suggest(!mentions);
                      }}
                    >
                      <AtSign size={16} />
                    </button>
                  )}
                  <textarea
                    ref={textarea}
                    aria-label="Message"
                    rows={2}
                    placeholder="Write a message…"
                    maxLength={2000}
                    value={chat.draft}
                    readOnly={chat.sending}
                    onChange={(e) => {
                      chat.edit(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void chat.execute('send');
                      }
                    }}
                  />
                  <button
                    type="button"
                    aria-label="Send message"
                    disabled={
                      (!chat.draft.trim() && !chat.asset?.file) || chat.sending || chat.paging
                    }
                    onClick={() => {
                      textarea.current?.focus();
                      void chat.execute('send');
                    }}
                  >
                    <Send size={18} />
                  </button>
                  {chat.draft.length >= 1800 && <small>{chat.draft.length} / 2000</small>}
                </div>
              ) : (
                <div className="sc-empty">You have read-only access.</div>
              )}
            </>
          ) : creating ? (
            <GroupEditor
              people={people}
              channel={channel}
              announce={canAnnounce}
              close={() => {
                create(false);
                chat.retry();
              }}
            />
          ) : (
            <>
              <div className="sc-tabs">
                {(['staff', 'groups'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={tab === t}
                    onClick={() => {
                      show(t);
                      setFilter('');
                    }}
                  >
                    {t === 'staff' ? 'Staff' : 'Groups'}
                    {contacts?.some((c) => Boolean(c.group) === (t === 'groups') && c.unread > 0)
                      ? ' •'
                      : ''}
                  </button>
                ))}
                {canSend && (
                  <button
                    type="button"
                    aria-pressed={tab === 'help'}
                    onClick={() => {
                      show('help');
                    }}
                  >
                    Support
                  </button>
                )}
                {mayAsk(caps) && (
                  <button
                    type="button"
                    aria-pressed={tab === 'ai'}
                    onClick={() => {
                      show('ai');
                    }}
                  >
                    Seri AI{ready ? ' •' : ''}
                  </button>
                )}
              </div>
              {tab === 'ai' && mayAsk(caps) ? (
                <SeriAssistant
                  log={identity === log.scope ? log.items : []}
                  storeLog={(items) => {
                    storeLog({ scope: identity, items });
                  }}
                  guides={guides}
                  current={currentPage}
                  key={identity}
                  close={close}
                  schedule={schedule}
                />
              ) : tab === 'help' ? (
                <StaffSupport channel={channel} timezone={timezone} />
              ) : (
                <>
                  <label className="sc-find">
                    <Search size={17} />
                    <input
                      ref={search}
                      type="search"
                      aria-label="Find staff"
                      value={filter}
                      placeholder={tab === 'staff' ? 'Search staff or branch' : 'Search groups'}
                      onChange={(e) => {
                        setFilter(e.target.value);
                      }}
                    />
                  </label>
                  <div className="sc-label">
                    <b>{tab === 'staff' ? 'Team members' : 'Groups'}</b>
                    {tab === 'groups' ? (
                      canManage && (
                        <button
                          type="button"
                          className="sc-primary"
                          onClick={() => {
                            create(true);
                          }}
                        >
                          + New group
                        </button>
                      )
                    ) : (
                      <span>{contacts ? String(online) + ' online' : 'Connecting…'}</span>
                    )}
                  </div>
                  <div className="sc-list">
                    {rows?.map((c) => (
                      <button
                        type="button"
                        key={threadKey(c)}
                        onClick={() => {
                          chat.choose(c);
                        }}
                      >
                        {c.group ? (
                          c.group.announcement ? (
                            <Megaphone size={19} />
                          ) : (
                            <Users size={19} />
                          )
                        ) : (
                          <Avatar person={c} />
                        )}
                        <span className="sc-person">
                          <b>{c.name}</b>
                          <small>
                            {[
                              c.branchName,
                              c.group
                                ? c.group.announcement
                                  ? 'Announcements'
                                  : String(c.group.members.length) + ' members'
                                : c.typing
                                  ? 'Typing…'
                                  : c.online
                                    ? 'Online'
                                    : 'Offline',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </span>
                        {c.unread > 0 && (
                          <span className="sc-count" aria-label={String(c.unread) + ' unread'}>
                            {badge(c.unread)}
                          </span>
                        )}
                      </button>
                    ))}
                    {rows?.length === 0 && (
                      <p className="sc-empty">
                        {tab === 'groups'
                          ? 'No groups to display.'
                          : filter
                            ? 'No matching staff.'
                            : 'No other staff are available in this workspace.'}
                      </p>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
