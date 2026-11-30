import { NextResponse } from 'next/server';
import { availabilityFor } from '@/lib/diningAvailability.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Single-search availability for one restaurant/date/time/party. Critically,
 * when the requested time is not available we still return nearby bookable
 * times with requestedAvailable:false, so the UI makes clear the requested
 * time is unavailable and offers the closest alternatives (nearest first).
 *
 * Live path uses OpenTable's /v2/availability/{rid} (window around the request);
 * mock path mirrors the same shape. Answers are cached briefly server-side
 * (see diningAvailability.server.ts). For many restaurants at once, use
 * /api/restaurants/availability/batch, which streams results as they land.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const restaurantId = String(body.restaurantId || '');
  const date = String(body.date || '');
  const time = String(body.time || '19:00');
  const partySize = Number(body.partySize) || 2;
  if (!restaurantId || !date) {
    return NextResponse.json({ error: 'restaurantId and date are required.' }, { status: 400 });
  }

  return NextResponse.json(await availabilityFor({ restaurantId, date, time, partySize }));
}
