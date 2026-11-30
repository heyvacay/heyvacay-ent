import { NextResponse } from 'next/server';
import { OPENTABLE } from '@/lib/config.server';
import { searchDirectoryProgressive } from '@/lib/opentable.server';
import { searchRestaurants } from '@/lib/restaurants.mock';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Restaurant directory search. When OpenTable credentials are configured we page
 * the live Directory API (cached in-memory, stale-while-revalidate) and filter
 * by city/genre — `partial: true` means the cache was still warming; otherwise
 * we return the built-in mock directory so the dinner and event flows work in
 * the demo. If a live search yields no match for the city, we fall back to mock
 * so the UI is never empty.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    /* empty body ok */
  }
  const city = typeof body.city === 'string' ? body.city : undefined;
  const genre = typeof body.genre === 'string' ? body.genre : undefined;
  const name = typeof body.name === 'string' ? body.name.trim() : undefined;
  const lat = typeof body.lat === 'number' ? body.lat : undefined;
  const lng = typeof body.lng === 'number' ? body.lng : undefined;
  const LIMIT = 150;

  if (OPENTABLE.live) {
    try {
      // Geo-aware: include venues in AND near the city (suburbs / nearby towns).
      // On a cold cache this answers as soon as there's a useful page of
      // matches and flags `partial`, so the client shows them and re-asks.
      const { items: live, complete } = await searchDirectoryProgressive(city, genre, name, {
        lat,
        lng,
      });
      if (live.length) {
        // Closest first (in-city leads, nearby follows), then by rating. The name
        // query already narrowed to the specific restaurant(s) when present.
        const ranked = [...live]
          .sort((a, b) => {
            const da = a.distanceMi ?? Number.POSITIVE_INFINITY;
            const db = b.distanceMi ?? Number.POSITIVE_INFINITY;
            if (da !== db) return da - db;
            return (b.rating ?? 0) - (a.rating ?? 0);
          })
          .slice(0, LIMIT);
        return NextResponse.json({
          restaurants: ranked,
          total: live.length,
          partial: !complete,
          source: 'opentable',
        });
      }
    } catch {
      /* fall through to mock */
    }
  }

  return NextResponse.json({
    restaurants: searchRestaurants(city, genre),
    source: OPENTABLE.live ? 'opentable_fallback' : 'mock',
  });
}
