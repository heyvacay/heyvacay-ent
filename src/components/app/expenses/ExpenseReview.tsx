'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Avatar, Button, Card, EmptyState, PageHeader, cn } from '@/components/app/ui';
import { Download } from 'lucide-react';
import { Check, Receipt, Shield, Sparkles, Wallet } from '@/components/icons';
import { dateRange, money, money2, shortDate } from '@/lib/format';
import { expenseAmountLabel, fxAmountTitle, fxRateLabel } from '@/lib/fx';
import type { Expense } from '@/lib/types';
import {
  budgetSnapshot,
  evaluateExpenseFull,
  expenseRef,
  explanationNeeds,
  explanationRuleText,
  isFilledLine,
  nearestPreApproval,
  preApprovalChecks,
  preApprovalRef,
} from '@/lib/expenseRules';
import { expenseCapSentences } from './ExpensePolicySettings';
import { AutoApprovedNote, ExpenseStatusBadge, PreApprovalStatusBadge, TextArea } from './ExpenseBits';
import { ExpenseItemsView } from './ExpenseItemsView';
import { useExpenseScope } from './useExpenseScope';

const fmtAt = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/** jsPDF embeds JPEG/PNG only — rasterize anything else (SVG, WebP…) first. */
async function pdfReadyImage(dataUrl?: string): Promise<string | undefined> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return undefined;
  if (/^data:image\/(jpeg|jpg|png)/.test(dataUrl)) return dataUrl;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const scale = Math.min(3, 1600 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const c = document.createElement('canvas');
    c.width = Math.round((img.naturalWidth || 600) * scale);
    c.height = Math.round((img.naturalHeight || 800) * scale);
    const ctx = c.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } catch {
    return undefined;
  }
}

/** Status trail for an expense (synthesized for records that predate the trail). */
function trailOf(e: Expense, userName: (id?: string) => string | undefined) {
  if (e.history?.length)
    return e.history.map((h) => ({
      at: h.at,
      label:
        h.kind === 'submitted'
          ? `Submitted by ${h.byName ?? userName(h.byId) ?? 'employee'}`
          : h.kind === 'auto_approved'
            ? 'Auto-approved'
            : h.kind === 'approved'
              ? `Approved by ${h.byName ?? 'manager'}`
              : h.kind === 'rejected'
                ? `Rejected by ${h.byName ?? 'manager'}`
                : `Marked reimbursed${h.byName ? ` by ${h.byName}` : ''}`,
      note: h.note,
      kind: h.kind,
    }));
  const out: { at: string; label: string; note?: string; kind: string }[] = [
    { at: e.submittedAt ?? e.date, label: 'Submitted', kind: 'submitted' },
  ];
  if (e.status !== 'submitted')
    out.push({
      at: e.reviewedAt ?? e.date,
      label:
        e.status === 'rejected'
          ? 'Rejected'
          : e.status === 'reimbursed'
            ? 'Approved & reimbursed'
            : 'Approved',
      note: e.reviewNote,
      kind: e.status,
    });
  return out;
}

export function ExpenseReview({ id }: { id: string }) {
  const { state, activeUser, userById, reviewExpense, expenseSettings: settings } = useStore();
  const { isAdmin, canReview } = useExpenseScope();
  const [note, setNote] = useState('');
  const [rejectError, setRejectError] = useState(false);
  const [done, setDone] = useState<null | 'approved' | 'rejected'>(null);
  const [zoom, setZoom] = useState(false);
  const [exporting, setExporting] = useState(false);

  const e = state.expenses.find((x) => x.id === id);
  const visible = !!e && (e.userId === activeUser.id || (isAdmin && canReview(e.userId)));

  const derived = useMemo(() => {
    if (!e) return null;
    const ev = evaluateExpenseFull(e, state);
    const budget = budgetSnapshot(state, e.userId);
    const pa = e.preApprovalId
      ? (state.expensePreApprovals ?? []).find((p) => p.id === e.preApprovalId)
      : undefined;
    const near = !pa && e.status === 'submitted' ? nearestPreApproval(e, state.expensePreApprovals) : null;
    const others = state.expenses
      .filter((x) => x.userId === e.userId && x.id !== e.id)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    const needs = explanationNeeds(e, settings, ev.status);
    return { ev, budget, pa, near, others, needs };
  }, [e, state, settings]);

  if (!e || !visible || !derived) {
    return (
      <div>
        <Link
          href="/app/expenses"
          className="text-sm font-medium text-brand-dark hover:underline dark:text-brand"
        >
          ← Back to expenses
        </Link>
        <div className="mt-4">
          <EmptyState title="Expense not found" sub="It may have been removed, or it isn’t in your team." />
        </div>
      </div>
    );
  }

  const { ev, budget, pa, near, others, needs } = derived;
  const employee = userById(e.userId);
  const manager = employee?.managerId ? userById(employee.managerId) : undefined;
  const trip = e.tripId ? state.bookings.find((b) => b.id === e.tripId) : undefined;
  const canDecide = isAdmin && canReview(e.userId) && e.status === 'submitted' && !done;
  const items = (e.lineItems ?? []).filter(isFilledLine);
  const pending = e.status === 'submitted';
  const trail = trailOf(e, (uid) => (uid ? userById(uid)?.name : undefined));
  const caps = expenseCapSentences(state.policies);
  const explainRules = explanationRuleText(settings);
  const lineExplainNeeded = Object.keys(needs.items).length;

  // Budget impact (counting this expense if it's still pending).
  const afterUsed = budget ? budget.used + (pending ? e.amount : 0) : 0;
  const afterPct =
    budget && budget.limit > 0 ? Math.min(100, Math.round((afterUsed / budget.limit) * 100)) : 0;
  const overBudget = budget ? afterUsed > budget.limit : false;

  // History stats.
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const recent = others.filter((x) => x.date >= since);
  const approvedRecent = recent
    .filter((x) => x.status === 'approved' || x.status === 'reimbursed')
    .reduce((s, x) => s + x.amount, 0);
  const rejectedCount = others.filter((x) => x.status === 'rejected').length;

  const decide = (kind: 'approved' | 'rejected') => {
    if (kind === 'rejected' && !note.trim()) {
      setRejectError(true);
      return;
    }
    reviewExpense(e.id, kind, note.trim() || undefined);
    setDone(kind);
  };

  const exportPdf = async () => {
    setExporting(true);
    try {
      const { expenseReportPdf } = await import('@/lib/pdf');
      const receiptImage = await pdfReadyImage(e.receiptImage);
      const tone =
        e.status === 'rejected'
          ? 'red'
          : e.status === 'submitted'
            ? 'amber'
            : e.autoApproved
              ? 'brand'
              : 'green';
      expenseReportPdf({
        companyName: state.company.name,
        ref: expenseRef(e),
        expense: {
          ...e,
          receiptImage: receiptImage ?? (e.receiptKind === 'pdf' ? e.receiptImage : undefined),
        },
        statusLabel:
          e.status === 'submitted'
            ? 'Awaiting review'
            : e.status === 'approved'
              ? e.autoApproved
                ? 'Auto-approved'
                : 'Approved'
              : e.status === 'reimbursed'
                ? 'Approved · reimbursed'
                : 'Rejected',
        statusTone: tone,
        autoRule: e.autoApproved?.rule,
        employee: {
          name: employee?.name ?? 'Former employee',
          email: employee?.email,
          title: employee?.title,
          department: employee?.department,
          manager: manager?.name,
        },
        budget: budget
          ? {
              label: budget.label,
              limit: budget.limit,
              used: budget.used,
              remaining: budget.remaining,
              tripSpend: budget.tripSpend,
              expenseSpend: budget.expenseSpend,
            }
          : null,
        city: {
          label: ev.city.label,
          city: e.city,
          meals: ev.city.perDiem.meals,
          lodging: ev.city.perDiem.lodging,
          incidentals: ev.city.perDiem.incidentals,
          note: ev.city.rule?.note,
        },
        rules: [
          ...caps,
          ...(explainRules.length ? [`Explanation required for ${explainRules.join(', ')}.`] : []),
          settings.autoApprove.enabled
            ? `Auto-approval: in-policy expenses up to ${money(settings.autoApprove.maxAmount)}${settings.autoApprove.requireReceipt ? ' with a receipt' : ''}.`
            : 'Auto-approval is off — every expense is reviewed.',
        ],
        policyStatus: ev.status,
        policyNotes: ev.notes,
        recon: ev.recon,
        tripLabel: trip ? `${trip.title} (${dateRange(trip.startDate, trip.endDate)})` : undefined,
        preApproval: pa
          ? {
              ref: preApprovalRef(pa),
              estimate: pa.estimate,
              window: dateRange(pa.startDate, pa.endDate),
              decidedBy: pa.decidedByName,
              reason: pa.reason,
              note: pa.managerNote,
            }
          : undefined,
        trail: trail.map((t) => ({ at: fmtAt(t.at), label: t.label, note: t.note })),
        generatedBy: activeUser.name,
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="pb-10">
      <Link
        href="/app/expenses"
        className="text-sm font-medium text-brand-dark hover:underline dark:text-brand"
      >
        ← Back to expenses
      </Link>
      <PageHeader
        title={canDecide ? 'Review & decide' : 'Expense details'}
        subtitle={
          canDecide
            ? 'Receipt, every item, explanations, policy and budget — everything you need in one place.'
            : `#${expenseRef(e)} · ${employee?.name ?? 'Former employee'}`
        }
        actions={
          isAdmin ? (
            <Button variant="outline" onClick={exportPdf} disabled={exporting}>
              <Download className="h-4 w-4" /> {exporting ? 'Preparing…' : 'Export PDF'}
            </Button>
          ) : undefined
        }
      />

      {done && (
        <Card
          className={cn(
            'mb-6',
            done === 'approved' ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50'
          )}
        >
          <p className={cn('font-semibold', done === 'approved' ? 'text-emerald-800' : 'text-slate-800')}>
            {done === 'approved' ? 'Approved ✓' : 'Rejected'} —{' '}
            {employee?.name.split(' ')[0] ?? 'the employee'} can see your decision
            {note.trim() ? ' and note' : ''}.
          </p>
          <div className="mt-2 flex gap-3 text-sm font-medium">
            <Link href="/app/expenses" className="text-brand-dark hover:underline dark:text-brand">
              Back to expenses
            </Link>
            <button onClick={exportPdf} className="text-slate-500 hover:underline">
              Export PDF
            </button>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* summary */}
          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-xl font-bold text-slate-900">{e.merchant}</h2>
                  <ExpenseStatusBadge e={e} />
                </div>
                <p className="mt-0.5 text-sm text-slate-500">
                  {e.category} · {shortDate(e.date)}
                  {e.city ? ` · ${e.city}` : ''}
                  {e.nights ? ` · ${e.nights} night${e.nights === 1 ? '' : 's'}` : ''}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  #{expenseRef(e)}
                  {e.submittedAt ? ` · submitted ${fmtAt(e.submittedAt)}` : ''}
                  {' · '}
                  {e.source === 'scan'
                    ? `scanned${e.scanSource === 'veryfi' ? ' (Veryfi)' : ''}${e.scanConfidence ? ` · ${Math.round(e.scanConfidence * 100)}% read confidence` : ''}`
                    : 'entered manually'}
                  {e.paidWith
                    ? ` · ${e.paidWith === 'personal' ? 'personal card — reimbursable' : 'company card'}`
                    : ''}
                </p>
                {trip && (
                  <p className="mt-1 text-xs text-slate-500">
                    Trip: <span className="font-medium">{trip.title}</span> ·{' '}
                    {dateRange(trip.startDate, trip.endDate)}
                  </p>
                )}
                {e.note && <p className="mt-2 text-sm text-slate-600">{e.note}</p>}
              </div>
              <div className="shrink-0 sm:text-right">
                <p
                  className="font-display text-3xl font-extrabold tabular-nums text-slate-900"
                  title={fxAmountTitle(e)}
                >
                  {expenseAmountLabel(e, state.company.currency)}
                </p>
                {e.fx && e.originalAmount != null && (
                  <p className={cn('text-xs', e.fx.estimated ? 'font-semibold text-amber-700' : 'text-slate-400')}>
                    {fxRateLabel(e.fx)}
                    {e.fx.estimated ? ' — confirm the amount before approving' : ''}
                  </p>
                )}
                {items.length > 0 && (
                  <p className="text-xs text-slate-400">
                    {items.length} item{items.length === 1 ? '' : 's'}
                    {e.currency ? ` · in ${e.currency}` : ''}
                  </p>
                )}
              </div>
            </div>
            <AutoApprovedNote e={e} className="mt-4" />
            {e.reviewNote && !e.autoApproved && (
              <p
                className={cn(
                  'mt-4 rounded-xl p-3 text-sm',
                  e.status === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-slate-50 text-slate-600'
                )}
              >
                <span className="font-semibold">
                  {e.status === 'rejected' ? 'Rejection reason' : 'Manager note'}:
                </span>{' '}
                {e.reviewNote}
              </p>
            )}
          </Card>

          {/* items */}
          <Card>
            <h3 className="mb-3 font-display text-lg font-bold text-slate-900">Itemized receipt</h3>
            <ExpenseItemsView e={e} companyCurrency={state.company.currency} />
          </Card>

          {/* receipt */}
          <Card>
            <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-slate-900">
              <Receipt className="h-5 w-5 text-brand-dark dark:text-brand" /> Receipt
            </h3>
            {e.receiptImage && e.receiptImage.startsWith('data:image/') ? (
              <button type="button" onClick={() => setZoom(true)} className="block w-full">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={e.receiptImage}
                  alt="Receipt"
                  className="mx-auto max-h-[28rem] rounded-xl object-contain ring-1 ring-slate-200"
                />
                <span className="mt-2 block text-center text-xs text-slate-400">Click to enlarge</span>
              </button>
            ) : e.receiptKind === 'pdf' ? (
              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <span className="grid h-12 w-10 place-items-center rounded-lg bg-white text-xs font-bold text-red-500 ring-1 ring-slate-200">
                  PDF
                </span>
                <div className="text-sm">
                  <p className="font-medium text-slate-800">{e.receiptName ?? 'receipt.pdf'}</p>
                  {e.receiptImage?.startsWith('data:application/pdf') ? (
                    <a
                      href={e.receiptImage}
                      download={e.receiptName ?? 'receipt.pdf'}
                      className="text-xs font-semibold text-brand-dark hover:underline dark:text-brand"
                    >
                      Download PDF
                    </a>
                  ) : (
                    <p className="text-xs text-slate-400">PDF on file</p>
                  )}
                </div>
              </div>
            ) : e.hasReceipt ? (
              <p className="text-sm text-slate-500">Paper receipt — the employee confirmed they have it.</p>
            ) : (
              <p className="text-sm font-medium text-amber-700">No receipt attached.</p>
            )}
          </Card>

          {/* policy */}
          <Card>
            <h3 className="mb-1 font-display text-lg font-bold text-slate-900">Policy check</h3>
            <p className="mb-3 text-sm text-slate-500">
              {e.city ? `${e.city} — ` : ''}
              {ev.city.label}: meals {money(ev.city.perDiem.meals)}/day · hotel{' '}
              {money(ev.city.perDiem.lodging)}/night · incidentals {money(ev.city.perDiem.incidentals)}/day
              {ev.city.rule?.note ? ` · ${ev.city.rule.note}` : ''}
            </p>
            {ev.status === 'in' ? (
              <p className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700">
                <Check className="h-4 w-4" /> Within policy.
              </p>
            ) : (
              <ul className="space-y-2">
                {ev.notes.map((n) => (
                  <li
                    key={n}
                    className={cn(
                      'flex items-start gap-2 rounded-xl p-3 text-sm',
                      ev.status === 'out' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'
                    )}
                  >
                    <Shield className="mt-0.5 h-4 w-4 shrink-0" /> {n}
                  </li>
                ))}
              </ul>
            )}
            {(needs.bill.length > 0 || lineExplainNeeded > 0) && (
              <div className="mt-3 space-y-1 text-sm">
                {needs.bill.length > 0 && (
                  <p className={e.explanation ? 'text-emerald-600' : 'text-red-600'}>
                    {e.explanation ? '✓' : '✕'} Bill explanation (required for {needs.bill.join(' and ')}){' '}
                    {e.explanation ? 'provided' : 'missing'}
                  </p>
                )}
                {lineExplainNeeded > 0 && (
                  <p
                    className={
                      items.every((li) => !needs.items[li.id] || li.explanation)
                        ? 'text-emerald-600'
                        : 'text-red-600'
                    }
                  >
                    {items.every((li) => !needs.items[li.id] || li.explanation) ? '✓' : '✕'} Item explanations
                    ({Object.values(needs.items)[0]}) for {lineExplainNeeded} item
                    {lineExplainNeeded === 1 ? '' : 's'}
                  </p>
                )}
              </div>
            )}
            {caps.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-xs font-semibold text-slate-400 hover:text-slate-600">
                  Company caps that apply
                </summary>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-slate-500">
                  {caps.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </details>
            )}
          </Card>

          {/* pre-approval */}
          {(pa || near) && (
            <Card>
              <h3 className="mb-3 flex flex-wrap items-center gap-2 font-display text-lg font-bold text-slate-900">
                Pre-approval #{preApprovalRef((pa ?? near)!)} <PreApprovalStatusBadge p={(pa ?? near)!} />
              </h3>
              {(() => {
                const p = (pa ?? near)!;
                const checks = preApprovalChecks(e, p, settings.autoApprove.tolerancePct);
                return (
                  <>
                    <p className="text-sm text-slate-600">
                      <span className="font-semibold">{p.description}</span> · {money2(p.estimate)} ·{' '}
                      {dateRange(p.startDate, p.endDate)}
                      {p.decidedByName ? ` · approved by ${p.decidedByName}` : ''}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">{p.reason}</p>
                    <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
                      {checks.map((c) => (
                        <li
                          key={c.label}
                          className={cn(
                            'flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium',
                            c.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                          )}
                        >
                          {c.ok ? '✓' : '✕'} {c.label}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-400">
                      {pa
                        ? 'Every condition matched, so this expense was approved automatically.'
                        : 'Not matched — the conditions above in red weren’t met, so it needs your decision.'}
                    </p>
                  </>
                );
              })()}
            </Card>
          )}

          {/* history */}
          <Card>
            <h3 className="mb-3 font-display text-lg font-bold text-slate-900">
              {employee?.name.split(' ')[0] ?? 'Employee'}’s expense history
            </h3>
            <div className="mb-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-[11px] text-slate-400">Last 90 days</p>
                <p className="font-display text-lg font-bold text-slate-900">{recent.length}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-[11px] text-slate-400">Approved (90d)</p>
                <p className="font-display text-lg font-bold text-slate-900">
                  {money(Math.round(approvedRecent))}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-[11px] text-slate-400">Rejected (all)</p>
                <p className="font-display text-lg font-bold text-slate-900">{rejectedCount}</p>
              </div>
            </div>
            {others.length === 0 ? (
              <p className="text-sm text-slate-400">No other expenses yet.</p>
            ) : (
              <ul>
                {others.slice(0, 5).map((x) => (
                  <li
                    key={x.id}
                    className="flex items-center justify-between gap-3 border-t border-slate-100 py-2 text-sm first:border-t-0"
                  >
                    <Link href={`/app/expenses/${x.id}`} className="min-w-0 hover:underline">
                      <span className="font-medium text-slate-700">{x.merchant}</span>{' '}
                      <span className="text-xs text-slate-400">
                        {x.category} · {shortDate(x.date)}
                      </span>
                    </Link>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums text-slate-700">{money2(x.amount)}</span>
                      <ExpenseStatusBadge e={x} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* rail */}
        <div className="space-y-6 lg:col-span-1">
          <Card>
            <h3 className="font-display text-lg font-bold text-slate-900">Employee</h3>
            <div className="mt-2 flex items-center gap-3">
              <Avatar name={employee?.name ?? '?'} />
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-800">{employee?.name ?? 'Former employee'}</p>
                <p className="truncate text-xs text-slate-400">
                  {employee?.title} · {employee?.department}
                </p>
                {employee?.email && <p className="truncate text-xs text-slate-400">{employee.email}</p>}
              </div>
            </div>
            {manager && <p className="mt-2 text-xs text-slate-400">Reports to {manager.name}</p>}
          </Card>

          <Card>
            <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-slate-900">
              <Wallet className="h-5 w-5 text-brand-dark dark:text-brand" /> Budget
            </h3>
            {budget ? (
              <>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="truncate text-slate-500">{budget.label}</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={cn('h-full rounded-full', overBudget ? 'bg-amber-500' : 'bg-brand')}
                    style={{ width: `${afterPct}%` }}
                  />
                </div>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Budget</dt>
                    <dd className="tabular-nums text-slate-800">{money(budget.limit)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Used — trips</dt>
                    <dd className="tabular-nums text-slate-800">{money(budget.tripSpend)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Used — expenses</dt>
                    <dd className="tabular-nums text-slate-800">{money(budget.expenseSpend)}</dd>
                  </div>
                  {pending && (
                    <div className="flex justify-between">
                      <dt className="text-slate-500">This expense</dt>
                      <dd className="tabular-nums text-slate-800">{money2(e.amount)}</dd>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-slate-100 pt-1 font-semibold">
                    <dt className="text-slate-600">Remaining{pending ? ' after' : ''}</dt>
                    <dd className={cn('tabular-nums', overBudget ? 'text-amber-600' : 'text-slate-900')}>
                      {money(Math.round(budget.limit - afterUsed))}
                    </dd>
                  </div>
                </dl>
                {overBudget && (
                  <p className="mt-2 text-sm font-medium text-amber-600">Approving puts them over budget.</p>
                )}
              </>
            ) : (
              <p className="text-sm text-slate-400">No budget set for this employee or department.</p>
            )}
          </Card>

          <Card className="lg:sticky lg:top-24">
            {canDecide ? (
              <>
                <h3 className="font-display text-lg font-bold text-slate-900">Your decision</h3>
                <label className="mb-1 mt-3 block text-sm font-medium text-slate-700">
                  Comment <span className="font-normal text-slate-400">(required to reject)</span>
                </label>
                <TextArea
                  value={note}
                  onChange={(v) => {
                    setNote(v);
                    if (rejectError) setRejectError(false);
                  }}
                  placeholder="Optional to approve · required to reject — tell them why and what to fix…"
                />
                {rejectError && (
                  <p className="mt-1 text-xs font-medium text-red-600">
                    Add a reason so {employee?.name.split(' ')[0] ?? 'they'} know what to fix.
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <Button className="flex-1" onClick={() => decide('approved')}>
                    <Check className="h-4 w-4" /> Approve
                  </Button>
                  <Button variant="danger" className="flex-1" onClick={() => decide('rejected')}>
                    Reject
                  </Button>
                </div>
                {ev.status !== 'in' && (
                  <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-700">
                    <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Has policy flags — see Policy check.
                  </p>
                )}
              </>
            ) : (
              <>
                <h3 className="font-display text-lg font-bold text-slate-900">Status</h3>
                <div className="mt-2">
                  <ExpenseStatusBadge e={e} />
                </div>
              </>
            )}
            <ol className="mt-4 space-y-3 border-t border-slate-100 pt-4">
              {trail.map((t, i) => (
                <li key={i} className="flex gap-2.5 text-sm">
                  <span
                    className={cn(
                      'mt-1 h-2.5 w-2.5 shrink-0 rounded-full',
                      t.kind === 'rejected'
                        ? 'bg-red-500'
                        : t.kind === 'auto_approved'
                          ? 'bg-brand'
                          : t.kind === 'submitted'
                            ? 'bg-slate-300'
                            : 'bg-emerald-500'
                    )}
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1 font-medium text-slate-700">
                      {t.kind === 'auto_approved' && (
                        <Sparkles className="h-3.5 w-3.5 text-brand-dark dark:text-brand" />
                      )}
                      {t.label}
                    </span>
                    <span className="block text-xs text-slate-400">{fmtAt(t.at)}</span>
                    {t.note && <span className="mt-0.5 block text-xs text-slate-500">“{t.note}”</span>}
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      {zoom && e.receiptImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setZoom(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={e.receiptImage}
            alt="Receipt"
            className="max-h-[92vh] max-w-full rounded-xl bg-white p-1 shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
