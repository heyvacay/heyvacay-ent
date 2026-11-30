import { NextResponse } from 'next/server';
import type { LatLng, RideOption, RideProvider, RouteMetrics } from '@/lib/rideshare';
import {
  uberEstimate,
  uberModelOptions,
  uberConfigured,
  uberPayInfo,
} from '@/lib/integrations/uber.server';
import {
  lyftEstimate,
  lyftModelOptions,
  lyftConfigured,
  lyftPayInfo,
} from '@/lib/integrations/lyft.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/rideshare/options { pickup, dropoff, provider?, route?: { miles, minutes } }
 * Returns merged ride options across Uber + Lyft. Live fares when the provider
 * key is configured; otherwise the transparent fare model. Policy is applied on
 * the client (where company/event ride policy lives). `route` (the routed road
 * distance/time) prices the model on real driving distance. Also returns how
 * each provider's rides are paid (`payment`) so the UI can say so honestly.
 */
export async function POST(req: Request) {
  let body: { pickup?: LatLng; dropoff?: LatLng; provider?: RideProvider; route?: RouteMetrics };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const { pickup, dropoff, provider } = body;
  const route =
    body.route && Number.isFinite(body.route.miles) && Number.isFinite(body.route.minutes) && body.route.miles > 0
      ? { miles: Number(body.route.miles), minutes: Number(body.route.minutes) }
      : undefined;
  if (typeof pickup?.lat !== 'number' || typeof pickup?.lng !== 'number' || typeof dropoff?.lat !== 'number' || typeof dropoff?.lng !== 'number') {
    return NextResponse.json({ error: 'pickup and dropoff (lat/lng) are required' }, { status: 400 });
  }
  const providers: RideProvider[] = provider ? [provider] : ['uber', 'lyft'];
  const options: RideOption[] = [];

  for (const p of providers) {
    try {
      if (p === 'uber') {
        const rows = uberConfigured() ? await uberEstimate(pickup, dropoff) : uberModelOptions(pickup, dropoff, route);
        options.push(...rows);
      } else {
        const rows = lyftConfigured() ? await lyftEstimate(pickup, dropoff) : lyftModelOptions(pickup, dropoff, route);
        options.push(...rows);
      }
    } catch {
      // Live call failed (not live, or provider error) → fall back to the model.
      options.push(...(p === 'uber' ? uberModelOptions(pickup, dropoff, route) : lyftModelOptions(pickup, dropoff, route)));
    }
  }

  return NextResponse.json({ options, payment: { uber: uberPayInfo(), lyft: lyftPayInfo() } });
}
