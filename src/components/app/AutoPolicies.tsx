'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Lock as LucideLock, Undo2, Wand2, Scale, ShieldCheck, ArrowRight as LucideArrow } from 'lucide-react';
import { useStore } from '@/lib/store';
import { Badge, Button, Card, ProgressBar, cn } from './ui';
import { Check, Sparkles } from '@/components/icons';
import { money, pct } from '@/lib/format';
import {
  AUTO_POLICY_MODES,
  describeEdit,
  paceFor,
  paceStatus,
  type PaceStatus,
} from '@/lib/autoPolicy';
import type { AutoPolicyChange, AutoPolicyLogEntry, AutoPolicyMode } from '@/lib/types';

const MODE_BADGE: Record<AutoPolicyMode, { label: string; color: 'slate' | 'brand' | 'green' }> = {
  off: { label: 'Off', color: 'slate' },
  recommend: { label: 'Recommend', color: 'brand' },
  auto: { label: 'Automatic', color: 'green' },
};

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const KIND_ICON = { rebalance: Scale, tighten: ShieldCheck, relax: Sparkles } as const;

/** Whether the viewer may change auto-policy settings / approve / undo. */
function useCanManage(): boolean {
  const { role, isSuperAdmin, fullAccess } = useStore();
  return role === 'admin' && (isSuperAdmin || fullAccess);
}

/* ------------------------------------------------------------------ */
/* Mode picker (settings card + setup wizard)                          */
/* ------------------------------------------------------------------ */

export function AutoPolicyModePicker({
  value,
  onChange,
  disabled,
}: {
  value: AutoPolicyMode;
  onChange: (m: AutoPolicyMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {AUTO_POLICY_MODES.map((m) => {
        const active = value === m.value;
        return (
          <button
            key={m.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(m.value)}
            className={cn(
              'flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
              active
                ? 'border-brand bg-brand/8 ring-1 ring-brand/40'
                : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
            )}
          >
            <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
              <span
                className={cn(
                  'grid h-4 w-4 place-items-center rounded-full border-2',
                  active ? 'border-brand bg-brand' : 'border-slate-300'
                )}
              >
                {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
              </span>
              {m.label}
            </span>
            <span className="text-xs leading-relaxed text-slate-500">{m.desc}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The "company budget is never touched" reassurance line. */
export function FixedBudgetNote({ companyLimit }: { companyLimit?: number }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
      <LucideLock className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark" />
      <span>
        <b className="text-slate-800 dark:text-slate-100">
          Your company annual budget{companyLimit ? ` (${money(companyLimit)})` : ''} is set in stone
        </b>{' '}
        — auto policies never change it. They only move unused budget between departments and tighten or
        relax department travel rules to keep everyone inside it.
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* A change: reason + exact before → after                             */
/* ------------------------------------------------------------------ */

export function ChangeEdits({ change }: { change: AutoPolicyChange }) {
  return (
    <ul className="mt-2.5 rounded-xl border border-slate-200 text-sm">
      {change.edits.map((e, i) => {
        const d = describeEdit(e);
        return (
          <li key={i} className="flex flex-col gap-0.5 border-t border-slate-100 px-3 py-2 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="text-slate-500">{d.label}</span>
            <span className="flex flex-wrap items-center gap-1.5 sm:justify-end">
              <span className="text-slate-400 line-through">{d.before}</span>
              <LucideArrow className="h-3.5 w-3.5 text-slate-300" />
              <span className="font-semibold text-slate-900">{d.after}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function RecommendationCard({ rec }: { rec: AutoPolicyChange }) {
  const { approveAutoRecommendation, dismissAutoRecommendation } = useStore();
  const canManage = useCanManage();
  const Icon = KIND_ICON[rec.kind];
  return (
    <div className="rounded-xl border border-brand/30 bg-brand/5 p-4">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand/15 text-brand-dark">
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-900">{rec.title}</p>
          <p className="mt-0.5 text-sm leading-relaxed text-slate-600">{rec.reason}</p>
          <ChangeEdits change={rec} />
          {canManage ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => approveAutoRecommendation(rec.id)}>
                <Check className="h-4 w-4" /> Approve
              </Button>
              <Button size="sm" variant="outline" onClick={() => dismissAutoRecommendation(rec.id)}>
                Dismiss
              </Button>
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-400">A super admin can approve or dismiss this.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Change log                                                          */
/* ------------------------------------------------------------------ */

function LogEntry({ entry }: { entry: AutoPolicyLogEntry }) {
  const { undoAutoChange } = useStore();
  const canManage = useCanManage();
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICON[entry.kind];
  const undone = !!entry.undoneAt;
  return (
    <li className={cn('border-t border-slate-100 py-4 first:border-t-0', undone && 'opacity-70')}>
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
            undone ? 'bg-slate-100 text-slate-400' : 'bg-brand/12 text-brand-dark'
          )}
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className={cn('font-semibold text-slate-900', undone && 'line-through decoration-slate-300')}>
              {entry.title}
            </p>
            {undone ? (
              <Badge color="slate">Undone</Badge>
            ) : entry.appliedBy === 'auto' ? (
              <Badge color="brand">Automatic</Badge>
            ) : (
              <Badge color="green">Approved</Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            {dateOf(entry.appliedAt)} ·{' '}
            {entry.appliedBy === 'auto' ? 'Applied automatically' : `Approved by ${entry.appliedBy}`}
            {undone && entry.undoneAt && (
              <>
                {' '}
                · Undone by {entry.undoneBy ?? 'an admin'} on {dateOf(entry.undoneAt)}
              </>
            )}
          </p>
          <p className={cn('mt-1.5 text-sm leading-relaxed text-slate-600', !open && 'line-clamp-2')}>
            {entry.reason}
          </p>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="mt-1 text-xs font-semibold text-brand-dark hover:underline"
          >
            {open ? 'Hide details' : 'Show what changed'}
          </button>
          {open && <ChangeEdits change={entry} />}
        </div>
        {!undone && canManage && (
          <div className="shrink-0">
            {confirm ? (
              <div className="flex flex-col items-end gap-1.5">
                <span className="text-xs text-slate-500">Restore previous values?</span>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                    Keep
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      undoAutoChange(entry.id);
                      setConfirm(false);
                    }}
                  >
                    Undo
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirm(true)}>
                <Undo2 className="h-3.5 w-3.5" /> Undo
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function ChangeLog({ limit = 5 }: { limit?: number }) {
  const { autoPolicy } = useStore();
  const [all, setAll] = useState(false);
  const log = autoPolicy.log;
  if (!log.length)
    return (
      <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-400">
        No auto-policy changes yet. Every change will be listed here with a one-click undo.
      </p>
    );
  const shown = all ? log : log.slice(0, limit);
  return (
    <div>
      <ul>
        {shown.map((e) => (
          <LogEntry key={e.id} entry={e} />
        ))}
      </ul>
      {log.length > limit && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="text-sm font-semibold text-brand-dark hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${log.length} changes`}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Settings card (Policies + Setup pages)                              */
/* ------------------------------------------------------------------ */

const LEVERS: { title: string; desc: string }[] = [
  { title: 'Rebalance department budgets', desc: 'Move unused budget from departments pacing under to ones pacing over.' },
  { title: 'Lower the nightly hotel cap', desc: 'Hotels above it need approval — for the over-pacing department only.' },
  { title: 'Book further ahead', desc: 'A longer advance-booking window for that department, when fares are cheaper.' },
  { title: 'Approval for every trip', desc: 'Only when a department is badly over pace. Relaxed when it recovers.' },
];

export function AutoPoliciesCard({ compact = false }: { compact?: boolean }) {
  const { state, autoPolicy, setAutoPolicyMode } = useStore();
  const canManage = useCanManage();
  const companyLimit = state.budgets.find((b) => b.scope === 'company')?.limit;
  const badge = MODE_BADGE[autoPolicy.mode];
  const recs = autoPolicy.recommendations;
  const rules = autoPolicy.rules;

  return (
    <Card id="auto-policies" className="mb-6 scroll-mt-24">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand-dark">
            <Wand2 className="h-5 w-5" />
          </span>
          <div>
            <h2 className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
              Auto policies <Badge color={badge.color}>{badge.label}</Badge>
            </h2>
            <p className="text-sm text-slate-400">
              HeyVacay watches every department&apos;s pace and adjusts budgets and rules to keep the
              company inside its annual budget.
            </p>
          </div>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        <FixedBudgetNote companyLimit={companyLimit} />
        <AutoPolicyModePicker value={autoPolicy.mode} onChange={setAutoPolicyMode} disabled={!canManage} />
        {!canManage && (
          <p className="text-xs text-slate-400">Only a super admin can change the auto-policy mode.</p>
        )}

        {!compact && (
          <div className="grid gap-2 sm:grid-cols-2">
            {LEVERS.map((l) => (
              <div key={l.title} className="flex gap-2.5 rounded-xl border border-slate-200 p-3">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark" />
                <div>
                  <p className="text-sm font-semibold text-slate-800">{l.title}</p>
                  <p className="text-xs text-slate-500">{l.desc}</p>
                </div>
              </div>
            ))}
          </div>
        )}

        {autoPolicy.mode === 'auto' && (
          <p className="text-xs text-slate-500">
            Changes apply right away. Admins get an email for each one, and you can undo any change below.
          </p>
        )}

        {rules.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Department rules in effect
            </p>
            <div className="flex flex-wrap gap-2">
              {rules.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20"
                >
                  {r.department} ·{' '}
                  {r.type === 'max_nightly'
                    ? `approval over ${money(Number(r.value))}/night`
                    : r.type === 'advance_days'
                      ? `book ${r.value}+ days ahead`
                      : r.name}
                </span>
              ))}
            </div>
          </div>
        )}

        {recs.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Waiting for approval ({recs.length})
            </p>
            <div className="space-y-3">
              {recs.map((r) => (
                <RecommendationCard key={r.id} rec={r} />
              ))}
            </div>
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Change log</p>
          <ChangeLog limit={compact ? 3 : 5} />
        </div>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Dashboard: budget alerts + pending recommendations                  */
/* ------------------------------------------------------------------ */

const STATUS_STYLE: Record<Exclude<PaceStatus, 'ok'>, { dot: string; badge: 'red' | 'amber'; label: string }> = {
  over: { dot: 'bg-red-500', badge: 'red', label: 'Over budget' },
  off_pace: { dot: 'bg-red-400', badge: 'red', label: 'Pacing over' },
  watch: { dot: 'bg-amber-400', badge: 'amber', label: 'Watch' },
};

export function BudgetGuardCard() {
  const { state, autoPolicy, spentForScope } = useStore();
  const canManage = useCanManage();
  const now = useMemo(() => new Date(), []);

  const rows = useMemo(() => {
    return state.budgets
      .filter((b) => (b.scope === 'company' || b.scope === 'department') && b.limit > 0 && b.period !== 'trip')
      .map((b) => {
        const p = paceFor(spentForScope(b.scope, b.refId), b.limit, b.period, now);
        return { b, p, status: paceStatus(p) };
      })
      .filter((r) => r.status !== 'ok')
      .sort((a, z) => z.p.ratio - a.p.ratio);
  }, [state.budgets, spentForScope, now]);

  const recs = autoPolicy.recommendations;
  const recent = autoPolicy.log.filter((l) => !l.undoneAt).slice(0, 2);
  const badge = MODE_BADGE[autoPolicy.mode];
  const hasDepts = state.budgets.some((b) => b.scope === 'department' && b.limit > 0);

  return (
    <Card id="budget-guard" className="mt-6 scroll-mt-24">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            Budget guard <Badge color={badge.color}>Auto policies: {badge.label}</Badge>
          </h2>
          <p className="text-sm text-slate-400">
            Alerts when a department nears or outpaces its budget — and what auto policies are doing about it.
          </p>
        </div>
        <Button href="/app/policies#auto-policies" variant="ghost" size="sm">
          Settings &amp; change log
        </Button>
      </div>

      {!hasDepts ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
          Set department budgets on the <Link href="/app/budgets" className="font-semibold text-brand-dark hover:underline">Budgets</Link> page to get spend alerts.
        </p>
      ) : rows.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <Check className="h-4 w-4 shrink-0" /> Every department is on track for its budget.
        </div>
      ) : (
        <ul className="space-y-3">
          {rows.map(({ b, p, status }) => {
            const st = STATUS_STYLE[status as Exclude<PaceStatus, 'ok'>];
            return (
              <li key={b.id} className="rounded-xl border border-slate-200 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-medium text-slate-800">
                    <span className={cn('h-2 w-2 rounded-full', st.dot)} />
                    {b.label}
                    <Badge color={st.badge}>{st.label}</Badge>
                  </span>
                  <span className="text-sm tabular-nums text-slate-500">
                    {money(p.spent)} <span className="text-slate-300">/ {money(p.limit)}</span>
                  </span>
                </div>
                <div className="mt-2">
                  <ProgressBar value={p.spent} max={p.limit} tone={status === 'watch' ? 'amber' : 'red'} />
                </div>
                <p className="mt-1.5 text-xs text-slate-500">
                  {pct(p.used)} used with {pct(p.elapsed)} of the {b.period === 'year' ? 'year' : b.period} gone · on pace for{' '}
                  <b className="text-slate-700">{money(p.projected)}</b> ({pct(p.ratio)} of budget)
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {recs.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Recommended by auto policies
          </p>
          <div className="space-y-3">
            {recs.map((r) => (
              <RecommendationCard key={r.id} rec={r} />
            ))}
          </div>
        </div>
      )}

      {autoPolicy.mode === 'off' && rows.some((r) => r.status !== 'watch') && canManage && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand/5 p-3.5 text-sm text-slate-600">
          <span>Turn on auto policies and HeyVacay will rebalance budgets and tighten rules for you.</span>
          <Button size="sm" href="/app/policies#auto-policies">
            Turn on
          </Button>
        </div>
      )}

      {recent.length > 0 && (
        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Recent auto changes</p>
          <ul className="space-y-2">
            {recent.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-slate-700">{l.title}</span>
                <span className="shrink-0 text-xs text-slate-400">{dateOf(l.appliedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Setup wizard step                                                   */
/* ------------------------------------------------------------------ */

/** The "Budget & auto policies" step of the guided setup (SetupWizard). */
export function AutoPolicySetupStep({
  mode,
  onMode,
  budget,
  onBudget,
}: {
  mode: AutoPolicyMode;
  onMode: (m: AutoPolicyMode) => void;
  budget: string;
  onBudget: (v: string) => void;
}) {
  return (
    <div>
      <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
        Keep travel spend on budget
      </h1>
      <p className="mt-2 text-sm text-slate-500">
        Set your annual travel &amp; expense budget, then choose how HeyVacay helps you stay under it.
      </p>

      <label className="mt-5 block max-w-xs">
        <span className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">
          Company annual budget <span className="font-normal text-slate-400">(optional)</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="text-sm text-slate-400">$</span>
          <input
            type="number"
            min={0}
            value={budget}
            onChange={(e) => onBudget(e.target.value)}
            placeholder="250000"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </span>
      </label>

      <p className="mt-6 flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
        <Wand2 className="h-4 w-4 text-brand-dark" /> Auto policies
      </p>
      <p className="mt-1 text-xs leading-relaxed text-slate-500">
        When a department is pacing over its budget, HeyVacay can move unused budget from other
        departments and tighten that department&apos;s hotel and booking rules — then relax them once
        it&apos;s back on track. Every change is emailed to your admins and logged with one-click undo.
      </p>
      <div className="mt-3">
        <AutoPolicyModePicker value={mode} onChange={onMode} />
      </div>
      <div className="mt-4">
        <FixedBudgetNote companyLimit={Number(budget) > 0 ? Number(budget) : undefined} />
      </div>
    </div>
  );
}
