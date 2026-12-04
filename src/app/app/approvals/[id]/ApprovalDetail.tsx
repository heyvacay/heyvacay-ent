'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { pendingKey, usePendingApprovals } from '@/lib/pendingApprovals';
import {
  ApprovalUndoBanner,
  InlineApprovalCountdown,
  useInlineApproval,
} from '@/components/app/ApprovalUndo';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  cn,
} from '@/components/app/ui';
import { money, num, dateRange } from '@/lib/format';
import { companyTimeZone } from '@/lib/dates';
import { bookingSpendDay, budgetWindow } from '@/lib/budgetPeriod';
import { sendEmail } from '@/lib/email';
import { notifyChat } from '@/lib/notify';
import { BookingChat } from '@/components/app/BookingChat';
import { CustomFieldsSummary } from '@/components/app/CheckoutFields';
import { getHotelDetail, type HotelDetailData } from '@/lib/search';
import { buildPrebookPayload, splitName } from '@/lib/liveBooking';
import type { Booking, LiveBookingContext } from '@/lib/types';
import {
  defaultSelection,
  resolveLeaf,
  sumPayAtProperty,
  toTitleCase,
  type UiRoom,
} from '@/lib/hotelRooms';
import { Shield, Check, Gift, Wallet, BookingTypeIcon } from '@/components/icons';

/**
 * Live supplier payload for booking `room` in place of the traveler's pick —
 * the same snapshot a traveler's own approval request carries — so accepting
 * a counter-offer really books the proposed room.
 */
function roomLiveContext(
  room: UiRoom,
  detail: HotelDetailData,
  b: Booking,
  traveler?: { name: string; email: string }
): LiveBookingContext | undefined {
  const leaf = resolveLeaf(room, defaultSelection(room));
  const rate = leaf?.meal.rateRef;
  if (!rate?.book_hash || !b.hid) return undefined;
  const allIn = Math.ceil((rate.price || 0) + sumPayAtProperty(rate.taxes_fees));
  const prev = b.liveContext?.kind === 'hotel' ? b.liveContext : undefined;
  const adults = Number((prev?.prebook as { adults?: number } | undefined)?.adults) || 1;
  const name = splitName(b.guestName || traveler?.name || '');
  try {
    return {
      kind: 'hotel',
      prebook: buildPrebookPayload({
        hid: b.hid,
        detail,
        rate: {
          roomTitle: room.roomTitle,
          bookHash: rate.book_hash,
          price: allIn,
          perNight: 0,
          refund: '',
          meal: leaf?.meal.label ?? '',
          policy: 'in',
          policyNotes: [],
          points: 0,
          rateRaw: rate.raw,
          roomCapacity: room.capacity,
          roomImages: room.images,
          roomAmenities: room.amenities,
          currency: rate.currency,
        },
        checkin: b.startDate,
        checkout: b.endDate,
        adults,
      }),
      bookHash: rate.book_hash,
      amount: allIn,
      currency: rate.currency || 'USD',
      guest: prev?.guest ?? {
        firstName: name.firstName,
        lastName: name.lastName,
        email: traveler?.email ?? '',
      },
    };
  } catch {
    return undefined;
  }
}

/** Representative all-in total for a room (default bed/refund/meal). */
function roomAllIn(room: UiRoom): { title: string; price: number; image?: string } | null {
  const sel = defaultSelection(room);
  const leaf = resolveLeaf(room, sel);
  const rate = leaf?.meal.rateRef;
  if (!rate) return null;
  const pap = sumPayAtProperty(rate.taxes_fees);
  return {
    title: toTitleCase(room.roomTitle),
    price: Math.ceil((rate.price || 0) + pap),
    image: room.images[0],
  };
}

export default function ApprovalDetail({ id }: { id: string }) {
  const { state, userById, spentForScope, declineBooking, proposeChange, activeUser } = useStore();
  const { approveWithUndo } = usePendingApprovals();
  const [note, setNote] = useState('');
  const [noteVisible, setNoteVisible] = useState(true);
  const [done, setDone] = useState<null | 'declined' | 'offered'>(null);
  const [declineError, setDeclineError] = useState<string | null>(null);
  // Approving starts a 10s undo window (see lib/pendingApprovals). The entry
  // lives above the page, so it keeps counting — and books — if the manager
  // navigates away; this page shows its countdown/outcome inline.
  const approval = useInlineApproval(pendingKey('booking', id));
  const entry = approval.entry;
  const counting = entry?.status === 'counting';
  const autoBooking = entry?.status === 'running';
  const outcome = entry?.status === 'done' ? (entry.bookingResult ?? null) : null;
  // "Approve if changed" counter-offer form.
  const [offerMode, setOfferMode] = useState(false);
  const [offer, setOffer] = useState({ note: '', newRoomType: '', newPrice: 0, newImage: '' });
  const [rooms, setRooms] = useState<UiRoom[] | null>(null);
  const [hotelDetail, setHotelDetail] = useState<HotelDetailData | null>(null);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [popupDismissed, setPopupDismissed] = useState(false);

  // Load the hotel's real room options up front for a pending hotel booking —
  // both to power "approve if changed" and to proactively spot a cheaper room
  // the manager can swap in.
  const b0 = state.bookings.find((x) => x.id === id);
  useEffect(() => {
    if (rooms !== null || !b0 || b0.type !== 'hotel' || !b0.hid || b0.status !== 'pending_approval')
      return;
    setLoadingRooms(true);
    getHotelDetail({ hid: b0.hid, checkin: b0.startDate, checkout: b0.endDate, adults: 1 })
      .then((d) => {
        setHotelDetail(d);
        setRooms(d.uiRooms);
      })
      .catch(() => setRooms([]))
      .finally(() => setLoadingRooms(false));
  }, [rooms, b0]);

  const b = state.bookings.find((x) => x.id === id);

  if (!b) {
    return (
      <div>
        <Link href="/app/approvals" className="text-sm font-medium text-brand-dark hover:underline">
          ← Back to approvals
        </Link>
        <div className="mt-4">
          <EmptyState title="Trip not found" sub="It may have been removed." />
        </div>
      </div>
    );
  }

  const traveler = userById(b.travelerId);
  // Who's travelling: the custom guest name if set, else the matched employee.
  const travelerName = b.guestName || traveler?.name;
  const booker = userById(b.bookedById);
  const empBudget = state.budgets.find(
    (x) => x.scope === 'employee' && x.refId === b.travelerId
  );
  const deptBudget = state.budgets.find(
    (x) => x.scope === 'department' && x.refId === b.department
  );
  const budget = empBudget ?? deptBudget;
  // Period spend so far, excluding this request (it's added on top below) so
  // a pending trip isn't counted twice.
  const scopeSpent = empBudget
    ? spentForScope('employee', b.travelerId)
    : spentForScope('department', b.department);
  const tz = companyTimeZone(state.company);
  const win = budget ? budgetWindow(budget.period, Date.now(), tz) : null;
  const day = bookingSpendDay(b, tz);
  const selfCounted = !!win && b.status !== 'cancelled' && day >= win.start && day < win.end;
  const spent = Math.max(0, scopeSpent - (selfCounted ? b.price : 0));
  const afterPct =
    budget && budget.limit > 0
      ? Math.min(100, Math.round(((spent + b.price) / budget.limit) * 100))
      : null;
  const overBudget = budget ? spent + b.price > budget.limit : false;

  const priceHoldNote =
    b.type === 'hotel'
      ? b.freeCancellation
        ? 'Free-cancellation rate — the price is held by the reservation. If you decline, it cancels at no cost before the deadline.'
        : 'Non-refundable rate — live supplier pricing cannot be held, so the fare is re-confirmed the moment you approve. If it has moved materially, the traveler is asked to re-confirm before it books.'
      : b.type === 'rideshare'
        ? 'Ride fares are estimates — the provider sets the final fare at dispatch. Approving books the ride under the company account.'
        : 'Airfare is re-priced at ticketing — approve promptly to lock the quoted fare; a material change bounces back to the traveler.';

  const decide = (kind: 'approved' | 'declined') => {
    const comment = note.trim() || undefined;
    if (kind === 'declined') {
      // A decline must carry a reason — the traveler always sees it.
      const reason = note.trim();
      if (!reason) {
        setDeclineError('Please add a reason for declining. The traveler will see it so they know what to change.');
        return;
      }
      declineBooking(b.id, reason);
      setDone('declined');
      if (traveler?.email) {
        sendEmail('approvalDecided', traveler.email, {
          travelerName: travelerName ?? traveler.name,
          title: b.title,
          approved: false,
          note: reason,
        });
      }
      notifyChat(
        state.company.id,
        { kind: 'approval_decided', approved: false, traveler: travelerName ?? traveler?.name, title: b.title, note: reason },
        `${b.id}:declined`
      );
      return;
    }

    // Approve → start the 10-second undo window. When it runs out, the REAL
    // supplier booking runs (unattended, via the service account) and the
    // traveler is emailed — exactly as before. Undo leaves the trip pending.
    approveWithUndo({
      kind: 'booking',
      id: b.id,
      title: b.title,
      subtitle: travelerName,
      href: `/app/approvals/${b.id}`,
      note: comment,
      noteVisible,
    });
  };

  const sendOffer = () => {
    if (!offer.note.trim() && !offer.newRoomType.trim() && !offer.newPrice) return;
    // The proposed room's live payload, so the traveler's "Accept" books it.
    const room = offer.newRoomType
      ? rooms?.find((r) => roomAllIn(r)?.title === offer.newRoomType)
      : undefined;
    const trav = userById(b.travelerId);
    const newLiveContext =
      room && hotelDetail ? roomLiveContext(room, hotelDetail, b, trav) : undefined;
    proposeChange(b.id, {
      newLiveContext,
      newImages: room?.images?.length ? room.images : undefined,
      note: offer.note.trim() || 'Proposed a change to your booking.',
      newRoomType: offer.newRoomType.trim() || undefined,
      newPrice: offer.newPrice > 0 ? offer.newPrice : undefined,
      newImage: offer.newImage || undefined,
      oldPrice: b.price,
      oldRoomType: b.roomType,
      by: activeUser.name,
    });
    setDone('offered');
  };

  const pending = b.status === 'pending_approval';

  // Cheapest live room vs. what the traveler picked — powers the proactive
  // "a cheaper room is available" prompt.
  const roomInfos = (rooms ?? [])
    .map(roomAllIn)
    .filter((r): r is { title: string; price: number; image?: string } => r !== null);
  const cheapest = roomInfos.length
    ? roomInfos.reduce((m, r) => (r.price < m.price ? r : m))
    : null;
  const cheaperSaving = cheapest && b.price - cheapest.price >= 25 ? b.price - cheapest.price : 0;
  const showCheaperPopup =
    pending && !done && !entry && !offerMode && cheaperSaving > 0 && !popupDismissed;

  // Rate refresh on open: for a live hotel we re-check the current rate the
  // moment this approval is opened, while still showing the originally
  // requested price. Match the traveler's room by title, else fall back to the
  // cheapest live room so the manager always sees a current number.
  const rateRefreshing = pending && b.type === 'hotel' && !!b.hid && loadingRooms;
  const matchedCurrent = (() => {
    if (b.type !== 'hotel' || roomInfos.length === 0) return null;
    const want = (b.roomType ?? '').trim().toLowerCase();
    const m = (want && roomInfos.find((r) => r.title.toLowerCase() === want)) || cheapest;
    return m ? m.price : null;
  })();
  const rateDelta = matchedCurrent != null ? matchedCurrent - b.price : 0;

  const useCheaperRoom = () => {
    if (!cheapest) return;
    setOffer({
      note: `A lower-priced room, ${cheapest.title}, is available — this saves ${money(
        cheaperSaving
      )}. Approve if you're happy with the swap.`,
      newRoomType: cheapest.title,
      newPrice: cheapest.price,
      newImage: cheapest.image ?? '',
    });
    setOfferMode(true);
    setPopupDismissed(true);
  };

  return (
    <div className="pb-10">
      <Link
        href="/app/approvals"
        className="text-sm font-medium text-brand-dark hover:underline"
      >
        ← Back to approvals
      </Link>

      <PageHeader
        title="Review trip"
        subtitle="Everything you need to make the call — in one place."
      />

      {counting && entry && (
        <ApprovalUndoBanner
          entry={entry}
          travelerName={travelerName}
          onUndo={approval.undo}
          onCommitNow={approval.commitNow}
        />
      )}

      {(done || (entry && !counting)) && (
        <Card
          className={cn(
            'mb-6',
            done === 'declined' ? 'border-slate-200 bg-slate-50' : 'border-emerald-200 bg-emerald-50'
          )}
        >
          {!done ? (
            autoBooking ? (
              <div className="flex items-center gap-3">
                <span className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-emerald-300 border-t-emerald-600" />
                <div>
                  <p className="font-semibold text-emerald-800">Approved — booking with the supplier…</p>
                  <p className="text-sm text-emerald-700">
                    Confirming {traveler?.name ?? 'the traveler'}&apos;s reservation and settling payment on the
                    company account.
                  </p>
                </div>
              </div>
            ) : outcome?.status === 'price_changed' ? (
              <div>
                <p className="font-semibold text-amber-800">
                  Approved — but the supplier price moved to ${Math.round(outcome.newAmount)}.
                </p>
                <p className="text-sm text-amber-700">
                  It was <strong>not</strong> booked at the new price. {traveler?.name ?? 'The traveler'} has been
                  asked to re-confirm — they complete it in one tap at the updated fare.
                </p>
              </div>
            ) : outcome?.status === 'unavailable' ? (
              <div>
                <p className="font-semibold text-red-800">Approved — but it&apos;s no longer available.</p>
                <p className="text-sm text-red-700">
                  The rate/fare sold out before approval. {traveler?.name ?? 'The traveler'} can pick an
                  alternative — nothing was charged.
                </p>
              </div>
            ) : outcome?.status === 'needs_payment' ? (
              <div>
                <p className="font-semibold text-amber-800">Approved — company card couldn&apos;t be charged.</p>
                <p className="text-sm text-amber-700">
                  Add or update the company card in Billing, then re-approve to book. Nothing was charged.
                </p>
              </div>
            ) : outcome?.status === 'needs_details' ? (
              <div>
                <p className="font-semibold text-amber-800">Approved — traveler travel profile needed.</p>
                <p className="text-sm text-amber-700">
                  A flight ticket needs the traveler&apos;s date of birth, title and gender. Once their profile is
                  complete it books automatically.
                </p>
              </div>
            ) : outcome?.status === 'error' ? (
              <div>
                <p className="font-semibold text-amber-800">Approved — the booking didn&apos;t complete.</p>
                <p className="text-sm text-amber-700">{outcome.message || 'Please try again from the traveler’s trip.'}</p>
              </div>
            ) : (
              <div>
                <p className="font-semibold text-emerald-800">
                  {outcome?.status === 'booked' ? 'Booked ✓ with the supplier' : 'Approved & recorded'} —{' '}
                  {traveler?.name ?? 'the traveler'} has been emailed the confirmation.
                </p>
                <p className="text-sm text-emerald-700">
                  {outcome?.status === 'booked'
                    ? 'Payment settled on the company account. Points awarded to the traveler.'
                    : 'Points have been awarded to the traveler.'}
                </p>
              </div>
            )
          ) : done === 'declined' ? (
            <p className="font-semibold text-slate-700">Trip declined — the traveler has been notified.</p>
          ) : (
            <p className="font-semibold text-emerald-700">
              Offer sent — the traveler sees it on their home page and can accept with one click.
            </p>
          )}
          <div className="mt-3">
            <Button href="/app/approvals" size="sm">
              Back to approvals
            </Button>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* photos of the requested stay */}
          {b.images && b.images.length > 0 && (
            <div className="grid grid-cols-4 gap-2 overflow-hidden rounded-2xl" style={{ height: 180 }}>
              {b.images.slice(0, 4).map((src, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={i}
                  src={src}
                  alt=""
                  className={`h-full w-full object-cover ${i === 0 ? 'col-span-2 row-span-1' : ''}`}
                />
              ))}
            </div>
          )}

          {/* itinerary */}
          <Card>
            <div className="flex items-start gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-500">
                <BookingTypeIcon type={b.type} className="h-6 w-6" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-xl font-bold text-slate-900">
                    {b.title}
                  </h2>
                  {b.status === 'pending_approval' && (
                    <Badge color="amber">
                      <Shield className="h-3 w-3" /> Needs approval
                    </Badge>
                  )}
                  {b.status === 'confirmed' && <Badge color="green">Approved</Badge>}
                  {b.status === 'cancelled' && <Badge color="slate">Declined</Badge>}
                </div>
                <p className="mt-0.5 text-slate-500">{b.detail}</p>
                {b.roomType && (
                  <p className="mt-0.5 text-sm font-medium text-slate-600">
                    Room requested: {b.roomType}
                  </p>
                )}
                {b.travelerNote && (
                  <p className="mt-1 rounded-lg bg-slate-50 p-2 text-sm text-slate-600">
                    <span className="font-semibold text-slate-700">Traveler&apos;s note:</span>{' '}
                    {b.travelerNote}
                  </p>
                )}
                <CustomFieldsSummary
                  values={b.customFields}
                  className="mt-2 rounded-lg bg-slate-50 p-2"
                />
                <p className="mt-1 text-sm text-slate-400">
                  {dateRange(b.startDate, b.endDate)}
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-xl bg-slate-50 p-4">
                <p className="text-xs text-slate-400">Price</p>
                <p className="font-display text-lg font-bold text-slate-900">
                  {money(b.price)}
                </p>
              </div>
              <div className="rounded-xl bg-emerald-50 p-4">
                <p className="text-xs text-emerald-600">Saved vs market</p>
                <p className="font-display text-lg font-bold text-emerald-700">
                  {money(b.savings)}
                </p>
              </div>
              <div className="rounded-xl bg-brand/10 p-4">
                <p className="text-xs text-brand-dark">Points</p>
                <p className="font-display text-lg font-bold text-brand-dark">
                  +{num(b.pointsEarned)}
                </p>
              </div>
            </div>

            {/* Live rate check on open */}
            {(rateRefreshing || (pending && b.type === 'hotel' && matchedCurrent != null)) && (
              <div
                className={cn(
                  'mt-4 flex items-start gap-2.5 rounded-xl border p-3 text-sm',
                  rateRefreshing
                    ? 'border-blue-200 bg-blue-50 text-blue-800'
                    : rateDelta > 0
                      ? 'border-amber-200 bg-amber-50 text-amber-800'
                      : rateDelta < 0
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                )}
              >
                {rateRefreshing ? (
                  <>
                    <span className="mt-0.5 h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-blue-200 border-t-blue-600" />
                    <span>
                      <span className="font-semibold text-blue-900">
                        Checking the live price with the hotel…
                      </span>{' '}
                      <span className="inline-flex items-center gap-1 align-middle text-xs font-medium text-blue-700">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                        in progress
                      </span>
                      <br />
                      Confirming the current rate against the requested price{' '}
                      <span className="font-semibold">{money(b.price)}</span> — just a moment.
                    </span>
                  </>
                ) : (
                  <>
                    <Shield className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Current live rate <span className="font-semibold">{money(matchedCurrent!)}</span>{' '}
                      vs requested {money(b.price)} ·{' '}
                      {rateDelta === 0 ? (
                        'unchanged since the traveler booked.'
                      ) : rateDelta > 0 ? (
                        <>
                          up <span className="font-semibold">{money(rateDelta)}</span> — approving at
                          the requested price may bounce back to the traveler if it has moved
                          materially.
                        </>
                      ) : (
                        <>
                          down <span className="font-semibold">{money(-rateDelta)}</span> — you can use
                          “Approve if changed” to pass the lower rate on.
                        </>
                      )}
                    </span>
                  </>
                )}
              </div>
            )}
          </Card>

          {/* policy breakdown */}
          <Card>
            <h3 className="mb-3 font-display text-lg font-bold text-slate-900">
              Why this needs a decision
            </h3>
            {b.policyNotes && b.policyNotes.length > 0 ? (
              <ul className="space-y-2">
                {b.policyNotes.map((n, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"
                  >
                    <Shield className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    {n}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-600">
                <Check className="h-4 w-4" /> This trip is within policy.
              </p>
            )}
          </Card>

          {/* budget impact */}
          <Card>
            <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-slate-900">
              <Wallet className="h-5 w-5 text-brand-dark" /> Budget impact
            </h3>
            {budget ? (
              <>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="text-slate-500">
                    {empBudget ? `${traveler?.name}'s budget` : `${b.department} budget`}
                  </span>
                  <span
                    className={
                      overBudget ? 'font-semibold text-amber-600' : 'text-slate-600'
                    }
                  >
                    {money(spent + b.price)} of {money(budget.limit)}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full ${overBudget ? 'bg-amber-500' : 'bg-brand'}`}
                    style={{ width: `${afterPct ?? 0}%` }}
                  />
                </div>
                {overBudget && (
                  <p className="mt-2 text-sm font-medium text-amber-600">
                    Approving this trip puts the {empBudget ? 'traveler' : 'department'} over budget.
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-slate-400">No budget set for this traveler.</p>
            )}
          </Card>

          {/* price hold */}
          <Card className="bg-slate-50">
            <h3 className="mb-1 font-display text-sm font-bold text-slate-900">
              Price &amp; cancellation
            </h3>
            <p className="text-sm text-slate-500">{priceHoldNote}</p>
          </Card>

          {/* chat with traveler */}
          <BookingChat bookingId={b.id} role="manager" />
        </div>

        {/* decision rail */}
        <div className="lg:col-span-1">
          <Card className="lg:sticky lg:top-24">
            <h3 className="font-display text-lg font-bold text-slate-900">
              Traveler
            </h3>
            <div className="mt-2 flex items-center gap-3">
              <Avatar name={travelerName ?? '?'} />
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-800">
                  {travelerName}
                  {b.guestName && (
                    <span className="ml-1 text-xs font-normal text-slate-400">
                      (guest · booked by {traveler?.name})
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-slate-400">
                  {traveler?.title} · {b.department}
                </p>
                {traveler?.email && (
                  <p className="truncate text-xs text-slate-400">{traveler.email}</p>
                )}
              </div>
            </div>
            {booker && booker.id !== b.travelerId && (
              <p className="mt-2 text-xs text-slate-400">Booked by {booker.name}</p>
            )}

            <div className="mt-5 border-t border-slate-100 pt-4">
              {pending && counting ? (
                <div>
                  <p className="text-sm font-medium text-slate-700">Approval scheduled</p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Booking starts when the timer runs out. Undo to keep this trip pending.
                  </p>
                  <InlineApprovalCountdown entryKey={pendingKey('booking', b.id)} className="mt-3" />
                </div>
              ) : pending && autoBooking ? (
                <p className="text-sm font-medium text-slate-700">Booking with the supplier…</p>
              ) : pending && !done ? (
                <>
                  <label className="mb-1 block text-sm font-medium text-slate-700">
                    Add a comment{' '}
                    <span className="font-normal text-slate-400">
                      (required to decline)
                    </span>
                  </label>
                  <textarea
                    value={note}
                    onChange={(e) => {
                      setNote(e.target.value);
                      if (declineError) setDeclineError(null);
                    }}
                    rows={3}
                    placeholder="Optional for approve · required to decline — tell the traveler why and what to change…"
                    className={
                      'w-full rounded-lg border bg-white px-3 py-2 text-sm outline-none focus:ring-2 ' +
                      (declineError
                        ? 'border-red-300 focus:border-red-400 focus:ring-red-200'
                        : 'border-slate-300 focus:border-brand focus:ring-brand/25')
                    }
                  />
                  {declineError && (
                    <p className="mt-1 text-xs font-medium text-red-600">{declineError}</p>
                  )}
                  <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                    <input
                      type="checkbox"
                      checked={noteVisible}
                      onChange={(e) => setNoteVisible(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-brand focus:ring-brand"
                    />
                    Make this comment visible to the traveler
                  </label>
                  <div className="mt-3 flex gap-2">
                    <Button className="flex-1" onClick={() => decide('approved')}>
                      <Check className="h-4 w-4" /> Approve
                    </Button>
                    <Button
                      variant="danger"
                      className="flex-1"
                      disabled={!note.trim()}
                      onClick={() => decide('declined')}
                    >
                      Decline
                    </Button>
                  </div>

                  {/* Approve if changed */}
                  <button
                    onClick={() => setOfferMode((v) => !v)}
                    className="mt-3 w-full rounded-lg border border-slate-200 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {offerMode ? 'Cancel offer' : 'Approve if changed…'}
                  </button>
                  {offerMode && (
                    <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">
                        Pick a different room below — the traveler gets the offer and, on accept,
                        it books instantly.
                      </p>

                      {b.type === 'hotel' && b.hid ? (
                        <div className="max-h-72 space-y-2 overflow-auto">
                          {loadingRooms && <p className="text-xs text-slate-400">Loading rooms…</p>}
                          {rooms?.map((room) => {
                            const info = roomAllIn(room);
                            if (!info) return null;
                            const chosen = offer.newRoomType === info.title;
                            const diff = b.price - info.price;
                            return (
                              <button
                                key={room.roomKey}
                                onClick={() =>
                                  setOffer({
                                    ...offer,
                                    newRoomType: info.title,
                                    newPrice: info.price,
                                    newImage: info.image ?? '',
                                    note:
                                      offer.note ||
                                      `Proposed ${info.title}${diff > 0 ? ` — saves ${money(diff)}` : ''}.`,
                                  })
                                }
                                className={`flex w-full items-center gap-2 rounded-lg border p-2 text-left transition ${
                                  chosen ? 'border-brand bg-brand/5' : 'border-slate-200 bg-white hover:border-slate-300'
                                }`}
                              >
                                {info.image ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={info.image} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" />
                                ) : (
                                  <span className="h-12 w-12 shrink-0 rounded-md bg-slate-100" />
                                )}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-medium text-slate-800">{info.title}</span>
                                  <span className="block text-xs text-slate-400">{money(info.price)} total</span>
                                </span>
                                {diff > 0 && (
                                  <span className="shrink-0 text-xs font-semibold text-emerald-600">
                                    −{money(diff)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                          {rooms && rooms.length === 0 && !loadingRooms && (
                            <p className="text-xs text-slate-400">No live room options available.</p>
                          )}
                        </div>
                      ) : (
                        <input
                          value={offer.newRoomType}
                          onChange={(e) => setOffer({ ...offer, newRoomType: e.target.value })}
                          placeholder="What to change"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/25"
                        />
                      )}

                      {offer.newPrice > 0 && (
                        <div className="rounded-lg bg-white p-2 text-xs text-slate-600">
                          New total <span className="font-semibold">{money(offer.newPrice)}</span>
                          {b.price - offer.newPrice > 0 && (
                            <span className="ml-1 font-semibold text-emerald-600">
                              · saves {money(b.price - offer.newPrice)}
                            </span>
                          )}
                        </div>
                      )}

                      <textarea
                        value={offer.note}
                        onChange={(e) => setOffer({ ...offer, note: e.target.value })}
                        rows={2}
                        placeholder="Message to the traveler…"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/25"
                      />
                      <Button className="w-full" onClick={sendOffer} disabled={!offer.newRoomType && !offer.note.trim()}>
                        Send offer to traveler
                      </Button>
                    </div>
                  )}

                  <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-400">
                    <Gift className="h-3 w-3" /> Approving awards the traveler{' '}
                    {num(b.pointsEarned)} points.
                  </p>
                </>
              ) : (
                <div>
                  <p className="text-sm font-medium text-slate-700">
                    {b.status === 'confirmed' ? 'Approved' : 'Declined'}
                  </p>
                  {b.reviewNote && (
                    <p className="mt-1 rounded-lg bg-slate-50 p-2 text-sm text-slate-500">
                      “{b.reviewNote}”
                    </p>
                  )}
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      {/* Proactive popup: a cheaper room is available for this stay. */}
      {showCheaperPopup && cheapest && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center"
          onClick={() => setPopupDismissed(true)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="flex items-center gap-2 bg-emerald-50 px-5 py-3">
              <Gift className="h-5 w-5 text-emerald-600" />
              <p className="font-display text-sm font-bold text-emerald-800">
                A cheaper room is available
              </p>
            </div>
            <div className="space-y-3 p-5">
              <p className="text-sm text-slate-600">
                The traveler picked{' '}
                <span className="font-semibold text-slate-800">{b.roomType ?? 'a room'}</span> at{' '}
                {money(b.price)}. A lower-priced room is available for the same stay — you can approve
                it with that room swapped in.
              </p>
              <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                {cheapest.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={cheapest.image}
                    alt=""
                    className="h-16 w-16 shrink-0 rounded-lg object-cover"
                  />
                ) : (
                  <span className="h-16 w-16 shrink-0 rounded-lg bg-slate-100" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800">{cheapest.title}</p>
                  <p className="text-sm text-slate-500">
                    {money(cheapest.price)} total{' '}
                    <span className="font-semibold text-emerald-600">
                      · saves {money(cheaperSaving)}
                    </span>
                  </p>
                </div>
              </div>
              <div className="flex gap-2 pt-1">
                <Button className="flex-1" onClick={useCheaperRoom}>
                  Approve if changed →
                </Button>
                <Button variant="outline" onClick={() => setPopupDismissed(true)}>
                  Keep reviewing
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
