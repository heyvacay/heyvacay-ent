import { NextResponse } from 'next/server';
import { geoSearch } from '@/lib/geo.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/geo/search?q=…&lat=&lng=
 * Address / place autocomplete for the ride flow. `lat`/`lng` (optional) bias
 * results toward the rider. `offline: true` means every geocoder was
 * unreachable and the results come from the built-in airports/venues list.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 160);
  if (q.length < 2) return NextResponse.json({ places: [], offline: false });
  const lat = Number(url.searchParams.get('lat'));
  const lng = Number(url.searchParams.get('lng'));
  const near =
    url.searchParams.has('lat') && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      ? { lat, lng }
      : undefined;
  const result = await geoSearch(q, near);
  return NextResponse.json(result);
}
