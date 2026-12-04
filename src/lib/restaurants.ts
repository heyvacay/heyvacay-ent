'use client';

import { companyHeaders } from './companyContext';

/** Client calls to the restaurant proxy routes (OpenTable, mock fallback). */

export interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  genre: string;
  priceBand: number;
  rating: number;
  city: string;
  neighborhood: string;
  image: string;
  /** Miles from the searched city centre, when the search was geo-aware. */
  distanceMi?: number;
  metro?: string;
}

export interface AvailabilitySlot {
  time: string;
  available: boolean;
}

export interface Availability {
  restaurantId: string;
  date: string;
  partySize: number;
  requestedTime: string;
  requestedAvailable: boolean;
  slots: AvailabilitySlot[];
  source?: string;
}

export interface ReservationResult {
  confirmation: string;
  manageUrl?: string;
  restaurantId: string;
  date: string;
  time: string;
  partySize: number;
  name: string;
  status: string;
  /** The venue required a card hold / deposit to hold the table. */
  depositRequired?: boolean;
  source?: string;
}

export interface RestaurantSearchResult {
  restaurants: Restaurant[];
  /** The server's directory cache was still warming — ask again for the rest. */
  partial: boolean;
}

/*
 * Client-side caches. A search started when the traveler picks a city (or
 * clicks "Find tables") is reused by the results page instead of being asked
 * again, and availability fetched for a result card is reused by the booking
 * modal. Promises are cached so concurrent asks share one request.
 */
const SEARCH_TTL_MS = 2 * 60 * 1000;
const AVAIL_TTL_MS = 60 * 1000;
const searchCache = new Map<string, { at: number; p: Promise<RestaurantSearchResult> }>();
const availCache = new Map<string, { at: number; p: Promise<Availability | null> }>();

const searchKey = (city?: string, genre?: string, name?: string, geo?: { lat?: number; lng?: number }) =>
  JSON.stringify([(city || '').trim().toLowerCase(), genre || '', (name || '').trim().toLowerCase(), geo?.lat ?? null, geo?.lng ?? null]);
const availKey = (a: { restaurantId: string; date: string; time: string; partySize: number }) =>
  `${a.restaurantId}|${a.date}|${a.time}|${a.partySize}`;

/** Directory search with the partial flag (see RestaurantSearchResult). */
export function searchRestaurantsDetailed(
  city?: string,
  genre?: string,
  name?: string,
  geo?: { lat?: number; lng?: number },
  opts?: { fresh?: boolean }
): Promise<RestaurantSearchResult> {
  const key = searchKey(city, genre, name, geo);
  const hit = searchCache.get(key);
  if (!opts?.fresh && hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.p;
  const p = (async (): Promise<RestaurantSearchResult> => {
    const res = await fetch('/api/restaurants/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city, genre, name, lat: geo?.lat, lng: geo?.lng }),
    });
    const data = await res.json().catch(() => null);
    return {
      restaurants: Array.isArray(data?.restaurants) ? data.restaurants : [],
      partial: Boolean(data?.partial),
    };
  })();
  const entry = { at: Date.now(), p };
  searchCache.set(key, entry);
  // Don't keep failures or warming (partial) answers around.
  p.then(
    (r) => {
      if ((r.partial || r.restaurants.length === 0) && searchCache.get(key) === entry) searchCache.delete(key);
    },
    () => {
      if (searchCache.get(key) === entry) searchCache.delete(key);
    }
  );
  return p;
}

export async function searchRestaurants(
  city?: string,
  genre?: string,
  name?: string,
  geo?: { lat?: number; lng?: number }
): Promise<Restaurant[]> {
  return (await searchRestaurantsDetailed(city, genre, name, geo)).restaurants;
}

/** Start a search in the background so the results page finds it ready. */
export function prefetchRestaurantSearch(
  city?: string,
  genre?: string,
  name?: string,
  geo?: { lat?: number; lng?: number }
): void {
  if (!city || city.trim().length < 2) return;
  searchRestaurantsDetailed(city, genre, name, geo).catch(() => {});
}

export interface MenuItem {
  id: string;
  name: string;
  description?: string;
  price?: number;
}
export interface MenuGroup {
  name: string;
  items: MenuItem[];
}
export interface RestaurantMenu {
  name: string;
  description?: string;
  groups: MenuGroup[];
}
export interface RestaurantExperience {
  id: string;
  name: string;
  description?: string;
  price?: number;
  currency?: string;
  bookable?: boolean;
}
export interface RestaurantReview {
  nickname?: string;
  rating?: number;
  text?: string;
  dinedAt?: string;
  recommended?: boolean;
}
export interface ReviewSummary {
  overall?: number;
  count?: number;
  food?: number;
  service?: number;
  ambience?: number;
  value?: number;
  recommendPct?: number;
}
export interface RestaurantDetails {
  rid: string;
  live: boolean;
  menus: RestaurantMenu[];
  experiences: RestaurantExperience[];
  reviews: RestaurantReview[];
  reviewSummary: ReviewSummary | null;
}

/** Rich detail (menus, experiences, reviews, rating summary) for one venue. */
export async function getRestaurantDetails(rid: string): Promise<RestaurantDetails | null> {
  try {
    const res = await fetch(`/api/restaurants/${encodeURIComponent(rid)}/details`);
    const data = await res.json().catch(() => null);
    return res.ok ? (data as RestaurantDetails) : null;
  } catch {
    return null;
  }
}

export function getAvailability(args: {
  restaurantId: string;
  date: string;
  time: string;
  partySize: number;
}): Promise<Availability | null> {
  const key = availKey(args);
  const hit = availCache.get(key);
  if (hit && Date.now() - hit.at < AVAIL_TTL_MS) return hit.p;
  const p = (async () => {
    const res = await fetch('/api/restaurants/availability', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const data = await res.json().catch(() => null);
    return res.ok ? (data as Availability) : null;
  })().catch(() => null);
  const entry = { at: Date.now(), p };
  availCache.set(key, entry);
  p.then((a) => {
    if (!a && availCache.get(key) === entry) availCache.delete(key);
  });
  return p;
}

/** Availability already fetched (and still fresh) for this exact search, if any. */
export function peekAvailability(args: {
  restaurantId: string;
  date: string;
  time: string;
  partySize: number;
}): Promise<Availability | null> | null {
  const hit = availCache.get(availKey(args));
  return hit && Date.now() - hit.at < AVAIL_TTL_MS ? hit.p : null;
}

/**
 * Availability for many restaurants in one streamed request. `onResult` fires
 * per restaurant as soon as the server has it (in completion order, not input
 * order). Results land in the same cache `getAvailability` reads. Returns an
 * abort function; restaurants answered from cache resolve immediately.
 */
export function streamAvailability(
  restaurantIds: string[],
  q: { date: string; time: string; partySize: number },
  onResult: (restaurantId: string, availability: Availability | null) => void
): () => void {
  const ctrl = new AbortController();
  const need: string[] = [];
  for (const id of restaurantIds) {
    const cached = peekAvailability({ restaurantId: id, ...q });
    if (cached) {
      // A null here can mean another stream was aborted mid-flight (its entry
      // is dropped then) — ask once more rather than report "no tables".
      cached
        .then((a) => a ?? getAvailability({ restaurantId: id, ...q }))
        .then((a) => !ctrl.signal.aborted && onResult(id, a));
    } else need.push(id);
  }
  if (!need.length) return () => ctrl.abort();

  // Register pending cache entries so a concurrent single ask (e.g. the
  // booking modal) waits for this stream instead of firing its own request.
  const resolvers = new Map<string, (a: Availability | null) => void>();
  const pending = new Map<string, Promise<Availability | null>>();
  for (const id of need) {
    const p = new Promise<Availability | null>((resolve) => resolvers.set(id, resolve));
    pending.set(id, p);
    availCache.set(availKey({ restaurantId: id, ...q }), { at: Date.now(), p });
  }
  // On abort, drop our unanswered entries right away so a new ask doesn't
  // latch onto a stream that's going away.
  ctrl.signal.addEventListener('abort', () => {
    for (const id of resolvers.keys()) {
      const k = availKey({ restaurantId: id, ...q });
      if (availCache.get(k)?.p === pending.get(id)) availCache.delete(k);
    }
  });
  const settle = (id: string, a: Availability | null) => {
    const r = resolvers.get(id);
    if (!r) return;
    resolvers.delete(id);
    if (!a) {
      const k = availKey({ restaurantId: id, ...q });
      if (availCache.get(k)?.p === pending.get(id)) availCache.delete(k);
    }
    r(a);
    if (!ctrl.signal.aborted) onResult(id, a);
  };

  void (async () => {
    try {
      const res = await fetch('/api/restaurants/availability/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurantIds: need, ...q }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) throw new Error(`batch ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const row = JSON.parse(line) as { restaurantId: string; availability: Availability | null };
            settle(String(row.restaurantId), row.availability ?? null);
          } catch {
            /* skip a malformed line */
          }
        }
      }
    } catch {
      /* aborted or network error — fall through to per-restaurant fallback */
    } finally {
      // Anything the stream didn't answer: drop the pending entry and, unless
      // we were aborted, ask for it individually.
      for (const id of [...resolvers.keys()]) {
        const resolve = resolvers.get(id)!;
        resolvers.delete(id);
        const k = availKey({ restaurantId: id, ...q });
        if (availCache.get(k)?.p === pending.get(id)) availCache.delete(k);
        if (ctrl.signal.aborted) {
          resolve(null);
          continue;
        }
        getAvailability({ restaurantId: id, ...q }).then((a) => {
          resolve(a);
          if (!ctrl.signal.aborted) onResult(id, a);
        });
      }
    }
  })();

  return () => ctrl.abort();
}

export async function bookRestaurant(args: {
  restaurantId: string;
  date: string;
  time: string;
  partySize: number;
  name: string;
  email?: string;
  phone?: string;
  specialRequest?: string;
}): Promise<ReservationResult | null> {
  const res = await fetch('/api/restaurants/book', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...companyHeaders() },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  return res.ok ? (data as ReservationResult) : null;
}

export async function cancelRestaurant(args: {
  restaurantId: string;
  confirmation: string;
}): Promise<{ cancelled: boolean }> {
  try {
    const res = await fetch('/api/restaurants/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...companyHeaders() },
      body: JSON.stringify(args),
    });
    const data = await res.json().catch(() => null);
    return { cancelled: Boolean(data?.cancelled) };
  } catch {
    return { cancelled: false };
  }
}
