import { NextResponse } from 'next/server';
import { geoReverse } from '@/lib/geo.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/geo/reverse?lat=&lng= → { place } (null when no geocoder answers). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const lat = Number(url.searchParams.get('lat'));
  const lng = Number(url.searchParams.get('lng'));
  if (!url.searchParams.has('lat') || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return NextResponse.json({ error: 'lat and lng are required' }, { status: 400 });
  }
  const place = await geoReverse(lat, lng);
  return NextResponse.json({ place });
}
