'use client';

import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Badge, Button, Card, cn } from '@/components/app/ui';
import { Check, Receipt } from '@/components/icons';
import { shortDate } from '@/lib/format';
import { expenseAmountLabel, fxAmountTitle } from '@/lib/fx';
import type { Expense } from '@/lib/types';
import { evaluateExpenseFull, expenseRef, isFilledLine } from '@/lib/expenseRules';
import { hasExpensePolicies } from '@/lib/expensePolicy';
import { AutoApprovedNote, ExpenseStatusBadge, PolicyPill } from './ExpenseBits';

const BTN =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-all';

/** The expenses list — responsive rows (no sideways scrolling on phones). */
export function ExpenseList({
  expenses,
  showPerson,
  showPosting,
  canReview,
}: {
  expenses: Expense[];
  showPerson: boolean;
  showPosting: boolean;
  canReview: (userId: string) => boolean;
}) {
  const { state, userById, syncExpense, reviewExpense } = useStore();
  const policiesOn = hasExpensePolicies(state.policies) || !!state.expenseSettings;

  return (
    <Card pad={false} className="overflow-hidden">
      <ul>
        {expenses.map((e) => {
          const ev = evaluateExpenseFull(e, state);
          const items = (e.lineItems ?? []).filter(isFilledLine);
          const explained = !!e.explanation || items.some((li) => li.explanation);
          const reviewable = canReview(e.userId) && e.status === 'submitted';
          return (
            <li key={e.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:px-6 border-t border-slate-100 first:border-t-0">
              <Link
                href={`/app/expenses/${e.id}`}
                className="hidden shrink-0 sm:block"
                aria-label={`Open ${e.merchant}`}
              >
                {e.receiptImage && e.receiptImage.startsWith('data:image/') ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={e.receiptImage}
                    alt=""
                    className="h-12 w-10 rounded-lg object-cover ring-1 ring-slate-200"
                  />
                ) : (
                  <span className="grid h-12 w-10 place-items-center rounded-lg bg-slate-100 text-slate-400">
                    {e.receiptKind === 'pdf' ? (
                      <span className="text-[10px] font-bold text-red-500">PDF</span>
                    ) : (
                      <Receipt className="h-5 w-5" />
                    )}
                  </span>
                )}
              </Link>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link
                    href={`/app/expenses/${e.id}`}
                    className="font-semibold text-slate-900 hover:text-brand-dark hover:underline dark:hover:text-brand"
                  >
                    {e.merchant}
                  </Link>
                  <span className="font-mono text-[11px] text-slate-400">#{expenseRef(e)}</span>
                  <ExpenseStatusBadge e={e} />
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  {showPerson && (
                    <span className="font-medium text-slate-600">
                      {userById(e.userId)?.name ?? 'Former employee'} ·{' '}
                    </span>
                  )}
                  {e.category} · {shortDate(e.date)}
                  {e.city ? ` · ${e.city.split(',')[0]}` : ''}
                  {e.note ? ` · ${e.note}` : ''}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  {items.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                      {items.length} item{items.length === 1 ? '' : 's'}
                      {!ev.recon.ok && <span className="text-red-600"> · don’t add up</span>}
                    </span>
                  )}
                  {explained && (
                    <span className="text-[11px] font-semibold text-red-600">Has explanation</span>
                  )}
                  {!e.hasReceipt && <span className="text-xs font-medium text-amber-600">No receipt</span>}
                  {policiesOn && !e.autoApproved && <PolicyPill status={ev.status} notes={ev.notes} />}
                </div>
                <AutoApprovedNote e={e} compact className="mt-1" />
                {e.reviewNote && (
                  <p className="mt-1 text-xs text-slate-500">
                    <span className="font-semibold">
                      {e.status === 'rejected' ? 'Rejected' : 'Manager note'}:
                    </span>{' '}
                    {e.reviewNote}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-between gap-3 sm:flex-col sm:items-end">
                <p
                  className="font-display text-lg font-bold tabular-nums text-slate-900"
                  title={fxAmountTitle(e)}
                >
                  {expenseAmountLabel(e, state.company.currency)}
                </p>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {reviewable ? (
                    <Link
                      href={`/app/expenses/${e.id}`}
                      className={cn(BTN, 'bg-brand text-navy-deep shadow-sm hover:brightness-95')}
                    >
                      Review &amp; decide
                    </Link>
                  ) : (
                    <Link
                      href={`/app/expenses/${e.id}`}
                      className={cn(BTN, 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}
                    >
                      View
                    </Link>
                  )}
                  {canReview(e.userId) && e.status === 'approved' && (
                    <Button size="sm" variant="ghost" onClick={() => reviewExpense(e.id, 'reimbursed')}>
                      Mark reimbursed
                    </Button>
                  )}
                </div>
                {showPosting &&
                  (e.synced ? (
                    <Badge color="green">
                      <Check className="h-3 w-3" /> Posted ·{' '}
                      {(e.glCode ?? state.accountingMap[e.category] ?? '').split(' ')[0]}
                    </Badge>
                  ) : e.status === 'approved' || e.status === 'reimbursed' ? (
                    <button
                      onClick={() => syncExpense(e.id)}
                      className="text-xs font-semibold text-brand-dark hover:underline dark:text-brand"
                    >
                      Post to {state.accountingMap[e.category]?.split(' ')[0] ?? 'GL'}
                    </button>
                  ) : null)}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
