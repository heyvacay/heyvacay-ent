'use client';

import { useState } from 'react';
import { pointsFor } from '@/lib/rewards';
import { Sparkles } from '@/components/icons';

const PRESETS = [250, 1_000, 2_500, 10_000];
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const cents = (pts: number) =>
  `$${(pts / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * "What would I earn?" — runs the exact same `pointsFor` the booking flow uses,
 * so the number shown here is the number that posts to a traveler's balance.
 */
export function RewardsEstimator() {
  const [spend, setSpend] = useState(1_000);
  const points = pointsFor({ type: 'hotel', marketPrice: spend, price: spend });

  return (
    <div className="rounded-3xl border border-brand/25 bg-surface/80 p-6 shadow-card sm:p-8">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-brand">
        <Sparkles className="h-4 w-4" /> Points estimator
      </p>
      <h3 className="mt-3 font-display text-2xl font-bold text-white">
        What would a trip earn?
      </h3>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        Enter what a hotel or flight booking costs. This uses the same formula the
        app uses when your booking confirms.
      </p>

      <div className="mt-5 flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setSpend(p)}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
              spend === p
                ? 'bg-brand text-navy-deep'
                : 'border border-line bg-white/5 text-mist hover:bg-white/10'
            }`}
          >
            {money(p)}
          </button>
        ))}
      </div>

      <label className="mt-4 block text-xs font-medium text-muted" htmlFor="rw-spend">
        Or enter a trip cost
      </label>
      <div className="relative mt-1.5">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted">
          $
        </span>
        <input
          id="rw-spend"
          type="text"
          inputMode="numeric"
          value={spend ? spend.toLocaleString('en-US') : ''}
          onChange={(e) => setSpend(Math.min(10_000_000, Number(e.target.value.replace(/[^0-9]/g, '')) || 0))}
          onFocus={(e) => e.currentTarget.select()}
          placeholder="1,000"
          className="w-full rounded-xl border border-line bg-navy/70 px-3.5 py-3 pl-7 text-base font-semibold text-white outline-none placeholder:text-muted/60 focus:border-brand/60 focus:ring-2 focus:ring-brand/20"
        />
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-brand/30 bg-brand-soft p-4">
          <p className="text-xs uppercase tracking-wide text-muted">You earn</p>
          <p className="mt-1 font-display text-3xl font-extrabold text-brand">
            {points.toLocaleString('en-US')}
          </p>
          <p className="text-xs text-muted">points</p>
        </div>
        <div className="rounded-2xl border border-line bg-navy/60 p-4">
          <p className="text-xs uppercase tracking-wide text-muted">Worth</p>
          <p className="mt-1 font-display text-3xl font-extrabold text-white">{cents(points)}</p>
          <p className="text-xs text-muted">toward personal travel</p>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">
        0.25% of {money(spend)} = {cents(points)} = {points.toLocaleString('en-US')} points (1 point = 1¢).
      </p>
    </div>
  );
}
