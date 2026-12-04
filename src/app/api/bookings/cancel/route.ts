import { forwardBooking } from '@/lib/bookingProxy.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hotel cancellation — cancel the supplier order + refund (service-account authed proxy).
 *  The bookingRef must be one of the caller's company's own bookings. */
export async function POST(req: Request) {
  return forwardBooking(req, '/bookings/cancel', {
    ownedRef: (b) => (typeof b.bookingRef === 'string' && b.bookingRef ? b.bookingRef : undefined),
  });
}
