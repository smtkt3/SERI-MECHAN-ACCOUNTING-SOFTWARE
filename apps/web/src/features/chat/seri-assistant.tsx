'use client';
import { useReadingView } from '../../shared/assistant-frame';
import { diagnose } from '../../shared/page-diagnosis';
import { conversational } from '../../shared/question-context';
import { ChatLibrary } from '../../shared/chat-library';
import { useChatLibrary } from '../../shared/use-chat-library';
import { SessionAnswers, school } from '../../shared/assistant-corrections';
import { Teach } from '../../shared/assistant-profile';
import { allowsSection, exceptionSummarySchema } from '@erp/contracts';
import { actionAnswer, actionIntent } from '../workspace/action-insights';
import { TaskFromChat } from './task-from-chat';
import { taskDraft, prepared } from './assistant-actions';
import { Bubble, Dictate, Thread, pushTurn, type Exchange } from '../../shared/seri-actions';
import { commercial, analyse, canRefundReport } from './commercial-review';
import { pairedAsk, compareDays } from './paired-sales';
import { AssistantMessage } from '../../shared/assistant-message';
import { AnswerTools } from '../../shared/answer-tools';
import { SuggestionWindow, withinWindow } from '../../shared/suggestion-window';
import { IntentCache } from '../../shared/intent-cache';
import { dailyAsk, prioritiesFor } from './daily-review';
import { reviewIntent, reviewReceipts } from './finance-review';
import { rankQuestion, breakdown, canRank } from './sales-breakdown';
import { myPrompts, Prompts } from '../../shared/assistant-profile';
import { compareCollections } from './report-catalogue';
import { cashIntent, cashReport, paymentSplit, tenderAllowed, directAllowed } from './intelligence';
import { workspaceHelp, relatedHelp, type Guide } from './workspace-help';
import { continuity, eraseIntent } from '../../shared/turn-context';
import { dialogue, windows } from '../../shared/dialogue';
import { needsModel, modelWindow } from '../../shared/quick-reports';
import { interpret, inferenceSchema, topicFor } from '../../shared/seri-conversation';
import { useControls, AssistantControls } from '../../shared/assistant-controls';
import { ActivityChart } from '../../shared/activity-chart';
import { BriefOptions, type Briefing } from '../../shared/daily-brief';
import { useState, useRef, useEffect } from 'react';
import { Sparkles, ArrowUpRight, Send } from 'lucide-react';
import { businessQuery, maySeeEarnings, earnings } from './business-insights';
import type { LedgerManagementReport, TrialBalanceReport } from '@erp/contracts';
import { companyPath, ledgerPath } from '@/entities/workspace';
import { useCompany } from '@/entities/company-session';
import { localDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { erp } from '@/shared/api';
import { classify, followUp, safeText } from '../../shared/seri-model';
import { financeQuery, financialOverview } from './financial-overview';
import { parseAsk, mayAsk, respond, investigateSales } from './seri-insights';
import type { SeriAiChannel } from './channel';

type Answer = Awaited<ReturnType<SeriAiChannel['exchange']>>;
export function SeriAssistant({
  close,
  log,
  storeLog,
  schedule,
  guides,
  current,
}: {
  close: () => void;
  log: Exchange[];
  storeLog: (items: Exchange[]) => void;
  schedule: Briefing;
  guides: Guide[];
  current: string;
}) {
  const { generation, scope, caps, company, timezone, profile } = useCompany();
  const ctl = useControls(
    ['seri-local-v1', profile.id, scope.tenantId, scope.companyId, scope.viewBranch ?? 'home'].join(
      '/',
    ),
  );
  const [reply, showReply] = useState<Answer>();
  const [prompt, echo] = useState('');
  const [trail, remember] = useState<string[]>([]);
  const [proposal, suggest] = useState('');
  const [task, prepare] = useState<{ title: string; date: string }>();
  const [editing, edit] = useState(false);
  const [question, change] = useState('');
  const [preview, display] = useState(false);
  const [progress, stage] = useState('');
  const [lastReport, selected] = useState('');
  const composer = useRef<HTMLInputElement>(null);
  const [busy, pending] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const [notices, notice] = useState<string[]>([]);
  const [check, refresh] = useState(0);
  const { tenantId, companyId, viewBranch } = scope;
  const permitted = mayAsk(caps);
  const cashAllowed =
    !caps.sectionAccess || caps.sectionAccess.privateFields.includes('bankBalance');
  const calendar = guides.find((link) => link.path === '/calendar');
  const { id, baseCurrency } = company;
  useEffect(() => {
    if (!permitted || !ctl.alerts) return;
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      void financialOverview(
        'Financial overview',
        localDay(timezone),
        { id, baseCurrency },
        (params, signal) =>
          erp<unknown>(
            generation,
            'travel/ticketing/reports/dashboard',
            { tenantId, companyId, viewBranch },
            params,
            { signal },
          ),
        ac.signal,
      )
        .then((x) => {
          if (!ac.signal.aborted) notice(x.alerts);
        })
        .catch(() => {
          if (!ac.signal.aborted) notice(['Alerts unavailable. Check report access.']);
        });
    }, 500);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [
    permitted,
    ctl.alerts,
    id,
    baseCurrency,
    tenantId,
    companyId,
    viewBranch,
    generation,
    timezone,
    check,
  ]);
  const reading = useReadingView();
  const viewport = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = viewport.current;
    const result = output.current;
    if (panel && !reply && log.length && !busy) panel.scrollTop = panel.scrollHeight;
    if (reply && panel && result) {
      panel.scrollTop +=
        result.getBoundingClientRect().top - panel.getBoundingClientRect().top - 85;
    }
  }, [reply, log.length, busy]);
  const channel: SeriAiChannel = {
    kind: 'seri-ai',
    async exchange(command, signal) {
      if (!mayAsk(caps)) throw Error('Unavailable');
      if (command.question === 'Daily comparison' || command.question === 'Yesterday vs prior day')
        return compareDays(
          localDay(timezone),
          command.question !== 'Daily comparison',
          company,
          (params, abort) =>
            erp<unknown>(generation, 'travel/ticketing/reports/dashboard', scope, params, {
              signal: abort,
            }),
          signal,
        );
      const directReport = cashIntent(command.question);
      if (directReport) {
        const split = directReport.startsWith('Payment') || directReport === 'Compare collections';
        if ((split && !tenderAllowed(caps)) || (!split && !directAllowed(caps)))
          return {
            answer:
              'This report is outside your current permissions. Check with your workspace administrator.',
            sources: [],
          };
        const fetchPage = (path: string, params: Record<string, string>) =>
          erp<unknown>(generation, 'travel/ticketing/' + path, scope, params, { signal });
        if (directReport === 'Compare collections')
          return compareCollections(localDay(timezone), baseCurrency, fetchPage);
        return split
          ? paymentSplit(directReport, localDay(timezone), baseCurrency, fetchPage)
          : cashReport(directReport, localDay(timezone), baseCurrency, (params) =>
              fetchPage('cash-customers', params),
            );
      }
      const rank = rankQuestion(command.question);
      const review = windows.find((period) => command.question === 'Receipt review ' + period);
      const metric = commercial(command.question);
      if (rank || review || metric) {
        if (metric?.kind !== 'Refund trends' && !canRank(caps))
          throw Error('Receipt access required');
        const reviewer =
          caps.permissions.includes('travel.ticketing.supervise_sales') ||
          caps.permissions.includes('travel.ticketing.approve');
        const loadReceipts = async (filters: Record<string, string>) => {
          if (signal.aborted) throw Error('Stopped');
          stage('Checking posted receipts · page ' + (filters.page ?? '1') + '…');
          return erp<unknown>(
            generation,
            'travel/ticketing/sales-register',
            scope,
            {},
            {
              method: 'POST',
              body: { ...filters, ...(!reviewer ? { preparer: 'me' } : {}) },
              signal,
            },
          );
        };
        const canCost =
          caps.permissions.includes('travel.ticketing.cost') &&
          (!caps.sectionAccess ||
            (caps.sectionAccess.privateFields.includes('cost') &&
              caps.sectionAccess.privateFields.includes('margin')));
        if (metric) {
          if (metric.kind === 'Refund trends' && !canRefundReport(caps))
            return { answer: 'Refund reports are unavailable for your current role.', sources: [] };
          return analyse(
            metric,
            localDay(timezone),
            company.baseCurrency,
            canCost,
            loadReceipts,
            (params) =>
              erp<unknown>(
                generation,
                'travel/ticketing/refunds/search',
                scope,
                {},
                { method: 'POST', body: params, signal },
              ),
            !reviewer,
          );
        }
        if (!rank && review)
          return reviewReceipts(
            review,
            localDay(timezone),
            company.baseCurrency,
            canCost,
            loadReceipts,
          );
        if (!rank) throw Error('Unrecognized breakdown');
        return breakdown(rank, localDay(timezone), company.baseCurrency, canCost, loadReceipts, {
          company: company.id,
          ...(caps.branchView ? { view: caps.branchView } : {}),
          load: (id, day) =>
            erp<unknown>(
              generation,
              'travel/ticketing/reports/dashboard',
              { ...scope, viewBranch: id },
              { from: day.slice(0, 8) + '01', to: day, asOf: day },
              { signal },
            ),
        });
      }
      const business = businessQuery(command.question);
      if (business) {
        if (!maySeeEarnings(caps)) throw Error('Ledger access required');
        return earnings(business, localDay(timezone), company.baseCurrency, async (dates) => {
          const [income, control] = await Promise.all([
            erp<LedgerManagementReport>(
              generation,
              ledgerPath + '/management',
              scope,
              { ...dates, view: 'profit-loss', limit: '1' },
              { signal },
            ),
            erp<TrialBalanceReport>(
              generation,
              ledgerPath + '/trial-balance',
              scope,
              { ...dates, grouped: 'true', limit: '25' },
              { signal },
            ),
          ]);
          return { income, control };
        });
      }
      return respond(
        command.question,
        localDay(timezone),
        {
          ...company,
          cash: !caps.sectionAccess || caps.sectionAccess.privateFields.includes('bankBalance'),
        },
        (params, abort) =>
          erp<unknown>(generation, 'travel/ticketing/reports/dashboard', scope, params, {
            signal: abort,
          }),
        signal,
      );
    },
  };
  useEffect(() => () => active.current?.abort(), []);
  const [choices, offer] = useState<string[]>([]);
  const [engine, label] = useState('');
  const [prior, context] = useState<string | undefined>(() =>
    ctl.recent ? [...log].reverse().find((x) => x.report)?.report : undefined,
  );
  const [conversation, recordTurns] = useState<{ question: string; answer: string }[]>([]);
  const [learned] = useState(() => new SessionAnswers());
  const [availability] = useState(() => new SuggestionWindow());
  const [topics] = useState(() => new IntentCache());
  const library = useChatLibrary(
    ctl.recent,
    timezone,
    log.at(-1),
    (cmd) => erp<unknown>(generation, 'local/history', scope, {}, { method: 'POST', body: cmd }),
    (turns) => {
      active.current?.abort();
      pending(false);
      forget();
      showReply(undefined);
      change('');
      suggest('');
      selected('');
      storeLog(turns);
      const reports = turns.flatMap((t) => (t.report ? [t.report] : [])).reverse();
      context(reports[0]);
      remember([...new Set(reports)].slice(0, 8));
    },
  );
  function forget(): void {
    library.clear();
    learned.clear();
    prepare(undefined);
    edit(false);
    topics.clear();
    storeLog([]);
    echo('');
    offer([]);
    remember([]);
    context(undefined);
    recordTurns([]);
    label('');
  }
  async function ask(text: string, typed = false) {
    if (!permitted || !text.trim() || busy) return;
    ctl.used();
    const original = text.trim();
    prepare(undefined);
    const learnedReport = typed && ctl.recent ? learned.get(original) : undefined;
    const raw =
      learnedReport ??
      prepared(original) ??
      (typed ? conversational(original, ctl.recent ? prior : undefined) : original);
    echo(original);
    let resolved: string | undefined;
    function set(value?: Answer) {
      showReply(value);
      if (value && ctl.recent && !eraseIntent(raw)) {
        const exchange = {
          question: original,
          answer: value.answer,
          ...(value.sources.length && resolved ? { report: resolved } : {}),
        };
        storeLog(pushTurn(log, exchange));
        library.append(exchange);
      }
    }
    offer([]);
    active.current?.abort();
    const ac = new AbortController();
    active.current = ac;
    selected('');
    stage('Checking reports…');
    pending(true);
    suggest('');
    label(learnedReport ? 'Using your session shortcut' : '');
    display(false);
    set(undefined);
    change('');
    try {
      const last = ctl.recent ? prior : undefined;
      const diagnosis = diagnose(original);
      if (diagnosis) {
        set({ answer: diagnosis, sources: [] });
        return;
      }
      if (typed && eraseIntent(raw)) {
        forget();
        set({ answer: 'Conversation cleared.', sources: [] });
        return;
      }
      if (
        /^(?:please )?(?:delete|remove|cancel|approve|post|reverse|change|edit|update|transfer|send)\b/i.test(
          raw,
        )
      ) {
        set({
          answer:
            'I cannot change records or send messages. Only posted ticket sales are included in sales totals. Ask “How do I edit a receipt?” for the steps.',
          sources: [],
        });
        return;
      }
      if (
        /^(?:what can (?:you|i) (?:do|ask)|which reports|what do you know|help me|show (?:all )?features|how to use (?:this app|seri ai))\??$/i.test(
          raw,
        )
      ) {
        const groups = [...new Set(guides.map((g) => g.group).filter(Boolean))];
        set({
          answer: [
            'Ask how to use any section in your menu, find a page, check a figure or prepare a task.',
            groups.join(' · '),
            'Try “How do I create a receipt?” or “Compare today vs yesterday”.',
          ].join('\n'),
          sources: [],
        });
        offer([
          'Explain this page',
          'Daily priorities',
          ...(directAllowed(caps) ? ['Cash sales today'] : []),
        ]);
        return;
      }
      if (
        /^(?:why|where|which|what does|how do|how can|how to|explain|can you help|guide me|teach me|i need help|i want to|i am trying|i cannot|i cant|unable to)\b/i.test(
          raw,
        ) &&
        /\b(?:fix|use|edit|add|reset|save|setup|set up|open|enable|access|permission|posting|print|login|pending|missing|problem|error|find|create|configure|assign|work|invoice|voucher|page|section)\b/i.test(
          raw,
        )
      ) {
        const help = relatedHelp(raw, guides);
        if (help) {
          set(help);
          return;
        }
      }
      const draft = taskDraft(original, localDay(timezone));
      if (draft) {
        if (
          !calendar ||
          caps.roles.includes('external_auditor') ||
          !allowsSection(caps.sectionAccess, '/calendar', 'create')
        ) {
          set({ answer: 'Calendar task creation is unavailable for this account.', sources: [] });
          return;
        }
        if (draft.missing) {
          set({
            answer:
              'Include one day and a title, such as “Remind me to review sales tomorrow”. Choose a time in Calendar.',
            sources: [],
          });
          return;
        }
        prepare(draft);
        set({
          answer: [
            'Task draft · ' + draft.date,
            draft.title,
            'Review the date, assignee and reminder options. Nothing has been saved.',
          ].join('\n'),
          sources: [],
        });
        return;
      }
      if (
        /\b(action centre|exception inbox|urgent issues|overdue tasks|recurring issues|exception summary|open exceptions|my exceptions)\b/i.test(
          original,
        ) &&
        caps.permissions.includes('operations.exceptions.read') &&
        allowsSection(caps.sectionAccess, '/exceptions') &&
        !caps.branchView?.id &&
        !caps.sectionAccess?.branchIds
      ) {
        const summary = exceptionSummarySchema.parse(
          await erp<unknown>(
            generation,
            'operations/exceptions/summary',
            scope,
            {},
            { signal: ac.signal },
          ),
        );
        if (!ac.signal.aborted) set(actionAnswer(summary, actionIntent(original)));
        return;
      }
      if (raw === 'Management summary') {
        const result = await channel.exchange(
          { channel: 'seri-ai', question: 'Daily briefing' },
          ac.signal,
        );
        if (!ac.signal.aborted)
          set({ ...result, answer: 'Management summary · Draft only\n' + result.answer });
        return;
      }
      const guide = workspaceHelp(raw, guides, current);
      if (guide) {
        set(guide);
        return;
      }
      if (dailyAsk(raw)) {
        const result = await financialOverview(
          'Financial overview',
          localDay(timezone),
          { id, baseCurrency, cash: cashAllowed },
          (params, signal) =>
            erp<unknown>(generation, 'travel/ticketing/reports/dashboard', scope, params, {
              signal,
            }),
          ac.signal,
        );
        if (ac.signal.aborted) return;
        if (ctl.alerts) notice(result.alerts);
        offer([
          ...new Set([
            ...prioritiesFor(result.alerts, cashAllowed, canRank(caps)),
            ...(canRank(caps) && canRefundReport(caps) ? ['Refund trends'] : []),
            ...(maySeeEarnings(caps) ? ['Rising expenses'] : []),
          ]),
        ]);
        set({
          answer: [
            'Daily priorities · ' + localDay(timezone),
            ...(result.alerts.length
              ? result.alerts
              : [
                  'No overdue or due-today alerts in the ticket dashboard. Review the sales outlook.',
                ]),
          ].join('\n'),
          sources: [
            ...result.sources,
            ...(calendar ? [{ report: calendar.path, label: 'Plan a follow-up in Calendar' }] : []),
          ],
        });
        return;
      }
      const cash = cashIntent(raw, last);
      if (cash) {
        resolved = cash;
        if (cash.startsWith('Cash sales') && tenderAllowed(caps))
          offer(['Payment split ' + cash.slice('Cash sales '.length)]);
        if (cash.startsWith('Payment split') && tenderAllowed(caps)) offer(['Compare collections']);
        const result = await channel.exchange({ channel: 'seri-ai', question: cash }, ac.signal);
        if (!ac.signal.aborted) {
          set(result);
          if (result.sources.length) {
            selected(cash);
            if (ctl.recent) {
              context(cash);
              remember((items) => [cash, ...items.filter((x) => x !== cash)].slice(0, 8));
              recordTurns((items) =>
                [...items, { question: cash, answer: result.answer }].slice(-8),
              );
            }
          }
        }
        return;
      }
      const metric = commercial(raw);
      const pair = pairedAsk(raw, last);
      const review = reviewIntent(raw);
      const previous = typed && ctl.recent ? continuity(raw, trail) : {};
      const rank = rankQuestion(previous.report ?? raw, last);
      const plan = previous.report || previous.message ? previous : typed ? dialogue(raw) : {};
      if (!metric && !pair && !rank && !review && plan.message) {
        offer(plan.options ?? []);
        set({ answer: plan.message, sources: [] });
        return;
      }
      const day = localDay(timezone);
      const direct =
        raw === 'Daily briefing' || (safeText(raw) && (parseAsk(raw, day) ?? financeQuery(raw)));
      const business = businessQuery(raw, last);
      const follow = ctl.model ? followUp(raw, last) : undefined;
      const input =
        typed && ctl.model
          ? needsModel(
              raw,
              [
                metric,
                pair,
                rank,
                review,
                business,
                direct,
                plan.report,
                follow,
                previous.report,
                investigateSales(raw, last),
              ].some(Boolean),
              topicFor(last),
            )
          : undefined;
      let candidate: string | undefined;
      const cached = input && ctl.recent ? topics.get(input) : undefined;
      const recognised = input && interpret(input, 'unclear');
      if (recognised) {
        candidate = recognised;
      } else if (input && cached) {
        label('Qwen3 1.7B · local · cached topic');
        candidate = interpret(input, cached);
      } else if (input && availability.ready()) {
        stage('Reading your question locally…');
        const deadline = modelWindow(ac.signal);
        const response = await withinWindow(
          deadline,
          erp<{ result: unknown }>(
            generation,
            'local/seri',
            scope,
            {},
            { method: 'POST', body: input, signal: deadline },
          ),
        );
        if (ac.signal.aborted) return;
        const model = inferenceSchema.safeParse(response?.result);
        if (model.success) availability.succeeded();
        else if (deadline.aborted) availability.cold();
        else availability.failed();
        label(
          model.success
            ? 'Qwen3 1.7B · local · ' + String(model.data.ms) + ' ms'
            : deadline.aborted
              ? 'Local report rules · Qwen warming up'
              : 'Local report rules · Qwen unavailable',
        );
        if (ctl.recent && model.success) topics.save(input, model.data.topic);
        candidate = interpret(input, model.success ? model.data.topic : 'unclear');
      }
      const report =
        metric?.title ??
        pair ??
        review ??
        (rank
          ? 'Top ' + rank.field + ' ' + rank.period
          : (previous.report ??
            business ??
            investigateSales(raw, last) ??
            (direct ? raw : (plan.report ?? follow))));
      if (!report) {
        const hint = ctl.model ? (candidate ?? classify(raw)) : undefined;
        if (hint === 'help') {
          set({
            answer:
              'Hello! I can check posted ticket sales, customer counts, balances and trends. Try “Tickets today”, then “What about yesterday?”',
            sources: [],
          });
          return;
        }
        const section = relatedHelp(raw, guides);
        if (!hint && section && !/^(?:delete|post|save|approve|send|remove)\b/i.test(raw)) {
          set(section);
          return;
        }
        if (!hint && ctl.recent && learned.missed(original) > 1)
          label('Try Teach this question to choose a report for this wording.');
        if (!hint)
          offer([
            'Explain this page',
            'Tickets today',
            ...(directAllowed(caps) ? ['Cash sales today'] : []),
          ]);
        suggest(hint ?? '');
        set({
          answer: hint
            ? 'Did you mean this report?'
            : 'Which page or figure do you mean? Try a section name, a task or a report and date. I can explain the steps or check a report. I cannot change or delete tickets.',
          sources: [],
        });
        return;
      }
      stage('Checking reports…');
      resolved = report;
      const next = await channel.exchange({ channel: 'seri-ai', question: report }, ac.signal);
      if (ac.signal.aborted) return;
      if (ctl.recent && next.sources.length && report !== 'Daily briefing') {
        context(report);
        remember((prev) => [report, ...prev.filter((x) => x !== report)].slice(0, 8));
        recordTurns((items) => [...items, { question: report, answer: next.answer }].slice(-8));
      }
      if (next.sources.length) selected(report);
      set(next);
      if (report === 'Daily briefing' && next.sources.length) {
        display(true);
        schedule.mark();
      }
    } catch {
      if (!ac.signal.aborted)
        set({
          answer: 'Could not verify this report. Check your access and try again.',
          sources: [],
        });
    } finally {
      if (!ac.signal.aborted) pending(false);
    }
  }
  if (
    editing &&
    task &&
    calendar &&
    allowsSection(caps.sectionAccess, '/calendar', 'create') &&
    !caps.roles.includes('external_auditor')
  )
    return (
      <TaskFromChat
        message={{ text: task.title }}
        initialDate={task.date}
        close={() => {
          edit(false);
          prepare(undefined);
          showReply(undefined);
          echo('');
        }}
      />
    );
  return (
    <section
      aria-label="Seri AI"
      className="sc-assistant"
      data-reading={reading.wide}
      onKeyDown={reading.escape}
    >
      <div className="sc-library">
        {ctl.recent && permitted ? (
          <ChatLibrary {...library.props} pending={busy || library.props.pending} />
        ) : (
          <strong>Session only</strong>
        )}
        {reading.button}
      </div>
      <div className="sc-scroll" ref={viewport}>
        <h3>
          <Sparkles size={16} /> Local report assistant
        </h3>
        <p>
          Posted ticket sales before refunds · {company.baseCurrency} · {timezone}
        </p>
        <Prompts
          shortcut={permitted ? library.shortcut : undefined}
          items={myPrompts({
            roles: caps.roles,
            branch: !!viewBranch,
            rank: canRank(caps),
            ledger: maySeeEarnings(caps),
            direct: directAllowed(caps),
            cash: cashAllowed,
          })}
          busy={busy}
          run={(s) => void ask(s)}
        />
        {permitted && ctl.alerts && notices.length > 0 && (
          <details className="sc-attention">
            <summary>Needs attention · {notices.length}</summary>
            <ul>
              {notices.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                notice([]);
                refresh((n) => n + 1);
              }}
            >
              Recheck
            </button>
            <button type="button" disabled={busy} onClick={() => void ask('Daily priorities')}>
              Review next steps
            </button>
          </details>
        )}
        <div className="sc-prompts">
          {[
            'Tickets today',
            'Customers today',
            'Sales this month',
            'Compare with last month',
            'Sales forecast',
            'Financial overview',
            'Sales investigation',
            'Daily priorities',
            ...(!caps.sectionAccess || caps.sectionAccess.privateFields.includes('bankBalance')
              ? ['Cash coverage']
              : []),

            'Explain this page',
            'Check this form',
            ...(maySeeEarnings(caps) ? ['Profit and expenses'] : []),
          ].map((q) => (
            <button key={q} type="button" disabled={busy} onClick={() => void ask(q)}>
              {q}
            </button>
          ))}
        </div>
        {canRank(caps) && (
          <details style={{ marginBlock: 8 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
              Rankings and receipt review
            </summary>
            <div className="sc-prompts">
              {[
                'Top agents',
                'Top routes',
                'Top airlines',
                'Top customers',
                'Top staff',
                'Repeat buyers',
                ...(caps.permissions.includes('travel.ticketing.cost') &&
                (!caps.sectionAccess ||
                  (caps.sectionAccess.privateFields.includes('cost') &&
                    caps.sectionAccess.privateFields.includes('margin')))
                  ? ['Route margins', 'Agent margins', 'Staff margins']
                  : []),
                ...(canRefundReport(caps) ? ['Refund trends'] : []),
                ...(caps.branchView ? ['Top branches'] : []),
                'Receipt review',
              ].map((q) => (
                <button key={q} type="button" disabled={busy} onClick={() => void ask(q)}>
                  {q}
                </button>
              ))}
            </div>
          </details>
        )}
        <div className="sc-brief">
          <button
            type="button"
            className="sc-primary"
            onClick={() => void ask('Daily briefing')}
            disabled={busy}
          >
            {schedule.due ? 'Read ' + schedule.due.slice(11) + ' briefing' : 'Preview briefing'}
          </button>
          <details>
            <summary>Daily schedule</summary>
            <BriefOptions schedule={schedule} />
          </details>
        </div>
        <AssistantControls
          value={ctl}
          clear={() => {
            active.current?.abort();
            pending(false);
            notice([]);
            forget();
            showReply(undefined);
            change('');
            suggest('');
            refresh((v) => v + 1);
          }}
        />
        {ctl.recent && trail.length > 0 && (
          <details>
            <summary>Recent reports · this session</summary>
            {conversation.map((item, index) => (
              <details key={index}>
                <summary>{item.question}</summary>
                <AssistantMessage text={item.answer} />
              </details>
            ))}
            <div className="sc-prompts">
              {trail.map((item) => (
                <button key={item} type="button" disabled={busy} onClick={() => void ask(item)}>
                  {item}
                </button>
              ))}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  forget();
                  change('');
                  showReply(undefined);
                  suggest('');
                }}
              >
                Clear
              </button>
            </div>
          </details>
        )}
        {ctl.recent && (
          <Thread
            past={reply && log.at(-1)?.question === prompt ? log.slice(0, -1) : log}
            latest={reply && log.at(-1)?.question === prompt ? log.at(-1) : undefined}
            clear={() => {
              active.current?.abort();
              pending(false);
              forget();
              showReply(undefined);
              change('');
              suggest('');
            }}
          />
        )}
        <div aria-live="polite">
          {prompt && <Bubble question={prompt} />}
          {busy && (
            <p>
              {progress}{' '}
              <button
                type="button"
                onClick={() => {
                  active.current?.abort();
                  pending(false);
                }}
              >
                Stop
              </button>
            </p>
          )}
          {reply && (
            <div className="sc-answer" ref={output}>
              {engine && (
                <small style={{ display: 'block', color: 'var(--muted)', marginBottom: 6 }}>
                  {engine}
                </small>
              )}
              {preview && (
                <header>
                  <small>EMAIL PREVIEW · LOCAL ONLY</small>
                  <strong>{company.legalName}</strong>
                  <span>Daily sales briefing · {localDay(timezone)}</span>
                </header>
              )}
              <AssistantMessage
                text={reply.answer}
                title={preview || /^(?:Top |Receipt review)/.test(lastReport) ? '' : lastReport}
              />
              {task && (
                <button
                  type="button"
                  className="sc-primary"
                  onClick={() => {
                    edit(true);
                  }}
                >
                  Review in Calendar
                </button>
              )}
              {choices.length > 0 && (
                <div className="sc-prompts">
                  {choices.map((c) => (
                    <button key={c} type="button" onClick={() => void ask(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
              {reply.sources.length > 0 &&
                ctl.recent &&
                !preview &&
                prior &&
                investigateSales('why', prior) &&
                prior !== 'Sales investigation' && (
                  <div>
                    <button type="button" onClick={() => void ask('Sales investigation')}>
                      What changed this month?
                    </button>
                  </div>
                )}
              {reply.bars && (
                <ActivityChart
                  title={reply.chartTitle ?? 'Daily gross sales'}
                  unit={company.baseCurrency}
                  bars={reply.bars}
                />
              )}
              {proposal && (
                <button type="button" onClick={() => void ask(proposal)}>
                  {proposal}
                </button>
              )}
              {reply.sources.map((link) => (
                <WorkspaceLink
                  key={link.report}
                  href={companyPath(company) + link.report}
                  onNavigate={close}
                >
                  {link.label}
                  <ArrowUpRight size={14} />
                </WorkspaceLink>
              ))}
              {ctl.recent && !preview && learned.eligible(prompt) && (
                <Teach
                  items={school.filter((x) =>
                    x.startsWith('Cash')
                      ? directAllowed(caps)
                      : x.startsWith('Payment')
                        ? tenderAllowed(caps)
                        : true,
                  )}
                  apply={(report) => {
                    if (learned.learn(prompt, report)) void ask(prompt, true);
                  }}
                />
              )}
              {lastReport && !preview && (
                <AnswerTools
                  key={lastReport}
                  report={lastReport}
                  ask={(s) => void ask(s)}
                  correct={() => {
                    topics.clear();
                    change(lastReport);
                    composer.current?.focus();
                    composer.current?.select();
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
      <div style={{ paddingInline: 12 }}>
        <Dictate
          write={(s) => {
            change(s.slice(0, 160));
            composer.current?.focus();
          }}
        />
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask(question, true);
        }}
      >
        <input
          type="text"
          ref={composer}
          aria-label="Ask Seri AI"
          placeholder="English, বাংলা or Bahasa Melayu"
          maxLength={160}
          value={question}
          onChange={(e) => {
            change(e.target.value);
          }}
        />
        <button
          type="submit"
          className="sc-primary"
          disabled={busy || !question.trim()}
          aria-label="Ask"
        >
          <Send size={15} />
        </button>
      </form>
    </section>
  );
}
