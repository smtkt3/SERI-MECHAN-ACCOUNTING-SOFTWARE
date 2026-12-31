'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useMemo, useState } from 'react';
import {
  Archive,
  Check,
  History,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  Undo2,
  X,
  Download,
} from 'lucide-react';
import { groups, normalizeTitle, type Chat } from './conversation-library';
import { plain } from './seri-actions';
import styles from './conversation-library.module.css';

export type LibraryChange = 'pin' | 'archive' | 'delete' | { title: string };
interface LibraryProps {
  chats: Chat[];
  activeId?: string | undefined;
  timezone: string;
  pending: boolean;
  message: string;
  reload: () => void;
  open: (chat?: Chat) => void;
  change: (chat: Chat, edit: LibraryChange) => void;
}

function exportChat(chat: Chat) {
  const url = URL.createObjectURL(
    new Blob([chat.title + '\n' + chat.updated + '\n\n' + plain(chat.turns)], {
      type: 'text/plain;charset=utf-8',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Seri-AI-' + chat.updated.slice(0, 10) + '.txt';
  a.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 3000);
}

export function ChatLibrary({
  chats,
  activeId,
  timezone,
  pending,
  message,
  reload,
  open,
  change,
}: LibraryProps) {
  const [visible, setVisible] = useState(false);
  const [archive, showArchive] = useState(false);
  const [term, search] = useState('');
  const [item, choose] = useState('');
  const [mode, setMode] = useState<'menu' | 'rename' | 'delete'>('menu');
  const [name, rename] = useState('');
  const byDate = useMemo(
    () => groups(chats, timezone, term, archive),
    [chats, timezone, term, archive],
  );
  const show = (value: boolean) => {
    setVisible(value);
    search('');
    choose('');
    showArchive(false);
    if (value) reload();
  };
  const resume = (chat?: Chat) => {
    show(false);
    open(chat);
  };
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return (
    <div className={styles.library} aria-label="Seri AI conversations" role="region">
      <div className={styles.bar}>
        <button
          type="button"
          aria-expanded={visible}
          onClick={() => {
            show(!visible);
          }}
        >
          <History size={15} />
          History
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            resume();
          }}
        >
          <Plus size={15} />
          New chat
        </button>
      </div>
      {message && <small role="status">{message}</small>}
      {visible && (
        <div
          className={styles.drawer}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              show(false);
            }
          }}
        >
          <label className={styles.find}>
            <Search size={15} />
            <input
              type="search"
              placeholder="Search all chats"
              aria-label="Search all chats"
              value={term}
              onChange={(e) => {
                search(e.target.value);
                choose('');
              }}
            />
          </label>
          <div className={styles.bar}>
            <button
              type="button"
              aria-pressed={!archive}
              onClick={() => {
                showArchive(false);
                choose('');
              }}
            >
              Chats
            </button>
            <button
              type="button"
              aria-pressed={archive}
              onClick={() => {
                showArchive(true);
                choose('');
              }}
            >
              Archived
            </button>
          </div>
          <div className={styles.list} aria-busy={pending}>
            {!byDate.length && (
              <p>
                {pending
                  ? 'Loading…'
                  : term
                    ? 'No matching chats'
                    : archive
                      ? 'No archived chats'
                      : 'No conversations yet'}
              </p>
            )}
            {byDate.map(({ group, rows }) => (
              <div key={group}>
                <strong>{group}</strong>
                {rows.map((chat) => {
                  const chosen = chat.id === item;
                  const act = (action: LibraryChange) => {
                    choose('');
                    change(chat, action);
                  };
                  return (
                    <div key={chat.id} className={styles.entry}>
                      <div className={styles.bar}>
                        <button
                          type="button"
                          className={styles.name}
                          aria-current={activeId === chat.id ? 'true' : undefined}
                          disabled={pending}
                          onClick={() => {
                            resume(chat);
                          }}
                        >
                          <span>{chat.title}</span>
                          <small>
                            {day.format(new Date(chat.updated))} · {chat.turns.length}{' '}
                            {chat.turns.length === 1 ? 'reply' : 'replies'}
                          </small>
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          aria-label={'Manage ' + chat.title}
                          aria-expanded={chosen}
                          onClick={() => {
                            choose(chosen ? '' : chat.id);
                            setMode('menu');
                            rename(chat.title);
                          }}
                        >
                          <MoreHorizontal size={17} />
                        </button>
                      </div>
                      {chosen && (
                        <div className={styles.menu}>
                          {mode === 'menu' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setMode('rename');
                                }}
                              >
                                <Pencil size={13} />
                                Rename
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  act('pin');
                                }}
                              >
                                {chat.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                                {chat.pinned ? 'Unpin' : 'Pin'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  act('archive');
                                }}
                              >
                                {archive ? <Undo2 size={13} /> : <Archive size={13} />}
                                {archive ? 'Restore' : 'Archive'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  exportChat(chat);
                                }}
                              >
                                <Download size={13} />
                                Export
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMode('delete');
                                }}
                              >
                                <Trash2 size={13} />
                                Delete
                              </button>
                            </>
                          ) : (
                            <>
                              {mode === 'delete' ? (
                                <span>Delete this conversation and all its replies?</span>
                              ) : (
                                <input
                                  aria-label="Conversation title"
                                  maxLength={72}
                                  value={name}
                                  onChange={(e) => {
                                    rename(e.target.value);
                                  }}
                                />
                              )}
                              <button
                                type="button"
                                disabled={pending || (mode === 'rename' && !normalizeTitle(name))}
                                onClick={() => {
                                  act(
                                    mode === 'delete' ? 'delete' : { title: normalizeTitle(name) },
                                  );
                                }}
                              >
                                <Check size={13} />
                                {mode === 'delete' ? 'Confirm delete' : 'Save title'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  choose('');
                                }}
                              >
                                <X size={13} />
                                Cancel
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
