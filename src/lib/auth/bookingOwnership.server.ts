import 'server-only';

import { NextResponse } from 'next/server';
import { loadWorkspace } from '@/lib/workspaceStore.server';
import type { Booking } from '@/lib/types';
import type { Actor } from './tenant.server';

/**
 * Supplier references (hotel/flight order refs, Stripe PaymentIntents) are not
 * scoped to a company by the backend, so a cancel/refund by reference must be
 * checked against the company's own stored bookings: the reference has to be
 * on one of THIS company's bookings, and a non-admin may only touch a trip they
 * travel on or booked.
 *
 * Staff skip the check. Anonymous callers (demo / Nova fallback while
 * ENT_REQUIRE_AUTH is off) are checked when they name a company whose
 * workspace exists, and otherwise pass as before.
 */
export async function findOwnedBooking(
  actor: Actor,
  companyId: string,
  match: (b: Booking) => boolean,
): Promise<{ booking: Booking | null; denied: NextResponse | null }> {
  if (actor.kind === 'staff') return { booking: null, denied: null };
  const ws = companyId ? await loadWorkspace(companyId).catch(() => null) : null;
  if (!ws) {
    if (actor.kind === 'anonymous') return { booking: null, denied: null };
    return {
      booking: null,
      denied: NextResponse.json({ error: 'Booking not found for this company.' }, { status: 404 }),
    };
  }
  const booking = (ws.state.bookings ?? []).find(match) ?? null;
  if (!booking) {
    return {
      booking: null,
      denied: NextResponse.json({ error: 'Booking not found for this company.' }, { status: 404 }),
    };
  }
  if (actor.kind === 'user' && !actor.admin) {
    const me = actor.session.sub;
    const isBooker = String(actor.session.role).toLowerCase() === 'booker';
    if (!isBooker && booking.travelerId !== me && booking.bookedById !== me) {
      return {
        booking,
        denied: NextResponse.json({ error: 'You can only change your own trips.' }, { status: 403 }),
      };
    }
  }
  return { booking, denied: null };
}
