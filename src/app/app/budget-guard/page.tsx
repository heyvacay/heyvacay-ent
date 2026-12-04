'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Badge, Button, Card, PageHeader, StatCard, cn } from '@/components/app/ui';
import { AutoPoliciesCard, RecommendationCard } from '@/components/app/AutoPolicies';
import { Check, ShieldSpark } from '@/components/icons';
import { money, pct } from '@/lib/format';
import { paceFor, paceStatus, type Pace, type PaceStatus } from '@/lib/autoPolicy';
import type { AutoPolicyMode, Budget } from '@/lib/types';
import { companyTimeZone } from '@/lib/dates';
import { budgetWindow } from '@/lib/budgetPeriod';

const MODE_LABEL: Record<AutoPolicyMode, { label: string; color: 'slate' | 'brand' | 'green'; sub: string }> = {
  off: { label: 'Off', color: 'slate', sub: 'Watching and alerting only' },
  recommend: { label: 'Recommend', color: 'brand', sub: 'Suggests changes for you to approve' },
  auto: { label: 'Automatic', color: 'green', sub: 'Applies changes and emails admins' },
};

const STATUS: Record<PaceStatus, { label: string; badge: 'green' | 'amber' | 'red'; bar: string; dot: string }> = {
  ok: { label: 'On track', badge: 'green', bar: 'bg-brand', dot: 'bg-emerald-500' },
  watch: { label: 'Watch', badge: 'amber', bar: 'bg-amber-400', dot: 'bg-amber-400' },
  off_pace: { label: 'Pacing over', badge: 'red', bar: 'bg-red-400', dot: 'bg-red-400' },
  over: { label: 'Over budget', badge: 'red', bar: 'bg-red-500', dot: 'bg-red-500' },
};

const RANK: Record<PaceStatus, number> = { over: 0, off_pace: 1, watch: 2, ok: 3 };

const periodWord = (p: Budget['period']) => (p === 'month' ? 'month' : p === 'quarter' ? 'quarter' : 'year');

/**
 * Budget Guard AI — every department's pace against its budget, what auto
 * policies recommend or have changed, and the auto-policy settings + log.
 */
export default function BudgetGuardPage() {
  const { state, autoPolicy, spentForScope } = useStore();
  const now = useMemo(() => new Date(), []);
  const tz = companyTimeZone(state.company);

  const company = state.budgets.find((b) => b.scope === 'company' && b.limit > 0);
  const companyPace = company
    ? paceFor(spentForScope('company', null, { period: company.period, now }), company.limit, company.period, now, tz)
    : null;
  const companyWindow = budgetWindow(company?.period ?? 'year', now, tz);

  const depts = useMemo(
    () =>
      state.budgets
        .filter((b) => b.scope === 'department' && b.limit > 0 && b.period !== 'trip')
        .map((b) => {
          const p = paceFor(spentForScope(b.scope, b.refId, { period: b.period, now }), b.limit, b.period, now, tz);
          return { b, p, status: paceStatus(p), period: budgetWindow(b.period, now, tz).label };
        })
        .sort((a, z) => RANK[a.status] - RANK[z.status] || z.p.ratio - a.p.ratio),
    [state.budgets, spentForScope, now, tz]
  );
  const unbudgeted = state.budgets.filter((b) => b.scope === 'department' && b.limit <= 0);
  const flagged = depts.filter((d) => d.status !== 'ok').length;
  const recs = autoPolicy.recommendations;
  const mode = MODE_LABEL[autoPolicy.mode];

  return (
    <div>
      <PageHeader
        title="Budget Guard AI"
        subtitle="Watches every department's spending pace and keeps the company inside its annual budget — alerting admins, then rebalancing budgets and tightening rules when needed."
        actions={
          <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600">
            <ShieldSpark className="h-4 w-4 text-brand-dark" />
            Auto policies <Badge color={mode.color}>{mode.label}</Badge>
          </span>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Company budget"
          value={company ? money(company.limit) : '—'}
          sub={company ? `${companyWindow.label} · fixed — Budget Guard never changes it` : 'Not set yet'}
        />
        <StatCard
          label="On pace for"
          value={
            companyPace ? (
              <span className={cn(companyPace.ratio > 1 && 'text-red-600')}>{money(companyPace.projected)}</span>
            ) : (
              '—'
            )
          }
          sub={
            companyPace
              ? `${pct(companyPace.ratio)} of budget by ${periodWord(company!.period)} end`
              : 'Set a company budget to project spend'
          }
          accent={!!companyPace && companyPace.ratio <= 1}
        />
        <StatCard
          label="Departments to watch"
          value={
            <span className={cn(flagged > 0 && 'text-amber-600')}>
              {flagged}
              <span className="text-base font-semibold text-slate-400"> / {depts.length}</span>
            </span>
          }
          sub={flagged ? 'Nearing or outpacing budget' : 'Everyone is on track'}
        />
        <StatCard
          label="Waiting for approval"
          value={recs.length}
          sub={recs.length ? 'Recommendations below' : mode.sub}
        />
      </div>

      {recs.length > 0 && (
        <Card className="mt-6 ring-1 ring-brand/30">
          <h2 className="font-display text-lg font-bold text-slate-900">Recommendations</h2>
          <p className="mb-4 text-sm text-slate-400">
            Approve to apply the change right away. Everything is logged and can be undone.
          </p>
          <div className="space-y-3">
            {recs.map((r) => (
              <RecommendationCard key={r.id} rec={r} />
            ))}
          </div>
        </Card>
      )}

      <Card className="mt-6">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Department pace</h2>
            <p className="text-sm text-slate-400">
              Spend so far against each budget. The tick shows how much of the period has passed — a bar past
              its tick is spending faster than planned.
            </p>
          </div>
          <Button href="/app/budgets" variant="ghost" size="sm">
            Edit budgets
          </Button>
        </div>

        {depts.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            Set department budgets on the{' '}
            <Link href="/app/budgets" className="font-semibold text-brand-dark hover:underline">
              Budgets
            </Link>{' '}
            page and Budget Guard AI will start watching them.
          </p>
        ) : (
          <>
            {flagged === 0 && (
              <div className="mb-4 flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                <Check className="h-4 w-4 shrink-0" /> Every department is on track for its budget.
              </div>
            )}
            <ul className="space-y-3">
              {depts.map(({ b, p, status, period }) => (
                <PaceRow key={b.id} b={b} p={p} status={status} period={period} />
              ))}
            </ul>
          </>
        )}

        {unbudgeted.length > 0 && (
          <p className="mt-4 text-xs text-slate-400">
            Not watched (no budget set): {unbudgeted.map((b) => b.label).join(', ')}.{' '}
            <Link href="/app/budgets" className="font-semibold text-brand-dark hover:underline">
              Set budgets
            </Link>
          </p>
        )}
      </Card>

      <div className="mt-6">
        <AutoPoliciesCard hideRecommendations />
      </div>
    </div>
  );
}

function PaceRow({ b, p, status, period }: { b: Budget; p: Pace; status: PaceStatus; period: string }) {
  const st = STATUS[status];
  const fill = Math.min(100, Math.round(p.used * 100));
  const tick = Math.min(100, Math.max(0, Math.round(p.elapsed * 100)));
  return (
    <li
      className={cn(
        'rounded-xl border p-4',
        status === 'ok' ? 'border-slate-200' : status === 'watch' ? 'border-amber-200' : 'border-red-200'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium text-slate-800">
          <span className={cn('h-2 w-2 rounded-full', st.dot)} />
          {b.label}
          <Badge color={st.badge}>{st.label}</Badge>
        </span>
        <span className="text-sm tabular-nums text-slate-500">
          {money(p.spent)} <span className="text-slate-400">/ {money(p.limit)} · {period}</span>
        </span>
      </div>
      <div className="relative mt-3">
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div className={cn('h-full rounded-full transition-all', st.bar)} style={{ width: `${fill}%` }} />
        </div>
        <span
          aria-hidden
          title={`${pct(p.elapsed)} of the ${periodWord(b.period)} has passed`}
          className="absolute -top-1 h-[18px] w-0.5 rounded-full bg-slate-500"
          style={{ left: `calc(${tick}% - 1px)` }}
        />
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {pct(p.used)} used with {pct(p.elapsed)} of the {periodWord(b.period)} gone · on pace for{' '}
        <b className={cn(p.ratio > 1 ? 'text-red-600' : 'text-slate-700')}>{money(p.projected)}</b> (
        {pct(p.ratio)} of budget)
      </p>
    </li>
  );
}
