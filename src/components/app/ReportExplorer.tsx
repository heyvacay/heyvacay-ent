'use client';

import { useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Download, Info, Sparkles, X } from 'lucide-react';
import { useStore } from '@/lib/store';
import { todayISO } from '@/lib/format';
import { Card, Select, cn } from './ui';
import {
  answerQuestion,
  runSpec,
  withoutApplied,
  formatValue,
  describeSpec,
  DIM_LABEL,
  DOMAIN_LABEL,
  EXAMPLE_QUESTIONS,
  GROUPABLE,
  MEASURES,
  MEASURE_LABEL,
  type AppliedFilter,
  type Dim,
  type Domain,
  type Measure,
  type ReportAnswer,
  type ReportRow,
  type ReportSpec,
} from '@/lib/reporting';

/* "Ask for any report" — natural-language questions over the workspace's real
   bookings, expenses, points and budgets (engine: lib/reporting.ts). */

const PLACEHOLDER = 'e.g. Lufthansa spend this year by traveler';
const DOMAINS: Domain[] = ['travel', 'expenses', 'all', 'points'];
const LIMITS = [0, 3, 5, 10, 20, 50];
const AVG_MEASURES: Measure[] = ['spend', 'savings', 'market', 'count', 'points'];

type Query = { text: string; spec?: ReportSpec; notes?: string[] };

export function ReportExplorer() {
  const { state } = useStore();
  const [text, setText] = useState('');
  const [query, setQuery] = useState<Query | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Recomputed whenever the workspace changes, so the answer is always live.
  const answer = useMemo<ReportAnswer | null>(() => {
    if (!query) return null;
    if (query.spec) return runSpec(query.spec, state, query.notes ?? []);
    return answerQuestion(query.text, state, todayISO());
  }, [query, state]);

  const ask = (q: string) => {
    const t = q.trim();
    if (!t) {
      inputRef.current?.focus();
      return;
    }
    setText(t);
    setQuery({ text: t });
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    ask(text);
  };
  const refine = (spec: ReportSpec) => setQuery((q) => ({ text: q?.text ?? '', spec, notes: answer?.notes }));

  return (
    <div className="space-y-5">
      {/* question */}
      <Card className="border-brand/20 bg-gradient-to-br from-navy via-surface to-navy-deep text-white">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand">
          <Sparkles className="h-3.5 w-3.5" /> Ask for any report
        </p>
        <p className="mt-1 text-sm text-mist/70">
          Ask in plain English about your bookings, expenses, savings, points or budgets — answers come
          straight from your live data.
        </p>
        <form onSubmit={onSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={PLACEHOLDER}
            aria-label="Ask a reporting question"
            className="flex-1 rounded-xl border border-white/15 bg-white/10 px-4 py-3 text-sm text-white outline-none placeholder:text-mist/45 focus:border-brand"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand px-5 py-3 text-sm font-bold text-navy-deep shadow-sm transition hover:brightness-95 disabled:opacity-50"
            disabled={!text.trim()}
          >
            Run report <ArrowUp className="h-4 w-4 rotate-45" />
          </button>
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] font-medium uppercase tracking-wide text-mist/50">Try</span>
          {EXAMPLE_QUESTIONS.slice(0, 7).map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => ask(ex)}
              className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-mist/85 transition hover:border-brand/50 hover:bg-white/10 hover:text-white"
            >
              {ex}
            </button>
          ))}
        </div>
      </Card>

      {!answer ? (
        <Card>
          <div className="mx-auto max-w-lg py-8 text-center">
            <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-brand/10 text-brand-dark">
              <Sparkles className="h-5 w-5" />
            </span>
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900">Ask a question to build a report</h2>
            <p className="mt-1 text-sm text-slate-500">
              Name people, departments, airlines, hotels, cities or expense categories, and any period —
              “Q4”, “last 30 days”, “this year vs last year”. Every answer shows exactly which filters were
              applied.
            </p>
          </div>
        </Card>
      ) : answer.kind === 'unsure' ? (
        <UnsureCard answer={answer} question={query?.text ?? ''} onAsk={ask} />
      ) : (
        <AnswerCard answer={answer} question={query?.text ?? ''} onRefine={refine} />
      )}
    </div>
  );
}

/* ---------------- unsure ---------------- */

function UnsureCard({ answer, question, onAsk }: { answer: ReportAnswer; question: string; onAsk: (q: string) => void }) {
  return (
    <Card className="border-amber-200 bg-amber-50/60">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-400/15">
          <Info className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          {question && <p className="text-xs font-medium text-slate-400">“{question}”</p>}
          <p className="mt-0.5 font-semibold text-slate-900">{answer.unsure?.message}</p>
          <p className="mt-1 text-sm text-slate-500">
            No numbers shown — rather than guess, try rephrasing with a name from your data, for example:
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {(answer.unsure?.suggestions ?? []).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onAsk(s)}
                className="rounded-full border border-amber-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-amber-300 hover:bg-amber-50 dark:border-amber-400/30"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ---------------- answer ---------------- */

function AnswerCard({
  answer,
  question,
  onRefine,
}: {
  answer: ReportAnswer;
  question: string;
  onRefine: (spec: ReportSpec) => void;
}) {
  const { spec, rows, format } = answer;
  const fmt = (n: number) => formatValue(n, format);
  const single = !spec.groupBy && !spec.compareRange && spec.measure !== 'budget';
  const additive = ['spend', 'savings', 'market', 'points', 'count'].includes(spec.measure) && !spec.avg && answer.total > 0;

  const exportCsv = () => {
    const head = [spec.groupBy ? DIM_LABEL[spec.groupBy] : 'Scope', spec.splitBy ? DIM_LABEL[spec.splitBy] : null, MEASURE_LABEL[spec.measure], 'Records', 'Detail'].filter(
      (x) => x !== null
    ) as string[];
    const esc = (v: string | number) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = rows.map((r) =>
      [r.label, spec.splitBy ? r.split ?? '' : null, Math.round(r.value * 100) / 100, r.count, r.detail ?? '']
        .filter((x) => x !== null)
        .map((x) => esc(x as string | number))
        .join(',')
    );
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'heyvacay-report.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Card>
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {question && <p className="truncate text-xs font-medium text-slate-400">“{question}”</p>}
          <h2 className="mt-0.5 font-display text-lg font-bold text-slate-900">{answer.title}</h2>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={!rows.length}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
        >
          <Download className="h-4 w-4" /> CSV
        </button>
      </div>

      {/* one-line answer */}
      <p className="mt-3 rounded-xl bg-slate-50 px-4 py-3 text-[15px] font-medium leading-snug text-slate-800">
        {answer.summary}
      </p>

      {/* filters applied */}
      <AppliedChips applied={answer.applied} onRemove={(r) => onRefine(withoutApplied(spec, r))} />
      {answer.notes.length > 0 && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
          <Info className="h-3.5 w-3.5 shrink-0 text-slate-400" /> {answer.notes.join(' ')}
        </p>
      )}

      {/* visual */}
      <div className="mt-6">
        {single ? (
          <div className="rounded-2xl border border-slate-200 px-5 py-6">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{describeSpec(spec)}</p>
            <p className="mt-1 font-display text-4xl font-bold tracking-tight text-slate-900">{fmt(answer.total)}</p>
            <p className="mt-1 text-sm text-slate-500">
              {answer.matched === 0 ? 'Nothing matched these filters.' : `From ${answer.matched} matching record${answer.matched === 1 ? '' : 's'}.`}
            </p>
          </div>
        ) : rows.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-400">
            Nothing matched these filters.
          </p>
        ) : answer.chronological ? (
          <Columns rows={rows} fmt={fmt} />
        ) : (
          <Bars rows={rows} fmt={fmt} budget={spec.measure === 'budget'} />
        )}
      </div>

      {/* table view */}
      {!single && rows.length > 0 && (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="py-2 pr-4 font-semibold">{spec.groupBy ? DIM_LABEL[spec.groupBy] : spec.compareRange ? 'Period' : 'Budget'}</th>
                {spec.splitBy && <th className="py-2 pr-4 font-semibold">{DIM_LABEL[spec.splitBy]}</th>}
                <th className="py-2 pr-4 text-right font-semibold">{MEASURE_LABEL[spec.measure]}</th>
                {spec.measure !== 'budget' && <th className="py-2 pr-4 text-right font-semibold">Records</th>}
                {additive && <th className="py-2 pr-4 text-right font-semibold">Share</th>}
                {rows.some((r) => r.detail) && <th className="py-2 font-semibold">Detail</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-slate-50 dark:border-white/5">
                  <td className="py-2 pr-4 font-medium text-slate-800">{r.label}</td>
                  {spec.splitBy && <td className="py-2 pr-4 text-slate-600">{r.split}</td>}
                  <td className="py-2 pr-4 text-right font-semibold tabular-nums text-slate-800">{fmt(r.value)}</td>
                  {spec.measure !== 'budget' && <td className="py-2 pr-4 text-right tabular-nums text-slate-500">{r.count}</td>}
                  {additive && (
                    <td className="py-2 pr-4 text-right tabular-nums text-slate-500">
                      {Math.round((r.value / answer.total) * 100)}%
                    </td>
                  )}
                  {rows.some((x) => x.detail) && <td className="py-2 text-slate-500">{r.detail ?? '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* refine */}
      <Refine spec={spec} onChange={onRefine} />
    </Card>
  );
}

function AppliedChips({
  applied,
  onRemove,
}: {
  applied: AppliedFilter[];
  onRemove: (r: NonNullable<AppliedFilter['remove']>) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Applied</span>
      {applied.map((a, i) => (
        <span
          key={`${a.label}-${i}`}
          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600"
        >
          <span className="text-slate-400">{a.label}:</span>
          <span className="font-medium text-slate-700">{a.value}</span>
          {a.remove && (
            <button
              type="button"
              aria-label={`Remove ${a.label}`}
              onClick={() => onRemove(a.remove!)}
              className="-mr-1 grid h-4 w-4 place-items-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/* ---------------- charts (single series → one hue) ---------------- */

const BAR = 'bg-cyan-700 dark:bg-brand';

function Bars({ rows, fmt, budget }: { rows: ReportRow[]; fmt: (n: number) => string; budget?: boolean }) {
  const max = Math.max(1e-9, ...rows.map((r) => (budget ? Math.max(r.value, r.cap ?? 0) : Math.abs(r.value))));
  return (
    <div className="space-y-3">
      {rows.map((r) => {
        const over = budget && r.cap != null && r.value > r.cap;
        return (
          <div key={r.key} className="group" title={`${r.label}${r.split ? ` · ${r.split}` : ''}: ${fmt(r.value)}${r.detail ? ` — ${r.detail}` : ''}`}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium text-slate-700">
                {r.label}
                {r.split && <span className="font-normal text-slate-400"> · {r.split}</span>}
              </span>
              <span className="shrink-0 tabular-nums text-slate-800">
                <span className="font-semibold">{fmt(r.value)}</span>
                {budget && r.cap != null && <span className="text-slate-400"> / {fmt(r.cap)}</span>}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={cn('h-full rounded-full transition-all group-hover:opacity-80', over ? 'bg-amber-500' : BAR)}
                style={{ width: `${Math.max(1.5, (Math.abs(r.value) / max) * 100)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Columns({ rows, fmt }: { rows: ReportRow[]; fmt: (n: number) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => r.value));
  const dense = rows.length > 8;
  return (
    <div className="flex h-60 items-stretch gap-1.5 sm:gap-2.5">
      {rows.map((r) => (
        <div key={r.key} className="group flex min-w-0 flex-1 flex-col items-center gap-1.5" title={`${r.label}: ${fmt(r.value)} · ${r.count} records`}>
          <span className={cn('whitespace-nowrap font-semibold tabular-nums text-slate-600', dense ? 'text-[10px]' : 'text-xs')}>
            {r.value ? fmt(r.value) : ''}
          </span>
          <div className="flex w-full flex-1 items-end justify-center">
            <div
              className={cn('w-full max-w-14 rounded-t-[4px] transition-all group-hover:opacity-80', BAR)}
              style={{ height: `${r.value > 0 ? Math.max(2, (r.value / max) * 100) : 0}%` }}
            />
          </div>
          <span className={cn('w-full truncate text-center text-slate-400', dense ? 'text-[10px]' : 'text-xs')}>{r.label}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------------- refine ---------------- */

function Refine({ spec, onChange }: { spec: ReportSpec; onChange: (s: ReportSpec) => void }) {
  const patch = (p: Partial<ReportSpec>) => onChange({ ...spec, ...p });
  const label = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-400';
  return (
    <div className="mt-6 border-t border-slate-100 pt-4">
      <p className="mb-2 text-xs font-semibold text-slate-500">Refine this report</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-sm">
          <span className={label}>Data</span>
          <Select value={spec.domain} onChange={(e) => patch({ domain: e.target.value as Domain })}>
            {DOMAINS.map((d) => (
              <option key={d} value={d}>
                {DOMAIN_LABEL[d]}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className={label}>Measure</span>
          <Select
            value={spec.avg ? `avg:${spec.measure}` : spec.measure}
            onChange={(e) => {
              const v = e.target.value;
              const m = v.replace(/^avg:/, '') as Measure;
              patch({ measure: m, avg: v.startsWith('avg:'), avgPer: v.startsWith('avg:') ? spec.avgPer : undefined });
            }}
          >
            {MEASURES.map((m) => (
              <option key={m} value={m}>
                {MEASURE_LABEL[m]}
              </option>
            ))}
            {AVG_MEASURES.map((m) => (
              <option key={`avg:${m}`} value={`avg:${m}`}>
                Average {MEASURE_LABEL[m].toLowerCase()}
                {spec.avg && spec.avgPer && spec.measure === m ? ` per ${DIM_LABEL[spec.avgPer].toLowerCase()}` : ''}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className={label}>Group by</span>
          <Select
            value={spec.groupBy ?? ''}
            onChange={(e) => {
              const g = (e.target.value || undefined) as Dim | undefined;
              patch({ groupBy: g, splitBy: g && spec.splitBy !== g ? spec.splitBy : undefined });
            }}
          >
            <option value="">None (total)</option>
            {GROUPABLE.map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className={label}>Then by</span>
          <Select
            value={spec.splitBy ?? ''}
            disabled={!spec.groupBy}
            onChange={(e) => patch({ splitBy: (e.target.value || undefined) as Dim | undefined })}
          >
            <option value="">None</option>
            {GROUPABLE.filter((d) => d !== spec.groupBy && d !== 'item').map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className={label}>Show</span>
          <Select
            value={`${spec.order}:${spec.limit ?? 0}`}
            onChange={(e) => {
              const [order, n] = e.target.value.split(':');
              patch({ order: order as 'asc' | 'desc', limit: Number(n) || undefined });
            }}
          >
            {LIMITS.map((n) => (
              <option key={`d${n}`} value={`desc:${n}`}>
                {n ? `Top ${n}` : 'All · highest first'}
              </option>
            ))}
            {LIMITS.filter(Boolean).map((n) => (
              <option key={`a${n}`} value={`asc:${n}`}>
                Bottom {n}
              </option>
            ))}
            <option value="asc:0">All · lowest first</option>
          </Select>
        </label>
      </div>
    </div>
  );
}
