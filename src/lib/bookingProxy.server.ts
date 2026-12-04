import { NextResponse } from 'next/server';
import { isLiveBooking } from './config.server';
import { backendFetch } from './backendAuth.server';
import { requireAccess } from './auth/tenant.server';
import { findOwnedBooking } from './auth/bookingOwnership.server';

/**
 * Forward a booking step to the shared backend as the Enterprise service
 * account. Thin, faithful proxy: the client builds the supplier payload
 * (exactly like heyvacay.co does), we attach auth and pass status + body
 * straight back so the checkout can branch on supplier status codes
 * (price_changed, no_longer_available, timeout, …).
 *
 * Access: the caller must be allowed to act for the company named in the
 * `x-hv-company-id` header (or their own, when signed in) — see
 * requireAccess(). Cancels additionally require the booking reference to be one
 * of that company's own bookings (`ownedRef`).
 *
 * When live booking isn't configured we return 501 so the client can fall back
 * to recording the trip in the workspace without a real order.
 */
export async function forwardBooking(
  req: Request,
  backendPath: string,
  opts: { ownedRef?: (body: Record<string, unknown>) => string | undefined } = {}
): Promise<NextResponse> {
  const access = await requireAccess();
  if (!access.ok) return access.response;
  if (!isLiveBooking()) {
    return NextResponse.json(
      { error: 'live_booking_disabled', message: 'Live booking is not configured.' },
      { status: 501 }
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  if (opts.ownedRef) {
    const ref = opts.ownedRef((body ?? {}) as Record<string, unknown>);
    if (!ref) return NextResponse.json({ error: 'bookingRef is required.' }, { status: 400 });
    const owned = await findOwnedBooking(access.actor, access.companyId, (b) => b.supplierRef === ref);
    if (owned.denied) return owned.denied;
  }
  try {
    const res = await backendFetch(backendPath, { method: 'POST', body });
    const data = await res.json().catch(() => null);
    return NextResponse.json(data ?? {}, { status: res.ok ? 200 : res.status });
  } catch (e) {
    return NextResponse.json(
      { error: 'backend_unavailable', message: (e as Error).message },
      { status: 502 }
    );
  }
}
