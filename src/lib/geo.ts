/**
 * Address search, reverse geocoding and driving routes for the ride flow.
 *
 * Client-safe: types, small geometry helpers and fetch wrappers around our own
 * `/api/geo/*` routes. The server side (geo.server.ts) talks to the keyless
 * open-data providers (Photon / Nominatim for addresses, OSRM for routes) so no
 * third-party request ever leaves the traveler's browser with their query.
 */

import type { LatLng } from '@/lib/rideshare';

/** One address / place suggestion. */
export interface GeoPlace {
  id: string;
  /** Primary line — street address or place name ("1 Market St", "SFO Airport"). */
  name: string;
  /** Secondary line — city, state, country. */
  detail: string;
  lat: number;
  lng: number;
  /** Coarse kind for the row icon. */
  kind: 'address' | 'poi' | 'airport' | 'city' | 'current';
}

/** A driving route between two points. `coords` are [lng, lat] pairs (GeoJSON order). */
export interface GeoRoute {
  coords: [number, number][];
  miles: number;
  minutes: number;
  /** 'osrm' = real road route; 'estimate' = drawn curve + modeled distance/time. */
  source: 'osrm' | 'estimate';
}

/** Full single-line label for a place ("1 Market St, San Francisco, CA"). */
export function placeLabel(p: Pick<GeoPlace, 'name' | 'detail'>): string {
  return p.detail ? `${p.name}, ${p.detail}` : p.name;
}

export function placeToLatLng(p: GeoPlace): LatLng {
  return { lat: p.lat, lng: p.lng, label: placeLabel(p) };
}

/* ------------------------------ client calls ----------------------------- */

export async function searchPlaces(
  q: string,
  near?: { lat: number; lng: number } | null,
  signal?: AbortSignal
): Promise<{ places: GeoPlace[]; offline: boolean }> {
  const params = new URLSearchParams({ q });
  if (near) {
    params.set('lat', near.lat.toFixed(4));
    params.set('lng', near.lng.toFixed(4));
  }
  try {
    const res = await fetch(`/api/geo/search?${params}`, { signal });
    if (!res.ok) return { places: [], offline: true };
    const json = (await res.json()) as { places?: GeoPlace[]; offline?: boolean };
    return { places: json.places ?? [], offline: !!json.offline };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    return { places: [], offline: true };
  }
}

export async function reversePlace(lat: number, lng: number): Promise<GeoPlace | null> {
  try {
    const res = await fetch(`/api/geo/reverse?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { place?: GeoPlace | null };
    return json.place ?? null;
  } catch {
    return null;
  }
}

export async function fetchRoute(a: LatLng, b: LatLng, signal?: AbortSignal): Promise<GeoRoute> {
  try {
    const q = new URLSearchParams({
      from: `${a.lat.toFixed(6)},${a.lng.toFixed(6)}`,
      to: `${b.lat.toFixed(6)},${b.lng.toFixed(6)}`,
    });
    const res = await fetch(`/api/geo/route?${q}`, { signal });
    if (res.ok) return (await res.json()) as GeoRoute;
  } catch {
    /* fall through */
  }
  return estimateRoute(a, b);
}

/* -------------------------------- geometry ------------------------------- */

const R_MI = 3958.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Modeled drive time for a road distance — slower in town, faster on highways. */
export function modelDriveMinutes(miles: number): number {
  const mph = miles < 3 ? 16 : miles < 10 ? 24 : miles < 30 ? 34 : 45;
  return Math.max(3, Math.round((miles / mph) * 60 + 2));
}

/**
 * Fallback when no road router answers: a gentle curve between the two points
 * (so it reads as "a route", not a ruler line) and a modeled road distance
 * (straight line × 1.3 detour factor, the usual urban circuity).
 */
export function estimateRoute(a: LatLng, b: LatLng): GeoRoute {
  const straight = haversineMiles(a, b);
  const miles = Math.round(straight * 1.3 * 10) / 10;
  const mx = (a.lng + b.lng) / 2;
  const my = (a.lat + b.lat) / 2;
  // control point offset perpendicular to the segment (~12% of its length)
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const cx = mx - dy * 0.12;
  const cy = my + dx * 0.12;
  const coords: [number, number][] = [];
  const N = 48;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    coords.push([u * u * a.lng + 2 * u * t * cx + t * t * b.lng, u * u * a.lat + 2 * u * t * cy + t * t * b.lat]);
  }
  return { coords, miles, minutes: modelDriveMinutes(miles), source: 'estimate' };
}
