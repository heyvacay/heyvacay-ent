/**
 * Server-side availability with a short-lived cache, shared by the single and
 * batch availability routes.
 *
 *  - Live answers are cached for 60s per restaurant/date/time/party (tables do
 *    move, so it stays short), failures/fallbacks for 15s.
 *  - Concurrent asks for the same key share one upstream request, so the
 *    results card and the booking modal opening right after never pay twice.
 */
import { OPENTABLE } from './config.server';
import { getAvailability as getLiveAvailability } from './opentable.server';
import { mockAvailability } from './restaurants.mock';

export interface AvailabilityArgs {
  restaurantId: string;
  date: string;
  time: string;
  partySize: number;
}

export interface AvailabilityResult {
  restaurantId: string;
  date: string;
  partySize: number;
  requestedTime: string;
  requestedAvailable: boolean;
  slots: { time: string; available: boolean; bookingUrl?: string }[];
  source: string;
}

const LIVE_TTL_MS = 60_000;
const FALLBACK_TTL_MS = 15_000;
const MAX_ENTRIES = 5_000;

const cache = new Map<string, { at: number; ttl: number; value: Promise<AvailabilityResult> }>();

const keyOf = (a: AvailabilityArgs) => `${a.restaurantId}|${a.date}|${a.time}|${a.partySize}`;

async function compute(args: AvailabilityArgs): Promise<{ value: AvailabilityResult; ttl: number }> {
  if (OPENTABLE.live) {
    try {
      const live = await getLiveAvailability(args);
      if (live) return { value: { ...live, source: 'opentable' }, ttl: LIVE_TTL_MS };
    } catch {
      /* fall through to mock */
    }
  }
  return {
    value: {
      ...mockAvailability(args.restaurantId, args.date, args.time, args.partySize),
      source: OPENTABLE.live ? 'opentable_fallback' : 'mock',
    },
    ttl: OPENTABLE.live ? FALLBACK_TTL_MS : LIVE_TTL_MS,
  };
}

export function availabilityFor(args: AvailabilityArgs): Promise<AvailabilityResult> {
  const key = keyOf(args);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.value;

  const entry = { at: now, ttl: LIVE_TTL_MS, value: null as unknown as Promise<AvailabilityResult> };
  entry.value = compute(args).then(({ value, ttl }) => {
    entry.ttl = ttl;
    entry.at = Date.now();
    return value;
  });
  // Evict the oldest entries (Map iterates in insertion order).
  if (cache.size >= MAX_ENTRIES) {
    let n = Math.ceil(MAX_ENTRIES / 10);
    for (const k of cache.keys()) {
      cache.delete(k);
      if (--n <= 0) break;
    }
  }
  cache.set(key, entry);
  return entry.value;
}

/** Upstream fan-out cap for a batch (polite to OpenTable, still fast). */
export const AVAILABILITY_CONCURRENCY = 12;
/** Most restaurants one batch call may ask about. */
export const AVAILABILITY_BATCH_MAX = 48;
