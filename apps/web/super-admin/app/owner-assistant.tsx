'use client';
import { useReadingView } from '../../src/shared/assistant-frame';
import { diagnose } from '../../src/shared/page-diagnosis';
import { conversational } from '../../src/shared/question-context';
import { ChatLibrary } from '../../src/shared/chat-library';
import { useChatLibrary } from '../../src/shared/use-chat-library';
import { SessionAnswers, ownerSchool } from '../../src/shared/assistant-corrections';
import { Teach } from '../../src/shared/assistant-profile';
import { prepared } from '../../src/features/chat/assistant-actions';
import { Bubble, Dictate, Thread, pushTurn, type Exchange } from '../../src/shared/seri-actions';
import { Prompts } from '../../src/shared/assistant-profile';
import { AssistantMessage } from '../../src/shared/assistant-message';
import { AnswerTools } from '../../src/shared/answer-tools';
import { SuggestionWindow } from '../../src/shared/suggestion-window';
import { IntentCache } from '../../src/shared/intent-cache';
import { continuity, eraseIntent } from '../../src/shared/turn-context';
import { dialogue } from '../../src/shared/dialogue';
import { AssistantControls, useControls } from '../../src/shared/assistant-controls';
import { classify, safeText } from '../../src/shared/seri-model';
import { useBriefing, BriefOptions } from '../../src/shared/daily-brief';
import { ActivityChart } from '../../src/shared/activity-chart';
import { parseFinancialDecimal } from '@erp/financial-math';
import { money } from './utils';
import { MailSchedules } from './mail-schedules';
import { needsModel, modelWindow } from '../../src/shared/quick-reports';
import { interpret, inferenceSchema, topicFor } from '../../src/shared/seri-conversation';
import { useState, useRef, useEffect } from 'react';
export function ownerHelp(text: string) {
  const q = text.trim().toLowerCase();
  if (/history|conversation|previous chat/.test(q))
    return 'Open History to search earlier conversations, resume a thread or restore an archived chat. Saved figures are snapshots.';
  if (/two.factor|mfa|authenticator/.test(q))
    return 'Review your sign-in and security settings. Use account recovery if locked out. Never share verification codes.';
  if (/backup|monitor|health/.test(q))
    return 'Check the console monitoring status and last successful check. A running service alone does not confirm a recovery test.';
  if (/admin|administrator|operator/.test(q))
    return 'Use the administrator list to invite an operator. Confirm their permissions and check the invitation status. Never share passwords in chat.';
  if (/business|subscriber|compani|workspace/.test(q))
    return 'Choose the business in the subscriber list. Check its status, plan, renewal date and payment history. Open a company workspace separately to see its accounts.';
  if (/forgot|reset|password/.test(q))
    return 'Use Forgot password on the sign-in page. Use the newest recovery email for your account.';
  if (/email|delivery|bounced/.test(q))
    return 'In Email Centre, open the message history to compare sent, delivered and failed events.';
  if (/support|ticket/.test(q))
    return 'Check the support queue for open requests. Passenger tickets are available only inside the business workspace.';
  if (/storage|limit/.test(q))
    return 'Review the subscriber’s storage usage against the plan allowance before changing a limit.';
  if (/payment|renewal|plan/.test(q))
    return 'Open the subscription, compare its term and renewal date, then check payment history before taking action.';
  return undefined;
}
export interface OwnerFigures {
  counts?: { name: string; count: number }[];
  near?: number;
  staff?: number;
  trial?: number;
  suspended?: number;
  expired?: number;
  months?: { month: string; created: number; collected?: string }[];
  total: number;
  active: number;
  expiring: number;
  unpaid: number;
  openTickets: number;
}
export function ownerAnswer(q: string, s: OwnerFigures) {
  if (/^(?:daily priorities|what should i (?:check|do|focus on)(?: today)?)\??$/i.test(q))
    return [
      ownerAlerts(s),
      s.near
        ? 'Check storage for ' + String(s.near) + ' businesses near their limits.'
        : 'Review recent subscription trends.',
    ].join('\n');
  if (/^(?:risk review|what needs attention|which issues need attention)\??$/i.test(q))
    return [
      ownerAlerts(s),
      s.near === undefined
        ? 'Storage usage unavailable.'
        : 'Businesses near storage limit · ' + String(s.near),
      s.expired === undefined
        ? 'Expired count unavailable.'
        : 'Expired subscriptions · ' + String(s.expired),
    ].join('\n');
  if (/^(?:help|explain this page|how do i (?:use|check) subscriptions)\??$/i.test(q))
    return 'Review active businesses and renewals in the overview, compare subscription collections under Payments, or open Support to check cases. Company ledgers stay separate.';
  if (/^(?:top plans|which plan is most popular|plan breakdown|plans)$/i.test(q)) {
    const rows = [...(s.counts ?? [])].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
    return rows.length
      ? 'Businesses by plan\n' +
          rows
            .slice(0, 6)
            .map((r) => r.name + ' · ' + String(r.count))
            .join('\n')
      : 'Plan breakdown unavailable.';
  }
  if (!safeText(q)) return;
  if (
    /^(?:what changed|subscription trends?|subscriber trends?|subscriptions this month|explain renewals|growth)$/i.test(
      q,
    )
  ) {
    const months = [...(s.months ?? [])]
      .filter((x) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(x.month))
      .sort((a, b) => b.month.localeCompare(a.month));
    const [now, before] = months;
    if (!now || !before) return 'Two monthly summaries are needed to compare subscriptions.';
    const month = new Date(now.month + '-01T00:00:00Z');
    month.setUTCMonth(month.getUTCMonth() - 1);
    if (month.toISOString().slice(0, 7) !== before.month)
      return 'Monthly summaries are incomplete.';
    const lines = [
      now.month + ' vs ' + before.month,
      'New businesses · ' + String(now.created) + ' vs ' + String(before.created),
    ];
    if (now.collected !== undefined && before.collected !== undefined) {
      const diff = parseFinancialDecimal(now.collected).minus(
        parseFinancialDecimal(before.collected),
      );
      lines.push(
        'Subscription collections · ' + money(now.collected) + ' vs ' + money(before.collected),
        'Change · ' + money(diff.toFixed(2)),
      );
    }
    return [
      ...lines,
      'Latest dashboard months. The latest month may be incomplete.',
      ownerAlerts(s),
    ].join('\n');
  }
  if (
    /^(?:subscriber overview|business health|subscription health|subscription overview)$/i.test(q)
  ) {
    const show = (n?: number) => (n === undefined ? 'Unavailable' : String(n));
    return [
      'Active · ' + show(s.active) + ' of ' + show(s.total),
      'Trial · ' + show(s.trial),
      'Expired · ' + show(s.expired),
      'Suspended · ' + show(s.suspended),
      'Unpaid · ' + show(s.unpaid),
      'Renewals due soon · ' + show(s.expiring),
    ].join('\n');
  }
  if (/sales|tickets sold|revenue|today|last|delete|send|update|ticket sales|টিকিট বিক্রি/i.test(q))
    return;
  if (/support|cases|সাপোর্ট/i.test(q))
    return 'Open console support tickets · ' + String(s.openTickets);
  if (/unpaid|payments?|বকেয়া/i.test(q))
    return 'Businesses with unpaid balances · ' + String(s.unpaid);
  if (/expir|renew|মেয়াদ/i.test(q)) return 'Renewals due soon · ' + String(s.expiring);
  if (/business|subscrib|active|কোম্পানি/i.test(q))
    return 'Active businesses · ' + String(s.active) + ' of ' + String(s.total);
  return undefined;
}
export function ownerAlerts(s: OwnerFigures) {
  return (
    [
      s.near ? 'Storage near limit (' + String(s.near) + ').' : '',
      s.expired ? 'Review expired subscriptions (' + String(s.expired) + ').' : '',
      s.expiring ? 'Review upcoming renewals (' + String(s.expiring) + ').' : '',
      s.unpaid ? 'Check unpaid subscriptions (' + String(s.unpaid) + ').' : '',
      s.openTickets ? 'Review the support queue (' + String(s.openTickets) + ').' : '',
    ]
      .filter(Boolean)
      .join(' ') || 'No renewal, payment or console support alerts.'
  );
}
export function OwnerAssistant({
  summary,
  refresh,
}: {
  summary: OwnerFigures;
  refresh: () => Promise<unknown>;
}) {
  const ctl = useControls('seri-local-v1/desktop-owner');
  const schedule = useBriefing('Asia/Kuala_Lumpur');
  const [state, set] = useState<'idle' | 'pending' | 'ready' | 'error'>('idle');
  async function preview() {
    set('pending');
    try {
      await refresh();
      set('ready');
      schedule.mark();
    } catch {
      set('error');
    }
  }
  const [q, change] = useState('');
  const reading = useReadingView();
  const composer = useRef<HTMLInputElement>(null);
  const [history, save] = useState<Exchange[]>([]);
  const [prompt, echo] = useState('');
  const [asked, ask] = useState('');
  const [recent, record] = useState<string[]>([]);
  const [engine, label] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const [learned] = useState(() => new SessionAnswers(true));
  const [availability] = useState(() => new SuggestionWindow());
  const [topics] = useState(() => new IntentCache());
  const library = useChatLibrary(
    ctl.recent,
    'Asia/Kuala_Lumpur',
    history.at(-1),
    async (command) => {
      const response = await fetch('/api/control', {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'x-platform-action': '1' },
        body: JSON.stringify({ action: 'localHistory', command }),
      });
      if (!response.ok) throw Error('History unavailable');
      return (await response.json()) as unknown;
    },
    (turns) => {
      reset();
      ask('');
      change('');
      save(turns);
      record(
        turns
          .flatMap((t) => (t.report ? [t.report] : []))
          .reverse()
          .slice(0, 8),
      );
    },
  );
  function reset(): void {
    library.clear();
    learned.clear();
    topics.clear();
    save([]);
    echo('');
    active.current?.abort();
    label('');
    record([]);
  }
  const query = async (text: string, typed = false) => {
    active.current?.abort();
    const ac = new AbortController();
    active.current = ac;
    const original = text;
    echo(text);
    const known = (typed && ctl.recent ? learned.get(text) : undefined) ?? prepared(text, true);
    text = known ?? (typed ? conversational(text, ctl.recent ? recent[0] : undefined, true) : text);
    const storeAnswer = (answer: string, report?: string) => {
      if (ctl.recent) {
        const turn = { question: original, answer, ...(report ? { report } : {}) };
        save(pushTurn(history, turn));
        library.append(turn);
      }
    };
    if (
      /^(?:why|what changed|how about last month|last month)\??$/i.test(text) &&
      ctl.recent &&
      recent.length > 0
    )
      text = 'Subscription trend';
    const diagnosis = diagnose(original);
    if (diagnosis) {
      storeAnswer(diagnosis);
      label(diagnosis);
      ask('');
      return;
    }
    if (typed && eraseIntent(text)) {
      reset();
      ask('');
      change('');
      label('Conversation cleared.');
      return;
    }
    if (typed && /^(?:where|how (?:can|do|to)|help|explain|why)/i.test(text)) {
      const tip = ownerHelp(text);
      if (tip) {
        storeAnswer(tip);
        label(tip);
        ask('');
        return;
      }
    }
    const previous = typed && ctl.recent ? continuity(text, recent, true) : {};
    const plan = known
      ? { report: known }
      : previous.report || previous.message
        ? previous
        : typed
          ? dialogue(text, true)
          : {};
    if (plan.message) {
      storeAnswer(plan.message);
      label(plan.message);
      ask('');
      return;
    }
    const turn =
      typed && ctl.model
        ? needsModel(text, !!plan.report, ctl.recent ? topicFor(recent[0], true) : undefined, true)
        : undefined;
    let suggestion: string | undefined;
    label('');
    ask('');
    const cached = turn && ctl.recent ? topics.get(turn, true) : undefined;
    const recognised = turn && interpret(turn, 'unclear', true);
    if (recognised) {
      suggestion = recognised;
    } else if (turn && cached) {
      label('Qwen3 1.7B · local · cached topic');
      suggestion = interpret(turn, cached, true);
    } else if (turn && availability.ready()) {
      label('Checking your question…');
      try {
        const response = await fetch('/api/control', {
          method: 'POST',
          cache: 'no-store',
          redirect: 'error',
          signal: modelWindow(ac.signal),
          headers: { 'Content-Type': 'application/json', 'x-platform-action': '1' },
          body: JSON.stringify({ action: 'localConversation', turn }),
        });
        const result = inferenceSchema.parse(
          ((await response.json()) as { result: unknown }).result,
        );
        if (ac.signal.aborted) return;
        if (ctl.recent) topics.save(turn, result.topic, true);
        label('Qwen3 1.7B · local · ' + String(result.ms) + ' ms');
        suggestion = interpret(turn, result.topic, true);
      } catch {
        if (ac.signal.aborted) return;
        availability.failed();
        label('Local overview · Qwen unavailable');
      }
    }
    ctl.used();
    const match =
      plan.report ??
      (ownerAnswer(text, summary)
        ? typed &&
          !/^(?:explain this page|subscription trend|growth|what changed|help|how do i (?:use|check) subscriptions)\??$/i.test(
            text,
          )
          ? 'Unsupported'
          : text
        : (suggestion ?? (ctl.model ? classify(text, true) : undefined)));
    if (ctl.recent && match && match !== 'Unsupported')
      record((items) => [match, ...items.filter((x) => x !== match)].slice(0, 8));
    storeAnswer(
      match === 'help'
        ? 'Hello! I can check your subscriptions, renewal dates, unpaid accounts and support queue.'
        : (ownerAnswer(match ?? 'Unsupported', summary) ??
            'Ask about active businesses, renewals, unpaid balances or console support.'),
      match && match !== 'Unsupported' ? match : undefined,
    );
    ask(match ?? 'Unsupported');
  };
  return (
    <details
      data-seri-panel=""
      data-reading={reading.wide}
      onKeyDown={reading.escape}
      className="card"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          reading.reset();
          reset();
          ask('');
          change('');
          set('idle');
        }
      }}
      style={{ marginBlock: 14, padding: 16 }}
    >
      <summary style={{ cursor: 'pointer', fontWeight: 650 }}>
        Seri AI · Subscriber overview{schedule.due ? ' · Briefing ready' : ''}
      </summary>
      <p>
        Read-only answers from this dashboard. Company accounts and private conversations stay
        separate.
      </p>
      <button type="button" onClick={() => void query('Check this form')}>
        Check this form
      </button>
      <div style={{ display: 'flex', gap: 8, alignItems: 'start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {ctl.recent && <ChatLibrary {...library.props} />}
        </div>
        {reading.button}
      </div>
      <Prompts
        shortcut={library.shortcut}
        items={['Subscription health', 'Unpaid', 'Risk review', 'Top plans']}
        run={(s) => void query(s)}
      />
      {ctl.alerts && <p>{ownerAlerts(summary)}</p>}
      {ctl.alerts && summary.unpaid + summary.expiring + summary.openTickets > 0 && (
        <details>
          <summary>Suggested next steps</summary>
          <ul>
            {summary.unpaid > 0 && (
              <li>Match payments against unpaid subscriptions before sending notices.</li>
            )}
            {summary.expiring > 0 && (
              <li>Review renewal dates and confirm which plans are continuing.</li>
            )}
            {summary.openTickets > 0 && <li>Check open cases and assign a responder.</li>}
          </ul>
        </details>
      )}
      <form
        style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          void query(q.trim(), true);
        }}
      >
        <input
          style={{ minWidth: 0, flex: '1 1 220px' }}
          ref={composer}
          aria-label="Ask about subscriptions"
          placeholder="How many businesses are active?"
          value={q}
          maxLength={140}
          onChange={(e) => {
            change(e.target.value);
          }}
        />
        <button type="submit" disabled={!q.trim()}>
          Ask
        </button>
        {[
          'Active businesses',
          'Renewals',
          'Unpaid',
          'Support',
          'Subscription health',
          'Subscription trend',
          'Daily priorities',
          'Risk review',
          'Top plans',
          'Explain this page',
        ].map((x) => (
          <button
            key={x}
            type="button"
            onClick={() => {
              change(x);
              void query(x);
            }}
          >
            {x}
          </button>
        ))}
      </form>
      {ctl.recent && recent.length > 0 && (
        <details>
          <summary>Recent questions</summary>
          {recent.map((t) => (
            <button
              type="button"
              key={t}
              onClick={() => {
                void query(t);
              }}
            >
              {t}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              reset();
              change('');
              ask('');
            }}
          >
            Clear
          </button>
        </details>
      )}
      <Dictate
        write={(s) => {
          change(s.slice(0, 140));
          composer.current?.focus();
        }}
      />
      {ctl.recent && (
        <Thread
          past={history.at(-1)?.question === prompt ? history.slice(0, -1) : history}
          latest={history.at(-1)?.question === prompt ? history.at(-1) : undefined}
          clear={() => {
            reset();
            ask('');
            change('');
          }}
        />
      )}
      {prompt && <Bubble question={prompt} />}
      {engine && <small role="status">{engine}</small>}
      {asked && (
        <div role="status" style={{ maxWidth: 560, marginTop: 10 }}>
          <AssistantMessage
            title={asked === 'help' || asked === 'Unsupported' ? '' : asked}
            text={
              asked === 'help'
                ? 'Hello! I can check your subscriptions, renewal dates, unpaid accounts and support queue.'
                : (ownerAnswer(asked, summary) ??
                  'Ask about active businesses, renewals, unpaid balances or console support.')
            }
          />
        </div>
      )}
      {ctl.recent && prompt && learned.eligible(prompt) && (
        <Teach
          items={ownerSchool}
          apply={(report) => {
            if (learned.learn(prompt, report)) void query(prompt, true);
          }}
        />
      )}
      {asked && asked !== 'Unsupported' && asked !== 'help' && (
        <AnswerTools
          key={asked}
          report={asked}
          owner
          ask={(s) => {
            change(s);
            void query(s);
          }}
          correct={() => {
            topics.clear();
            change(asked);
            composer.current?.focus();
            composer.current?.select();
          }}
        />
      )}
      {asked === 'Top plans' && summary.counts?.length ? (
        <ActivityChart
          title="Businesses by plan"
          unit="businesses"
          bars={[...summary.counts]
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
            .slice(0, 6)
            .map((plan) => ({
              label: plan.name,
              value: String(plan.count),
              count: plan.count,
              height: String((plan.count * 100) / Math.max(1, summary.total)) + '%',
            }))}
        />
      ) : null}
      <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: 'pointer' }}>Daily briefing and email preview</summary>
        <BriefOptions schedule={schedule} />
        <button type="button" disabled={state === 'pending'} onClick={() => void preview()}>
          {schedule.due ? 'Read briefing' : 'Preview briefing'}
        </button>
        {state === 'pending' && <p>Refreshing overview…</p>}
        {state === 'error' && <p role="alert">Unable to refresh the overview.</p>}
        {state === 'ready' && (
          <div
            role="status"
            style={{
              marginTop: 12,
              padding: 14,
              borderLeft: '3px solid #0d7967',
              background: '#eef9f6',
              color: '#123d3a',
            }}
          >
            <small>EMAIL PREVIEW · LOCAL ONLY</small>
            <h3>Daily subscriber briefing</h3>
            <AssistantMessage
              text={[
                'Active businesses · ' + String(summary.active) + ' of ' + String(summary.total),
                'Renewals · ' + String(summary.expiring),
                'Unpaid · ' + String(summary.unpaid),
                'Open support tickets · ' + String(summary.openTickets),
                ownerAlerts(summary),
              ].join('\n')}
            />
          </div>
        )}
      </details>
      {summary.months?.length ? (
        <ActivityChart
          title="New businesses by month"
          unit="businesses"
          bars={summary.months.map(({ month, created }) => ({
            label: month,
            value: String(created),
            count: created,
            height:
              String(
                (created * 100) / Math.max(1, ...(summary.months ?? []).map((m) => m.created)),
              ) + '%',
          }))}
        />
      ) : null}
      <AssistantControls
        value={ctl}
        clear={() => {
          reset();
          ask('');
          change('');
          set('idle');
        }}
      />
      <MailSchedules />
    </details>
  );
}
