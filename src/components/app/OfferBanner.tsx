'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useStore } from '@/lib/store';
import type { AutoBookResult } from '@/lib/approvalBooking';
import { Check } from '@/components/icons';
import { Button } from '@/components/app/ui';
import { BookingChat } from '@/components/app/BookingChat';
import { money } from '@/lib/format';
import { Sparkles } from '@/components/icons';

/**
 * Shows the traveler any manager counter-offers ("approve if changed") waiting
 * on them, with the manager's message and accept / decline. Renders nothing
 * when there are none.
 */
export function OfferBanner() {
  const { state, activeUser, respondOffer } = useStore();
  // Accepted offers being booked (or just booked) in this view.
  const [runs, setRuns] = useState<Record<string, { title: string; room?: string; by: string; res?: AutoBookResult }>>({});

  const offers = state.bookings.filter(
    (b) => b.travelerId === activeUser.id && b.offer?.status === 'offered' && !runs[b.id]
  );
  const runList = Object.entries(runs);
  if (offers.length === 0 && runList.length === 0) return null;

  const accept = async (id: string, title: string, room: string | undefined, by: string) => {
    setRuns((r) => ({ ...r, [id]: { title, room, by } }));
    const res = await respondOffer(id, true);
    setRuns((r) => ({ ...r, [id]: { title, room, by, res: res ?? { status: 'error', message: 'This offer is no longer open.' } } }));
  };

  return (
    <div className="mb-6 space-y-3">
      {runList.map(([id, run]) => {
        const res = run.res;
        const ok = res && (res.status === 'booked' || res.status === 'live_off');
        const msg = !res
          ? `Booking ${run.room ?? 'the new room'}…`
          : res.status === 'booked' || res.status === 'live_off'
            ? `Booked — ${run.room ?? 'your updated room'}${res.status === 'booked' ? ` at ${money(res.amount)}` : ''}. Your confirmation is on its way by email.`
            : res.status === 'price_changed'
              ? `The hotel's price moved to ${money(res.newAmount)} since ${run.by} proposed it — sent back to ${run.by} to re-confirm. Nothing was charged.`
              : res.status === 'unavailable'
                ? `That room was just taken — ${run.by} will pick another. Nothing was charged.`
                : res.status === 'needs_details'
                  ? res.message || 'Add your travel profile details so we can finish the booking.'
                  : res.status === 'needs_payment'
                    ? `The company card couldn't be charged — ${run.by} has been asked to sort it out.`
                    : res.message || `The booking didn't complete — ${run.by} has been notified.`;
        return (
          <div
            key={id}
            role="status"
            className={`flex items-start gap-3 rounded-2xl border p-4 text-sm ${
              !res ? 'border-brand/30 bg-brand/5' : ok ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40' : 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
            }`}
          >
            {!res ? (
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-brand-dark" />
            ) : ok ? (
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            )}
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">{run.title}</p>
              <p className="text-slate-600">{msg}</p>
            </div>
            {res && (
              <button
                type="button"
                onClick={() => setRuns((r) => { const n = { ...r }; delete n[id]; return n; })}
                className="text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                Dismiss
              </button>
            )}
          </div>
        );
      })}
      {offers.map((b) => {
        const o = b.offer!;
        const oldPrice = o.oldPrice ?? b.price;
        const saving =
          o.newPrice != null && oldPrice > o.newPrice ? oldPrice - o.newPrice : 0;
        const extra =
          o.newPrice != null && o.newPrice > oldPrice ? o.newPrice - oldPrice : 0;
        return (
          <div key={b.id} className="overflow-hidden rounded-2xl border border-brand/30 bg-brand/5">
            <div className="p-5">
              <p className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-brand-dark" /> {o.by} proposed a change to your trip
              </p>
              <p className="mt-1 text-sm font-semibold text-slate-700">{b.title}</p>
              <p className="mt-1 text-sm text-slate-600">{o.note}</p>

              {/* full before → after summary */}
              <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="grid sm:grid-cols-2">
                  {/* before */}
                  <div className="border-b border-slate-100 p-4 sm:border-b-0 sm:border-r">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Current
                    </p>
                    {b.images?.[0] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={b.images[0]}
                        alt=""
                        className="mt-2 h-28 w-full rounded-lg object-cover"
                      />
                    )}
                    <p className="mt-2 text-sm font-medium text-slate-800">
                      {o.oldRoomType ?? b.roomType ?? 'Your room'}
                    </p>
                    <p className="text-sm text-slate-500">{money(oldPrice)} total</p>
                  </div>
                  {/* after */}
                  <div className="bg-brand/5 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">
                      Proposed
                    </p>
                    {(o.newImage || b.images?.[0]) && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={o.newImage || b.images![0]}
                        alt=""
                        className="mt-2 h-28 w-full rounded-lg object-cover"
                      />
                    )}
                    <p className="mt-2 text-sm font-medium text-slate-800">
                      {o.newRoomType ?? o.oldRoomType ?? b.roomType ?? 'Updated room'}
                    </p>
                    <p className="text-sm text-slate-500">
                      {money(o.newPrice ?? oldPrice)} total
                      {saving > 0 && (
                        <span className="ml-1 font-semibold text-emerald-600">
                          · saves {money(saving)}
                        </span>
                      )}
                      {extra > 0 && (
                        <span className="ml-1 font-semibold text-amber-600">
                          · +{money(extra)}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex gap-2">
                <Button size="sm" onClick={() => accept(b.id, b.title, o.newRoomType ?? b.roomType, o.by)}>
                  Accept {saving > 0 ? `& save ${money(saving)}` : 'offer'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => respondOffer(b.id, false)}>
                  Decline
                </Button>
              </div>
              <div className="mt-3 sm:max-w-md">
                <BookingChat bookingId={b.id} role="traveler" />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
