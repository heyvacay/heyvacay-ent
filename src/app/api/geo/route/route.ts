import { NextResponse } from 'next/server';
import { geoRoute } from '@/lib/geo.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parsePoint(v: string | null): { lat: number; lng: number } | null {
  if (!v) return null;
  const [lat, lng] = v.split(',').map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * GET /api/geo/route?from=lat,lng&to=lat,lng
 * Driving route (OSRM) → { coords:[lng,lat][], miles, minutes, source }.
 * Falls back to a modeled route (`source: 'estimate'`) when OSRM is unreachable.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const from = parsePoint(url.searchParams.get('from'));
  const to = parsePoint(url.searchParams.get('to'));
  if (!from || !to) return NextResponse.json({ error: 'from and to (lat,lng) are required' }, { status: 400 });
  return NextResponse.json(await geoRoute(from, to));
}
