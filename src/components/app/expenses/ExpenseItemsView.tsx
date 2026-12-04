'use client';

import { Check, Shield } from '@/components/icons';
import { expenseAmountLabel, formatMoney } from '@/lib/fx';
import type { Expense } from '@/lib/types';
import { reconcile } from '@/lib/expenseRules';
import { ConfidenceChip, RedExplanation } from './ExpenseBits';

/**
 * Read-only itemized receipt: every line, explanations in red under their
 * line, then subtotal / tax / tip / total and whether it all reconciles.
 */
export function ExpenseItemsView({ e, companyCurrency = 'USD' }: { e: Expense; companyCurrency?: string }) {
  const items = e.lineItems ?? [];
  const recon = reconcile(e);
  // Items, tax and tip are in the receipt's currency.
  const cur = e.currency && e.originalAmount != null ? e.currency : companyCurrency;
  const money2 = (n: number) => formatMoney(n, cur);
  return (
    <div>
      {items.length === 0 ? (
        <p className="text-sm text-slate-400">Not itemized — entered as a single amount.</p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200">
          <div className="hidden grid-cols-[1fr_56px_96px_96px] gap-3 bg-slate-50 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:grid">
            <span>Item</span>
            <span className="text-right">Qty</span>
            <span className="text-right">Unit</span>
            <span className="text-right">Total</span>
          </div>
          <ul>
            {items.map((li) => (
              <li key={li.id} className="border-t border-slate-100 px-3.5 py-2.5 first:border-t-0">
                <div className="grid grid-cols-[1fr_auto] gap-x-3 sm:grid-cols-[1fr_56px_96px_96px]">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-800">{li.description || 'Item'}</p>
                    <p className="text-xs text-slate-400 sm:hidden">
                      {li.quantity} × {money2(li.unitPrice)}
                    </p>
                  </div>
                  <span className="hidden text-right text-sm tabular-nums text-slate-500 sm:block">
                    {li.quantity}
                  </span>
                  <span className="hidden text-right text-sm tabular-nums text-slate-500 sm:block">
                    {money2(li.unitPrice)}
                  </span>
                  <span className="text-right text-sm font-semibold tabular-nums text-slate-900">
                    {money2(li.total)}
                  </span>
                </div>
                {li.confidence != null && (
                  <div className="mt-1">
                    <ConfidenceChip confidence={li.confidence} />
                  </div>
                )}
                <RedExplanation text={li.explanation} className="mt-1 text-[13px]" />
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 space-y-1 text-sm">
        {items.length > 0 && (
          <>
            <Row label="Items subtotal" value={money2(recon.itemsSum)} />
            {recon.tax !== 0 && <Row label="Tax" value={money2(recon.tax)} />}
            {recon.tip !== 0 && <Row label="Tip" value={money2(recon.tip)} />}
            {recon.adjustments !== 0 && <Row label="Fees / discounts" value={money2(recon.adjustments)} />}
          </>
        )}
        <div className="flex items-center justify-between border-t border-slate-100 pt-1.5">
          <span className="font-semibold text-slate-700">Bill total</span>
          <span className="font-display text-lg font-bold tabular-nums text-slate-900">
            {expenseAmountLabel(e, companyCurrency)}
          </span>
        </div>
      </div>
      {items.length > 0 &&
        (recon.ok ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-600">
            <Check className="h-3.5 w-3.5" /> Items + tax + tip add up to the bill total.
          </p>
        ) : (
          <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
            <Shield className="mt-px h-3.5 w-3.5 shrink-0" /> {recon.message}
          </p>
        ))}
      <RedExplanation text={e.explanation} className="mt-3 rounded-lg bg-red-50 px-3 py-2" />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-slate-500">{label}</span>
      <span className="tabular-nums text-slate-700">{value}</span>
    </div>
  );
}
