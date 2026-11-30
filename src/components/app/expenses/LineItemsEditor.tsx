'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/components/app/ui';
import { Check, Shield } from '@/components/icons';
import { money2 } from '@/lib/format';
import type { ExpenseLineItem } from '@/lib/types';
import { isFilledLine, newLineItem, parseAmount, round2, type Reconciliation } from '@/lib/expenseRules';
import { ConfidenceChip, TextArea } from './ExpenseBits';

/**
 * A numeric cell that keeps the user's raw text while typing ("12.", "0.0")
 * and commits the parsed number upward. Re-syncs when the value changes from
 * outside (e.g. a recalculated total).
 */
function NumCell({
  value,
  onCommit,
  prefix,
  className,
  ariaLabel,
  allowNegative,
}: {
  value: number;
  onCommit: (n: number) => void;
  prefix?: string;
  className?: string;
  ariaLabel: string;
  allowNegative?: boolean;
}) {
  const [text, setText] = useState(value ? String(value) : '');
  useEffect(() => {
    if (round2(parseAmount(text)) !== round2(value)) setText(value ? String(value) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <span className={cn('relative block', className)}>
      {prefix && (
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-slate-400">
          {prefix}
        </span>
      )}
      <input
        inputMode="decimal"
        aria-label={ariaLabel}
        value={text}
        placeholder="0.00"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const raw = e.target.value.replace(allowNegative ? /[^0-9.,\-]/g : /[^0-9.,]/g, '');
          setText(raw);
          onCommit(round2(parseAmount(raw)));
        }}
        className={cn(
          'w-full rounded-lg border border-slate-300 bg-white py-2 pr-2.5 text-right text-sm tabular-nums text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20',
          prefix ? 'pl-6' : 'pl-2.5'
        )}
      />
    </span>
  );
}

export function LineItemsEditor({
  items,
  onItems,
  tax,
  tip,
  adjustments,
  onTax,
  onTip,
  onAdjustments,
  recon,
  receiptSubtotal,
  requiredExplanations,
  onUseComputedTotal,
  scanned,
}: {
  items: ExpenseLineItem[];
  onItems: (items: ExpenseLineItem[]) => void;
  tax: string;
  tip: string;
  adjustments: string;
  onTax: (v: string) => void;
  onTip: (v: string) => void;
  onAdjustments: (v: string) => void;
  recon: Reconciliation;
  receiptSubtotal?: number;
  /** line id → why its explanation is required */
  requiredExplanations: Record<string, string>;
  onUseComputedTotal: () => void;
  scanned?: boolean;
}) {
  // Which lines have their explanation box open (optional explanations).
  const [openExp, setOpenExp] = useState<Record<string, boolean>>({});

  const patch = (id: string, p: Partial<ExpenseLineItem>) =>
    onItems(items.map((li) => (li.id === id ? { ...li, ...p } : li)));
  const setQtyOrPrice = (li: ExpenseLineItem, p: { quantity?: number; unitPrice?: number }) => {
    const quantity = p.quantity ?? li.quantity;
    const unitPrice = p.unitPrice ?? li.unitPrice;
    patch(li.id, { ...p, total: round2((quantity || 0) * (unitPrice || 0)), confidence: undefined });
  };
  const remove = (id: string) => onItems(items.filter((li) => li.id !== id));
  const add = () => onItems([...items, newLineItem()]);

  const filled = items.filter(isFilledLine);

  return (
    <div>
      {/* column header (desktop) */}
      <div className="hidden grid-cols-[1fr_64px_104px_112px_32px] gap-2 px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:grid">
        <span>Item</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Unit price</span>
        <span className="text-right">Line total</span>
        <span />
      </div>

      <div className="space-y-2">
        {items.map((li, idx) => {
          const need = requiredExplanations[li.id];
          const showExp = !!need || openExp[li.id] || !!li.explanation;
          const missing = !!need && !li.explanation?.trim();
          return (
            <div
              key={li.id}
              className={cn(
                'rounded-xl border p-2.5 sm:border-0 sm:p-0',
                missing ? 'border-red-200' : 'border-slate-200'
              )}
            >
              <div className="grid grid-cols-[1fr_32px] gap-2 sm:grid-cols-[1fr_64px_104px_112px_32px] sm:items-center">
                <div className="relative">
                  <input
                    aria-label={`Item ${idx + 1} description`}
                    value={li.description}
                    onChange={(e) => patch(li.id, { description: e.target.value })}
                    placeholder={idx === 0 ? 'e.g. Chicken sandwich' : 'Item'}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => remove(li.id)}
                  aria-label="Remove item"
                  className="grid h-9 w-8 place-items-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 sm:order-last"
                >
                  ✕
                </button>
                <div className="col-span-2 grid grid-cols-[64px_1fr_1fr] gap-2 sm:col-span-1 sm:contents">
                  <NumCell
                    ariaLabel="Quantity"
                    value={li.quantity}
                    onCommit={(n) => setQtyOrPrice(li, { quantity: n })}
                  />
                  <NumCell
                    ariaLabel="Unit price"
                    prefix="$"
                    allowNegative
                    value={li.unitPrice}
                    onCommit={(n) => setQtyOrPrice(li, { unitPrice: n })}
                  />
                  <NumCell
                    ariaLabel="Line total"
                    prefix="$"
                    allowNegative
                    value={li.total}
                    onCommit={(n) =>
                      patch(li.id, {
                        total: n,
                        unitPrice: li.quantity ? round2(n / li.quantity) : n,
                        confidence: undefined,
                      })
                    }
                  />
                </div>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5">
                <ConfidenceChip confidence={li.confidence} />
                {!showExp && (
                  <button
                    type="button"
                    onClick={() => setOpenExp((o) => ({ ...o, [li.id]: true }))}
                    className="text-xs font-medium text-red-600 hover:underline"
                  >
                    + Add explanation
                  </button>
                )}
                {need && (
                  <span className="text-xs font-semibold text-red-600">Explanation required ({need})</span>
                )}
              </div>
              {showExp && (
                <div className="mt-1.5">
                  <TextArea
                    tone="red"
                    rows={2}
                    value={li.explanation ?? ''}
                    onChange={(v) => patch(li.id, { explanation: v })}
                    placeholder="Why was this item needed?"
                  />
                  {!need && (
                    <button
                      type="button"
                      onClick={() => {
                        patch(li.id, { explanation: undefined });
                        setOpenExp((o) => ({ ...o, [li.id]: false }));
                      }}
                      className="mt-0.5 text-xs text-slate-400 hover:text-slate-600"
                    >
                      Remove explanation
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={add}
        className="mt-2.5 w-full rounded-xl border border-dashed border-slate-300 py-2 text-sm font-semibold text-brand-dark transition hover:border-brand hover:bg-brand/5 dark:text-brand"
      >
        + Add item
      </button>

      {/* totals */}
      <div className="mt-4 rounded-xl bg-slate-50 p-3.5 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-slate-500">
            Items subtotal{' '}
            <span className="text-slate-400">
              ({filled.length} item{filled.length === 1 ? '' : 's'})
            </span>
          </span>
          <span className="font-semibold tabular-nums text-slate-800">{money2(recon.itemsSum)}</span>
        </div>
        {receiptSubtotal != null && recon.subtotalDiff != null && Math.abs(recon.subtotalDiff) > 0.02 && (
          <p className="mt-1 text-xs font-medium text-amber-700">
            The receipt’s printed subtotal is {money2(receiptSubtotal)} — your items are{' '}
            {money2(Math.abs(recon.subtotalDiff))} {recon.subtotalDiff > 0 ? 'short' : 'over'}. A line may be
            missing or misread.
          </p>
        )}
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-500">Tax</span>
            <NumCell
              ariaLabel="Tax"
              prefix="$"
              value={parseAmount(tax)}
              onCommit={(n) => onTax(n ? String(n) : '')}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-500">Tip</span>
            <NumCell
              ariaLabel="Tip"
              prefix="$"
              value={parseAmount(tip)}
              onCommit={(n) => onTip(n ? String(n) : '')}
            />
          </label>
          <label className="block">
            <span
              className="mb-1 block text-xs text-slate-500"
              title="Service charges or fees (+), discounts (−)"
            >
              Fees / discounts
            </span>
            <NumCell
              ariaLabel="Fees or discounts"
              prefix="$"
              allowNegative
              value={parseAmount(adjustments)}
              onCommit={(n) => onAdjustments(n ? String(n) : '')}
            />
          </label>
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-slate-200 pt-2.5">
          <span className="text-slate-500">Items + tax + tip</span>
          <span className="font-semibold tabular-nums text-slate-800">{money2(recon.computed)}</span>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="text-slate-500">Bill total</span>
          <span className="font-display text-base font-bold tabular-nums text-slate-900">
            {recon.total ? money2(recon.total) : '—'}
          </span>
        </div>

        {filled.length > 0 &&
          (recon.ok ? (
            <p className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
              <Check className="h-3.5 w-3.5" /> Items add up to the total
              {scanned ? ' — every price checked' : ''}.
            </p>
          ) : (
            <div className="mt-2.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-700">
              <p className="flex items-start gap-1.5 font-semibold">
                <Shield className="mt-px h-3.5 w-3.5 shrink-0" />
                Items don’t add up to the total — check
              </p>
              <p className="mt-0.5 pl-5">
                {recon.diff > 0
                  ? `${money2(recon.diff)} of the bill isn’t covered by an item, tax or tip.`
                  : `The items come to ${money2(-recon.diff)} more than the bill.`}{' '}
                Fix a price, add the missing line, or{' '}
                {recon.computed > 0 && (
                  <button
                    type="button"
                    onClick={onUseComputedTotal}
                    className="font-semibold underline underline-offset-2"
                  >
                    set the total to {money2(recon.computed)}
                  </button>
                )}
                .
              </p>
            </div>
          ))}
      </div>
    </div>
  );
}
