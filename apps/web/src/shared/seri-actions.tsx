'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { AssistantMessage } from './assistant-message';
import styles from './assistant-profile.module.css';
export interface Exchange {
  question: string;
  answer: string;
  report?: string;
}
export function transcript(items: Exchange[], text = '') {
  const q = text.trim().normalize('NFKC').toLowerCase();
  return items.filter(
    (i) => !q || (i.question + ' ' + i.answer).normalize('NFKC').toLowerCase().includes(q),
  );
}
export function pushTurn(items: Exchange[], item: Exchange) {
  return [...items, item].slice(-24);
}
export function plain(items: Exchange[]) {
  return items
    .map((i) => 'You\n' + i.question + '\n\nSeri AI\n' + i.answer)
    .join('\n\n────────────\n\n');
}
export function Bubble({ question }: { question: string }) {
  return (
    <div className={styles.question} data-seri-question="">
      <b>You</b>
      {question}
    </div>
  );
}
export function Thread({
  past,
  latest,
  clear,
}: {
  past: Exchange[];
  latest?: Exchange | undefined;
  clear: () => void;
}) {
  const [term, search] = useState(''),
    [status, set] = useState('');
  const selected = transcript(past, term);
  const all = latest ? [...past, latest] : past;
  if (!all.length) return null;
  function download() {
    const url = URL.createObjectURL(new Blob([plain(all)], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Seri-AI-session.txt';
    a.click();
    playFeedback('exported');
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 3000);
  }
  return (
    <div className={styles.thread}>
      <details
        onToggle={(e) => {
          if (!e.currentTarget.open) search('');
        }}
      >
        <summary>Conversation · {all.length}</summary>
        <div className={styles.tools}>
          <input
            type="search"
            aria-label="Find previous messages"
            placeholder="Find previous messages"
            value={term}
            onChange={(e) => {
              search(e.target.value);
            }}
          />
          <button
            type="button"
            onClick={() => {
              if (typeof navigator.clipboard !== 'undefined')
                void navigator.clipboard
                  .writeText(plain(all))
                  .then(() => {
                    set('Copied');
                  })
                  .catch(() => {
                    set('Copy unavailable');
                  });
              else set('Copy unavailable');
            }}
          >
            Copy chat
          </button>
          <button type="button" onClick={download}>
            Export TXT
          </button>
          <button
            type="button"
            onClick={() => {
              search('');
              clear();
            }}
          >
            Clear conversation
          </button>
        </div>
        <small>
          {status || 'Recent messages · Open History for older chats. Figures are snapshots.'}
        </small>
      </details>
      {term && !selected.length && <p>No earlier matches</p>}
      <div aria-label="Previous messages" data-seri-history="">
        {selected.map((x, i) => (
          <article key={String(i) + x.question}>
            <Bubble question={x.question} />
            <div className={styles.reply}>
              <b>Seri AI</b>
              <AssistantMessage text={x.answer} />
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
interface Speech {
  processLocally: boolean;
  lang: string;
  start: () => void;
  abort: () => void;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: () => void;
}
interface Factory {
  new (): Speech;
  available?: (opt: { langs: string[]; processLocally: true }) => Promise<string>;
}
export async function offline(factory: Factory | undefined, lang: string) {
  if (!factory?.available || !('processLocally' in factory.prototype)) return;
  if ((await factory.available({ langs: [lang], processLocally: true })) !== 'available') return;
  const rec = new factory();
  rec.processLocally = true;
  rec.lang = lang;
  return Reflect.get(rec, 'processLocally') ? rec : undefined;
}
export function Dictate({ write }: { write: (q: string) => void }) {
  const [message, set] = useState(''),
    [lang, choose] = useState('en-US');
  const active = useRef<Speech | undefined>(undefined);
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current++;
      active.current?.abort();
    },
    [],
  );
  async function toggle() {
    const id = ++attempt.current;
    if (active.current) {
      active.current.abort();
      active.current = undefined;
      set('');
      return;
    }
    try {
      const root = window as unknown as {
        SpeechRecognition?: Factory;
        webkitSpeechRecognition?: Factory;
      };
      const rec = await offline(root.SpeechRecognition ?? root.webkitSpeechRecognition, lang);
      if (attempt.current !== id) return;
      if (!rec) {
        set('Offline voice is unavailable for this language on this device. Type instead.');
        return;
      }
      rec.onresult = (e) => {
        const text = e.results[0]?.[0]?.transcript;
        if (text && id === attempt.current) write(text);
      };
      rec.onerror = () => {
        if (attempt.current === id) set('Unable to hear speech offline. Check microphone access.');
      };
      rec.onend = () => {
        if (attempt.current === id) {
          active.current = undefined;
          set((s) => (s === 'Listening…' ? '' : s));
        }
      };
      active.current = rec;
      set('Listening…');
      rec.start();
    } catch {
      if (attempt.current === id) {
        active.current = undefined;
        set('Offline voice unavailable. Type instead.');
      }
    }
  }
  return (
    <details
      className={styles.voice}
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          attempt.current++;
          active.current?.abort();
          active.current = undefined;
          set('');
        }
      }}
    >
      <summary>Offline voice</summary>
      <div className={styles.tools}>
        <select
          aria-label="Speech language"
          value={lang}
          onChange={(e) => {
            choose(e.target.value);
          }}
        >
          <option value="en-US">English</option>
          <option value="bn-BD">বাংলা</option>
          <option value="ms-MY">Bahasa Melayu</option>
        </select>
        <button type="button" onClick={() => void toggle()}>
          {message === 'Listening…' ? <MicOff size={14} /> : <Mic size={14} />}{' '}
          {message === 'Listening…' ? 'Stop listening' : 'Dictate'}
        </button>
      </div>
      <small>
        {message || 'Uses an installed offline language. Review the text before asking.'}
      </small>
    </details>
  );
}
