'use client';
import { useEffect, useState, useRef } from 'react';
import { ArrowUpRight, Sparkles, Send, Activity, ChevronRight } from 'lucide-react';
import { type ExceptionSummary, type ExceptionRow } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import { actionTopics, turnFor, inferenceSchema } from '@/shared/seri-conversation';
import { settings } from '@/shared/assistant-controls';
import { mayAsk } from '../chat/seri-insights';
import {
  actionAnswer,
  actionIntent,
  briefingQuestions,
  limited,
  type Question,
} from './action-insights';
import { exceptionAmount, exceptionDate, exceptionStatus, label } from './exception-shared';
import './action-centre.css';

export function ActionBrief({
  summary: s,
  onSelect,
}: {
  summary: ExceptionSummary;
  onSelect: (params: URLSearchParams) => void;
}) {
  const { profile, caps, generation, scope } = useCompany();
  const [ask, setAsk] = useState(false);
  const [input, write] = useState('');
  const [intent, choose] = useState<Question>('urgent');
  const [processing, busy] = useState(false);
  const [local, used] = useState(false);
  const req = useRef<AbortController | null>(null);
  useEffect(() => () => req.current?.abort(), []);
  const reply = actionAnswer(s, intent);
  const first = s.briefing?.topics[0];
  const incomplete = limited(s);
  const scanned = s.detectors.some((d) => d.lastSuccessAt);
  const times = s.detectors
    .map((d) => d.lastSuccessAt)
    .filter((v): v is string => !!v)
    .sort();
  const primary = actionAnswer(s, 'urgent').sources[0];
  function filter(path: string) {
    onSelect(new URLSearchParams(path.split('?')[1]));
  }
  async function query(value: string) {
    const text = value.trim();
    if (!text) return;
    req.current?.abort();
    const controller = new AbortController();
    req.current = controller;
    write(text);
    used(false);
    busy(false);
    const direct = actionIntent(text);
    choose(direct);
    const valid = turnFor(text);
    if (
      !valid ||
      !mayAsk(caps) ||
      /\b(pay|assign|edit|resolve|cancel|approve|transfer|post|send|delete|close)\b/i.test(text)
    )
      return;
    try {
      const key = [
        'seri-local-v1',
        profile.id,
        scope.tenantId,
        scope.companyId,
        scope.viewBranch ?? 'home',
      ].join('/');
      if (!settings(localStorage.getItem(key)).model) return;
      busy(true);
      const result = await erp<{ result: unknown }>(
        generation,
        'local/seri',
        scope,
        {},
        {
          method: 'POST',
          body: { words: valid.words, previous: 'actionCentre' },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3200)]),
        },
      );
      if (controller.signal.aborted) return;
      const candidate = inferenceSchema.safeParse(result.result);
      const topic = actionTopics.find((t) => candidate.success && t === candidate.data.topic);
      if (topic && topic !== 'unclear' && (direct === 'unclear' || topic === direct)) {
        choose(topic);
        used(true);
      }
    } catch {
      /* Verified counts and local rules always work without inference. */
    } finally {
      if (!controller.signal.aborted) busy(false);
    }
  }
  return (
    <section className="ac-brief" aria-label="Seri AI briefing">
      <div className="ac-line">
        <span className="ac-symbol">
          <Sparkles size={20} />
        </span>
        <div className="ac-grow">
          <strong>Seri AI · Today’s briefing</strong>
          {s.briefing?.day && <small>{accountingDay(s.briefing.day)}</small>}
          <p>
            {s.open
              ? (s.critical ? String(s.critical) + ' urgent · ' : '') +
                String(s.overdue) +
                ' overdue · ' +
                String(s.awaitingVerification) +
                ' awaiting review' +
                (first ? ' · ' + first.label + ' (' + String(first.count) + ')' : '')
              : incomplete
                ? 'No open cases recorded. Check sources for the latest issues.'
                : 'No open issues across the sources checked.'}
          </p>
        </div>
        {primary && s.open > 0 && (
          <button
            type="button"
            className="text-link"
            onClick={() => {
              filter(primary.report);
            }}
          >
            {primary.label} <ChevronRight size={14} />
          </button>
        )}
        <Button
          variant="outline"
          aria-expanded={ask}
          onClick={() => {
            setAsk(!ask);
          }}
        >
          <Sparkles size={15} />
          {ask ? 'Close assistant' : 'Ask Seri AI'}
        </Button>
      </div>
      {ask && (
        <div className="ac-ask">
          <div className="actions">
            {briefingQuestions.map((q) => (
              <button className="ac-chip" key={q} type="button" onClick={() => void query(q)}>
                {q}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void query(input);
            }}
          >
            <input
              aria-label="Ask about open issues"
              placeholder="Ask about urgency, deadlines or affected amounts"
              maxLength={180}
              value={input}
              onChange={(e) => {
                write(e.target.value);
              }}
            />
            <Button type="submit" disabled={!input.trim()}>
              <Send size={14} /> Ask
            </Button>
          </form>
          <div role="status">
            <p>{reply.answer}</p>
            <div className="actions">
              {reply.sources.map((a) => (
                <button
                  key={a.report + a.label}
                  type="button"
                  className="text-link"
                  onClick={() => {
                    filter(a.report);
                  }}
                >
                  {a.label} <ArrowUpRight size={13} />
                </button>
              ))}
              <small>
                {processing
                  ? 'Checking question locally…'
                  : local
                    ? 'Local model · verified records'
                    : 'Verified records'}
              </small>
            </div>
          </div>
        </div>
      )}
      <div className="ac-health">
        <Activity size={13} />
        {incomplete
          ? scanned
            ? 'Some checks are incomplete'
            : 'No completed source check'
          : 'Sources checked'}
        {times[0] ? ' · ' + accountingDay(times[0].slice(0, 10)) : ''}
        {s.briefing?.email && <span>Daily email · {s.briefing.email}</span>}
      </div>
    </section>
  );
}

export function compactColumns(timezone: string, show: (row: ExceptionRow) => void) {
  const grouped = (r: ExceptionRow) => (r.groupCount ?? 1) > 1;
  return [
    {
      key: 'priority',
      label: 'Priority',
      render: (r: ExceptionRow) => (
        <span className={'ac-level ac-' + r.severity}>
          {r.severity === 'critical' ? 'Urgent' : label(r.severity)}
        </span>
      ),
    },
    {
      key: 'issue',
      label: 'Issue',
      render: (r: ExceptionRow) => (
        <button
          type="button"
          className="ac-issue"
          onClick={() => {
            show(r);
          }}
        >
          <strong>{r.title}</strong>
          <span>
            {grouped(r)
              ? String(r.groupCount) + ' related cases'
              : (r.sourceReference ?? r.reference)}{' '}
            · {exceptionStatus(r)}
            {!grouped(r) && (r.recurrence ?? 0) > 1 ? ' · Recurred' : ''}
          </span>
        </button>
      ),
    },
    {
      key: 'amount',
      label: 'Amount',
      amount: true,
      render: (r: ExceptionRow) => (
        <strong>
          {grouped(r)
            ? exceptionAmount({ ...r, amount: r.groupAmount ?? null })
            : exceptionAmount(r)}
        </strong>
      ),
    },
    {
      key: 'assigned',
      label: 'Assigned to',
      render: (r: ExceptionRow) => (
        <div>
          {r.groupShared
            ? 'Multiple'
            : r.reassignmentRequired
              ? 'Reassign'
              : (r.assigneeName ?? 'Unassigned')}
          {!grouped(r) && r.deadline && (
            <small className="ac-line2">Due {exceptionDate(r.deadline, timezone)}</small>
          )}
        </div>
      ),
    },
    {
      key: 'action',
      label: 'Action',
      render: (r: ExceptionRow) => (
        <Button
          variant="outline"
          onClick={() => {
            show(r);
          }}
        >
          {grouped(r)
            ? 'View ' + String(r.groupCount)
            : r.disposition
              ? 'History'
              : r.status === 'awaiting_verification'
                ? 'Review'
                : 'Open'}
          <ChevronRight size={14} />
        </Button>
      ),
    },
  ];
}
