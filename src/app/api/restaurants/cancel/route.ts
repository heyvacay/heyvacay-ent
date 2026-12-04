import { NextResponse } from 'next/server';
import { OPENTABLE } from '@/lib/config.server';
import { cancelReservation } from '@/lib/opentable.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { loadCollection } from '@/lib/workspaceStore.server';
import type { DiningReservation } from '@/lib/diningReservations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Cancel a dining reservation on OpenTable (best-effort). The confirmation
 *  must be one of the caller's company's own reservations (a non-admin: their
 *  own); staff skip the check. */
export async function POST(req: Request) {
  const access = await requireAccess();
  if (!access.ok) return access.response;
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const restaurantId = String(body.restaurantId || '');
  const confirmation = String(body.confirmation || '');
  if (!restaurantId || !confirmation) {
    return NextResponse.json({ error: 'restaurantId and confirmation are required.' }, { status: 400 });
  }
  if (access.actor.kind === 'user') {
    const mine = await loadCollection<DiningReservation>(access.companyId, 'dining').catch(() => []);
    const r = mine.find((x) => x.confirmation === confirmation && x.restaurantId === restaurantId);
    if (!r) return NextResponse.json({ error: 'Reservation not found.' }, { status: 404 });
    if (!access.actor.admin && r.userId !== access.actor.session.sub) {
      return NextResponse.json({ error: 'You can only cancel your own reservations.' }, { status: 403 });
    }
  }
  if (!OPENTABLE.live) {
    return NextResponse.json({ cancelled: true, source: 'local' });
  }
  const r = await cancelReservation({ restaurantId, confirmation });
  return NextResponse.json({ cancelled: r.ok, status: r.status, source: 'opentable' });
}
