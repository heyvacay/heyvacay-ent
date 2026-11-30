'use client';

import { useState } from 'react';
import { AlertTriangle, Lightbulb, Scissors } from 'lucide-react';
import { Button, Card, cn } from './ui';
import { money, pct } from '@/lib/format';
import type { AllocationTrim, OverrunCheck } from '@/lib/budgetAllocation';

/* ------------------------------------------------------------------ */
/* Allocation summary                                                  */
/* ------------------------------------------------------------------ */

const SEGMENT = [
  'bg-brand',
  'bg-sky-500',
  'bg-indigo-500',
  'bg-violet-500',
  'bg-emerald-500',
  'bg-amber-400',
  'bg-rose-400',
  'bg-teal-500',
  'bg-fuchsia-500',
  'bg-slate-400',
];

/**
 * How the company annual budget is split across departments: allocated vs.
 * company budget, the unallocated remainder, and a clear warning when
 * departments add up to more than the company budget.
 */
export function AllocationSummary({
  companyLimit,
  departments,
}: {
  companyLimit: number;
  departments: { label: string; limit: number }[];
}) {
  const depts = departments.filter((d) => d.limit > 0).sort((a, b) => b.limit - a.limit);
  const allocated = depts.reduce((s, d) => s + d.limit, 0);
  const remainder = companyLimit - allocated;
  const over = companyLimit > 0 && remainder < 0;
  const scale = Math.max(companyLimit, allocated, 1);

  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">Allocation</h2>
          <p className="text-sm text-slate-500">
            Department budgets against the company&apos;s annual budget.
          </p>
        </div>
        {companyLimit > 0 && (
          <span
            className={cn(
              'rounded-full px-3 py-1 text-xs font-semibold',
              over ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'
            )}
          >
            {over ? 'Over-allocated' : `${pct(companyLimit > 0 ? allocated / companyLimit : 0)} allocated`}
          </span>
        )}
      </div>

      {companyLimit <= 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-center text-sm text-slate-500">
          Set a company annual budget to see how it&apos;s split across departments.
        </p>
      ) : (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <Figure label="Company budget" value={money(companyLimit)} />
            <Figure label="Allocated to departments" value={money(allocated)} />
            <Figure
              label={over ? 'Over-allocated by' : 'Unallocated'}
              value={money(Math.abs(remainder))}
              tone={over ? 'red' : 'brand'}
            />
          </div>

          <div className="relative mt-5">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
              {depts.map((d, i) => (
                <div
                  key={d.label}
                  className={cn('h-full first:rounded-l-full last:rounded-r-full', SEGMENT[i % SEGMENT.length])}
                  style={{ width: `${(d.limit / scale) * 100}%` }}
                  title={`${d.label}: ${money(d.limit)}`}
                />
              ))}
            </div>
            {over && (
              <div
                className="absolute -top-1 h-5 w-0.5 rounded bg-red-500"
                style={{ left: `${(companyLimit / scale) * 100}%` }}
                title={`Company budget ${money(companyLimit)}`}
              />
            )}
          </div>

          <ul className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {depts.map((d, i) => (
              <li key={d.label} className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2 text-slate-600">
                  <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', SEGMENT[i % SEGMENT.length])} />
                  <span className="truncate">{d.label}</span>
                </span>
                <span className="shrink-0 tabular-nums text-slate-500">
                  {money(d.limit)} <span className="text-slate-400">· {pct(d.limit / companyLimit)}</span>
                </span>
              </li>
            ))}
            {!over && remainder > 0 && (
              <li className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-slate-400">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-slate-200" /> Unallocated
                </span>
                <span className="tabular-nums text-slate-400">
                  {money(remainder)} · {pct(remainder / companyLimit)}
                </span>
              </li>
            )}
          </ul>

          {over && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Departments are allocated <b>{money(-remainder)}</b> more than the company&apos;s{' '}
                {money(companyLimit)} annual budget. Lower a department budget or raise the company
                budget so every department can actually be funded.
              </span>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: 'red' | 'brand' }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p
        className={cn(
          'mt-1 font-display text-xl font-extrabold tabular-nums',
          tone === 'red' ? 'text-red-600' : tone === 'brand' ? 'text-brand-dark' : 'text-slate-900'
        )}
      >
        {value}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Overrun modal                                                       */
/* ------------------------------------------------------------------ */

/**
 * Shown before saving a budget that would over-allocate its parent. Explains
 * the overrun, recommends a concrete figure, and offers proportional trims.
 */
export function OverrunModal({
  check,
  onUseRecommended,
  onSaveAnyway,
  onTrim,
  onCancel,
}: {
  check: OverrunCheck;
  onUseRecommended: (value: number) => void;
  onSaveAnyway: () => void;
  onTrim: (trims: AllocationTrim[]) => void;
  onCancel: () => void;
}) {
  const company = check.kind === 'company';
  const rec = check.recommended;
  const [showTrims, setShowTrims] = useState(rec == null);
  const trimmed = check.trims.reduce((s, t) => s + (t.before - t.after), 0);
  const groupWord = check.parentLabel.toLowerCase().includes('department') ? 'teammates' : 'departments';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-[94vh] w-full max-w-lg overflow-auto rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-amber-50 text-amber-600">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <h2 className="mt-3 font-display text-xl font-bold text-slate-900">
            {company
              ? 'That’s below what departments are allocated'
              : `That would go over the ${check.parentLabel} budget`}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
            {company ? (
              <>
                Departments are allocated <b className="text-slate-700">{money(check.allocatedTotal)}</b>.
                Setting the company annual budget to {money(check.proposed)} leaves them{' '}
                <b className="text-slate-700">{money(check.overrun)}</b> over.
              </>
            ) : (
              <>
                Setting <b className="text-slate-700">{check.childLabel}</b> to {money(check.proposed)} brings{' '}
                {groupWord === 'departments' ? 'department budgets' : `employee budgets in the ${check.parentLabel}`} to{' '}
                {money(check.allocatedTotal)} — <b className="text-slate-700">{money(check.overrun)}</b> more than the{' '}
                {check.parentLabel} budget of {money(check.parentLimit)}.
              </>
            )}
          </p>

          {!company && (
            <dl className="mt-4 rounded-xl border border-slate-200 text-sm">
              <Row label={`${cap(check.parentLabel)} budget`} value={money(check.parentLimit)} />
              <Row label={`Already allocated to other ${groupWord}`} value={money(check.othersTotal)} />
              <Row
                label={`Available for ${check.childLabel}`}
                value={money(Math.max(0, check.parentLimit - check.othersTotal))}
                strong
              />
              <Row label={`${check.childLabel} has spent`} value={money(check.spent)} />
            </dl>
          )}

          {rec != null ? (
            <div className="mt-4 flex items-start gap-3 rounded-xl border border-brand/30 bg-brand/5 p-4">
              <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-brand-dark" />
              <div className="text-sm text-slate-600">
                <p className="font-semibold text-slate-900">
                  {company
                    ? `We recommend keeping the company budget at ${money(rec)}.`
                    : `We recommend lowering ${check.childLabel}'s budget to ${money(rec)}.`}
                </p>
                <p className="mt-0.5">
                  {company
                    ? 'That still covers every department budget you’ve set.'
                    : `That keeps everything inside the ${check.parentLabel} budget${
                        check.spent > 0 ? ` and stays above the ${money(check.spent)} already spent` : ''
                      }.`}
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                No figure for {check.childLabel} fits:{' '}
                {check.parentLimit - check.othersTotal <= 0
                  ? `other ${groupWord} already hold the full ${money(check.parentLimit)}.`
                  : `only ${money(check.parentLimit - check.othersTotal)} is free, and ${check.childLabel} has already spent ${money(check.spent)}.`}{' '}
                To fund it, trim the other {groupWord}.
              </p>
            </div>
          )}

          {check.trims.length > 0 && (
            <div className="mt-4">
              {rec != null && (
                <button
                  type="button"
                  onClick={() => setShowTrims((v) => !v)}
                  className="text-sm font-semibold text-brand-dark hover:underline"
                >
                  {showTrims
                    ? 'Hide this option'
                    : company
                      ? `Or set ${money(check.proposed)} and trim departments proportionally`
                      : `Or keep ${money(check.proposed)} and trim the other ${groupWord} instead`}
                </button>
              )}
              {showTrims && (
                <div className="mt-2 rounded-xl border border-slate-200 p-3">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
                    <Scissors className="h-3.5 w-3.5" /> Proportional trims (by unspent budget)
                  </p>
                  <ul className="space-y-1.5 text-sm">
                    {check.trims.map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-3">
                        <span className="truncate text-slate-700">{t.label}</span>
                        <span className="shrink-0 tabular-nums">
                          <span className="text-slate-400 line-through">{money(t.before)}</span>{' '}
                          <span className="font-semibold text-slate-900">{money(t.after)}</span>{' '}
                          <span className="text-xs text-red-500">−{money(t.before - t.after)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {!check.trimsCover && (
                    <p className="mt-2 text-xs text-amber-700">
                      Even trimming every {groupWord === 'departments' ? 'department' : 'teammate'} to what it has
                      already spent frees only {money(trimmed)} of the {money(check.overrun)} needed — consider
                      raising the {check.parentLabel} budget.
                    </p>
                  )}
                  <Button size="sm" variant="outline" className="mt-3 w-full" onClick={() => onTrim(check.trims)}>
                    {company ? `Set ${money(check.proposed)} & trim departments` : `Keep ${money(check.proposed)} & trim others`}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 bg-slate-50 px-6 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="outline" onClick={onSaveAnyway}>
            Save anyway
          </Button>
          {rec != null && <Button onClick={() => onUseRecommended(rec)}>Use recommended {money(rec)}</Button>}
        </div>
      </div>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-3.5 py-2 first:border-t-0">
      <dt className="text-slate-500">{label}</dt>
      <dd className={cn('tabular-nums', strong ? 'font-semibold text-slate-900' : 'text-slate-700')}>{value}</dd>
    </div>
  );
}
