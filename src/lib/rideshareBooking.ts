'use client';

/** Client wrappers for the rideshare API (options / book / status / cancel). */

import type { LatLng, RideOption, RideProvider, RouteMetrics } from '@/lib/rideshare';
import { companyHeaders } from '@/lib/companyContext';

/** How a provider's rides are paid (from the server — reflects which keys are set). */
export interface RidePaymentInfo {
  method: string;
  account: string;
  connected: boolean;
}

export interface RideOptionsResult {
  options: RideOption[];
  payment?: Partial<Record<RideProvider, RidePaymentInfo>>;
}

/** Ride options + fares between two points. Pass the routed `route` metrics so
 *  modeled fares use the real road distance/time. */
export async function fetchRideOptions(
  pickup: LatLng,
  dropoff: LatLng,
  opts?: { provider?: RideProvider; route?: RouteMetrics }
): Promise<RideOptionsResult> {
  try {
    const res = await fetch('/api/rideshare/options', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pickup, dropoff, provider: opts?.provider, route: opts?.route }),
    });
    if (!res.ok) return { options: [] };
    const json = (await res.json()) as RideOptionsResult;
    return { options: json.options ?? [], payment: json.payment };
  } catch {
    return { options: [] };
  }
}

export interface BookRideResult {
  booked: boolean;
  provider?: RideProvider;
  id?: string;
  status?: string;
  deepLink?: string;
  reason?: string;
}

export async function bookRideApi(args: {
  provider: RideProvider;
  classKey: string;
  productId?: string;
  fareId?: string;
  pickup: LatLng;
  dropoff: LatLng;
  passenger: { firstName?: string; lastName?: string; phone?: string; email?: string };
}): Promise<BookRideResult> {
  try {
    const res = await fetch('/api/rideshare/book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...companyHeaders() },
      body: JSON.stringify(args),
    });
    return (await res.json()) as BookRideResult;
  } catch {
    return { booked: false, reason: 'Network error' };
  }
}
