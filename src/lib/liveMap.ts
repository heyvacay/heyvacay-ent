/**
 * Live traveler map — the timeline model.
 *
 * Turns confirmed flight + hotel bookings into per-traveler "legs" (flights
 * with real departure/arrival instants, hotel stays with check-in/out times)
 * and answers "where is this person at instant t?": in the air somewhere along
 * the great circle between two airports, or on the ground in a city.
 *
 * Coordinates come from the built-in city/airport table (`airports.ts`) and
 * the traveler's saved home location. Flight times use the booking's
 * departAt/arriveAt when present (local airport times or absolute stamps);
 * otherwise a 9:00 local departure and a great-circle duration estimate
 * (~800 km/h + 30 min) are assumed and the leg is marked `estimated`.
 */

import type { AppState, Booking, User } from './types';
import {
  airportByCode,
  CITIES,
  clockIn,
  distanceKm,
  findCity,
  greatCirclePoint,
  mainAirportFor,
  parseStamp,
  zonedToEpoch,
  type GeoPoint,
} from './airports';
import { initials as toInitials } from './format';
import { isDemoCompany } from './tenantGuard';
import { SEED } from './seed';
import { LIVE_DEMO_BOOKINGS } from './liveMapDemo';

const H = 3_600_000;
const DAY = 24 * H;

export interface LivePlace extends GeoPoint {
  /** City name ("London"). */
  label: string;
  /** Airport code when the place is an airport ("LHR"). */
  code?: string;
  tz?: string;
}

export interface FlightLeg {
  kind: 'flight';
  id: string;
  booking: Booking;
  from: LivePlace;
  to: LivePlace;
  dep: number;
  arr: number;
  /** Times were estimated (no schedule on the booking). */
  estimated: boolean;
  /** The synthesized return leg of a round trip. */
  isReturn?: boolean;
}

export interface StayLeg {
  kind: 'stay';
  id: string;
  booking: Booking;
  place: LivePlace;
  start: number;
  end: number;
}

export type Leg = FlightLeg | StayLeg;

export interface Traveler {
  id: string;
  name: string;
  initials: string;
  userId?: string;
  title?: string;
  department?: string;
  phone?: string;
  home?: LivePlace;
  legs: Leg[];
}

export type TravelerState =
  | { kind: 'air'; leg: FlightLeg; progress: number; pos: GeoPoint }
  | {
      kind: 'ground';
      /** stay: at a hotel · landed: < 90 min after landing · between: between legs of a trip ·
       *  before: the trip hasn't started · home: trip over, back home · last: trip over, elsewhere */
      mode: 'stay' | 'landed' | 'between' | 'before' | 'home' | 'last';
      place: LivePlace;
      leg?: Leg;
      next?: Leg;
    }
  | { kind: 'unknown' };

/* ------------------------------ places ------------------------------ */

function cityPlace(name: string): LivePlace | null {
  const c = CITIES.get(name);
  return c ? { lat: c.lat, lng: c.lng, label: c.name, tz: c.tz } : null;
}

function airportPlace(code: string | undefined | null): LivePlace | null {
  const a = airportByCode(code);
  return a ? { lat: a.lat, lng: a.lng, label: a.city, code: a.code, tz: a.tz } : null;
}

/** A place for free text: an IATA code, or a known city name in it. */
function placeFromText(...texts: (string | undefined)[]): LivePlace | null {
  for (const t of texts) {
    if (!t) continue;
    const code = t.trim().match(/^([A-Z]{3})$/);
    if (code) {
      const ap = airportPlace(code[1]);
      if (ap) return ap;
    }
  }
  for (const t of texts) {
    const c = findCity(t);
    if (c) return cityPlace(c.name);
  }
  return null;
}

function homeOf(u: User | undefined): LivePlace | undefined {
  if (!u) return undefined;
  const city = findCity(u.homeCity);
  if (u.homeLat != null && u.homeLng != null) {
    return {
      lat: u.homeLat,
      lng: u.homeLng,
      label: city?.name ?? u.homeCity?.split(',')[0] ?? 'Home',
      tz: city?.tz,
    };
  }
  return city ? cityPlace(city.name) ?? undefined : undefined;
}

/** For a flight leaving from home: the home city's main airport. */
function homeAirport(home: LivePlace | undefined): LivePlace | null {
  if (!home) return null;
  const ap = mainAirportFor(home.label);
  return ap ? airportPlace(ap.code) : home;
}

const near = (a: GeoPoint, b: GeoPoint, km = 80) => distanceKm(a, b) <= km;

/** Estimated block time: ~800 km/h cruise plus 30 min for taxi/climb. */
export function estimateFlightMs(a: GeoPoint, b: GeoPoint): number {
  return Math.round(((distanceKm(a, b) / 800) * 60 + 30) / 5) * 5 * 60_000;
}

const ROUTE_RE = /\b([A-Z]{3})\b\s*(?:→|->|–|—|-|to)\s*\b([A-Z]{3})\b/;

/* ------------------------------ legs ------------------------------ */

function flightLegs(b: Booking, home: LivePlace | undefined): Leg[] {
  const route = b.title.match(ROUTE_RE);
  const to = airportPlace(route?.[2]) ?? placeFromText(b.destination, b.title.split(/→|->/)[1]);
  if (!to) return [];
  const from = airportPlace(route?.[1]) ?? homeAirport(home);
  if (!from || near(from, to, 30)) {
    // We know where they're going but not from where: show them there.
    const start = zonedToEpoch(`${b.startDate}T12:00`, to.tz);
    const end = zonedToEpoch(`${b.endDate}T12:00`, to.tz);
    return [{ kind: 'stay', id: `${b.id}:arr`, booking: b, place: to, start, end: Math.max(end, start + 6 * H) }];
  }

  let dep = parseStamp(b.departAt, from.tz);
  let estimated = false;
  if (!Number.isFinite(dep)) {
    dep = zonedToEpoch(`${b.startDate}T09:00`, from.tz);
    estimated = true;
  }
  let arr = parseStamp(b.arriveAt, to.tz);
  if (!Number.isFinite(arr) || arr <= dep || arr - dep > 30 * H) {
    arr = dep + estimateFlightMs(from, to);
    estimated = true;
  }
  const legs: Leg[] = [{ kind: 'flight', id: `${b.id}:out`, booking: b, from, to, dep, arr, estimated }];

  if (/round[\s-]?trip/i.test(b.detail) && b.endDate > b.startDate) {
    const rDep = Math.max(zonedToEpoch(`${b.endDate}T17:00`, to.tz), arr + 6 * H);
    legs.push({
      kind: 'flight',
      id: `${b.id}:ret`,
      booking: b,
      from: to,
      to: from,
      dep: rDep,
      arr: rDep + estimateFlightMs(to, from),
      estimated: true,
      isReturn: true,
    });
  }
  return legs;
}

function stayLeg(b: Booking): StayLeg | null {
  const place = placeFromText(b.destination, b.title);
  if (!place) return null;
  const start = zonedToEpoch(`${b.startDate}T15:00`, place.tz);
  let end = zonedToEpoch(`${b.endDate}T11:00`, place.tz);
  if (!(end > start)) end = start + 20 * H;
  return { kind: 'stay', id: b.id, booking: b, place, start, end };
}

const legStart = (l: Leg) => (l.kind === 'flight' ? l.dep : l.start);
const legEnd = (l: Leg) => (l.kind === 'flight' ? l.arr : l.end);
const legEndPlace = (l: Leg) => (l.kind === 'flight' ? l.to : l.place);
const legStartPlace = (l: Leg) => (l.kind === 'flight' ? l.from : l.place);

/* ------------------------------ travelers ------------------------------ */

/**
 * Everyone with a confirmed flight or hotel near the window [from, to]
 * (the slider's range). Legs up to two weeks either side are kept so a person
 * between legs (e.g. a multi-day stay with no hotel booked) still resolves.
 */
export function buildTravelers(bookings: Booking[], users: User[], from: number, to: number): Traveler[] {
  const byUser = new Map(users.map((u) => [u.id, u]));
  const groups = new Map<string, { name: string; user?: User; bookings: Booking[] }>();
  for (const b of bookings) {
    if (b.status !== 'confirmed' || (b.type !== 'flight' && b.type !== 'hotel')) continue;
    // Quick date pre-filter (ISO dates compare lexically).
    const lo = new Date(from - 14 * DAY).toISOString().slice(0, 10);
    const hi = new Date(to + 14 * DAY).toISOString().slice(0, 10);
    if (b.endDate < lo || b.startDate > hi) continue;
    const guest = b.guestName?.trim();
    const key = guest ? `guest:${guest.toLowerCase()}` : b.travelerId;
    const user = guest ? undefined : byUser.get(b.travelerId);
    const g = groups.get(key) ?? { name: guest || user?.name || 'Traveler', user, bookings: [] };
    g.bookings.push(b);
    groups.set(key, g);
  }

  const out: Traveler[] = [];
  for (const [id, g] of groups) {
    const home = homeOf(g.user);
    const legs: Leg[] = [];
    for (const b of g.bookings) {
      if (b.type === 'flight') legs.push(...flightLegs(b, home));
      else {
        const s = stayLeg(b);
        if (s) legs.push(s);
      }
    }
    // A hotel "check-in" can't happen before the flight that brings them there lands.
    for (const l of legs) {
      if (l.kind !== 'stay') continue;
      for (const f of legs) {
        if (f.kind === 'flight' && near(f.to, l.place) && Math.abs(f.arr - l.start) < 30 * H && f.arr > l.start) {
          l.start = Math.min(f.arr, l.end - H);
        }
      }
    }
    legs.sort((a, b) => legStart(a) - legStart(b));
    const kept = legs.filter((l) => legEnd(l) >= from - 14 * DAY && legStart(l) <= to + 14 * DAY);
    if (!kept.length) continue;

    const overlaps = kept.some((l) => legStart(l) <= to && legEnd(l) >= from);
    let away = overlaps;
    if (!away) {
      const prev = [...kept].reverse().find((l) => legEnd(l) < from);
      const next = kept.find((l) => legStart(l) > to);
      away = !!prev && !!next && !(home && near(legEndPlace(prev), home));
    }
    if (!away) continue;

    out.push({
      id,
      name: g.name,
      initials: toInitials(g.name) || '?',
      userId: g.user?.id,
      title: g.user?.title,
      department: g.user?.department,
      phone: g.user?.travelProfile?.phone?.trim() || undefined,
      home,
      legs: kept,
    });
  }
  return out;
}

/** Where a traveler is at instant t. */
export function stateAt(tr: Traveler, t: number): TravelerState {
  const { legs, home } = tr;
  const air = legs.find((l): l is FlightLeg => l.kind === 'flight' && t >= l.dep && t < l.arr);
  if (air) {
    const progress = (t - air.dep) / (air.arr - air.dep);
    return { kind: 'air', leg: air, progress, pos: greatCirclePoint(air.from, air.to, progress) };
  }
  const landed = legs
    .filter((l): l is FlightLeg => l.kind === 'flight' && l.arr <= t && t - l.arr < 1.5 * H)
    .sort((a, b) => b.arr - a.arr)[0];
  if (landed) return { kind: 'ground', mode: 'landed', place: landed.to, leg: landed };

  const stay = legs.find((l): l is StayLeg => l.kind === 'stay' && t >= l.start && t < l.end);
  if (stay) return { kind: 'ground', mode: 'stay', place: stay.place, leg: stay };

  let prev: Leg | undefined;
  for (const l of legs) if (legEnd(l) <= t && (!prev || legEnd(l) > legEnd(prev))) prev = l;
  const next = legs.find((l) => legStart(l) > t);

  if (prev && next && legStart(next) - legEnd(prev) < 10 * DAY && !(home && near(legEndPlace(prev), home))) {
    return { kind: 'ground', mode: 'between', place: legEndPlace(prev), leg: prev, next };
  }
  if (next && (!prev || legStart(next) - t < 2 * DAY)) {
    const at = next.kind === 'flight' ? next.from : home ?? next.place;
    return { kind: 'ground', mode: 'before', place: at, next };
  }
  if (prev) {
    const end = legEndPlace(prev);
    if (home && near(end, home)) return { kind: 'ground', mode: 'home', place: { ...home, code: end.code }, leg: prev };
    return { kind: 'ground', mode: 'last', place: end, leg: prev };
  }
  return { kind: 'unknown' };
}

/** Where to draw the person (null when we can't place them). */
export function positionOf(s: TravelerState): GeoPoint | null {
  if (s.kind === 'air') return s.pos;
  if (s.kind === 'ground') return { lat: s.place.lat, lng: s.place.lng };
  return null;
}

const routeLabel = (l: FlightLeg) => `${l.from.code ?? l.from.label}-${l.to.code ?? l.to.label}`;

/** Status line for the list: "In Berlin", "On flight TLV-AMS", "Last seen at LAX". */
export function statusText(s: TravelerState, t: number): string {
  if (s.kind === 'air') return `On flight ${routeLabel(s.leg)}`;
  if (s.kind === 'unknown') return 'Location unknown';
  switch (s.mode) {
    case 'stay':
    case 'between':
      return `In ${s.place.label}`;
    case 'landed':
      return `Landed at ${s.place.code ?? s.place.label}`;
    case 'before': {
      const n = s.next;
      if (n?.kind === 'flight') {
        const soon = n.dep - t < 20 * H;
        const when = `${soon ? '' : `${weekday(n.dep, n.from.tz)} `}${clockIn(n.dep, n.from.tz)}`;
        return `Departs ${n.from.code ?? n.from.label} ${when}`;
      }
      return `Home in ${s.place.label}`;
    }
    case 'home':
      return `Home in ${s.place.label}`;
    case 'last':
      return `Last seen at ${s.place.code ?? s.place.label}`;
  }
}

function weekday(ms: number, tz?: string): string {
  try {
    return new Date(ms).toLocaleDateString('en-US', { weekday: 'short', timeZone: tz });
  } catch {
    return new Date(ms).toLocaleDateString('en-US', { weekday: 'short' });
  }
}

/** Right-hand time on a list row: local time where they are, or the ETA in the air. */
export function timeText(s: TravelerState, t: number): { text: string; title: string } {
  if (s.kind === 'air') {
    return { text: `ETA ${clockIn(s.leg.arr, s.leg.to.tz)}`, title: `Lands in ${s.leg.to.label} at ${clockIn(s.leg.arr, s.leg.to.tz)} local time` };
  }
  if (s.kind === 'ground') {
    return { text: clockIn(t, s.place.tz), title: `Local time in ${s.place.label}` };
  }
  return { text: clockIn(t), title: 'Your time' };
}

/** The booking most relevant to the person's current state (for the popup). */
export function currentBooking(s: TravelerState): Booking | undefined {
  if (s.kind === 'air') return s.leg.booking;
  if (s.kind === 'ground') return (s.mode === 'before' ? s.next : s.leg ?? s.next)?.booking;
  return undefined;
}

/** Sort order for the list: in the air, then on the ground at a trip city, then the rest. */
export function stateRank(s: TravelerState): number {
  if (s.kind === 'air') return 0;
  if (s.kind === 'ground') return { landed: 1, stay: 2, between: 2, before: 3, last: 4, home: 5 }[s.mode];
  return 6;
}

export { clockIn, legStart, legEnd, legStartPlace };

/* ------------------------------ demo data ------------------------------ */

const LIVE_DEMO_IDS = new Set(LIVE_DEMO_BOOKINGS.map((b) => b.id));

/**
 * The bookings + people the map reads. For the demo company the seeded live
 * trips are re-anchored to the current time (a workspace saved days ago would
 * otherwise show stale trips) and any seeded demo people/phone numbers it's
 * missing are filled in. Real companies get their data untouched.
 */
export function liveMapSource(state: Pick<AppState, 'company' | 'bookings' | 'users'>): { bookings: Booking[]; users: User[] } {
  if (!isDemoCompany(state.company?.id)) return { bookings: state.bookings, users: state.users };
  const stored = new Map(state.bookings.filter((b) => LIVE_DEMO_IDS.has(b.id)).map((b) => [b.id, b]));
  const fresh = LIVE_DEMO_BOOKINGS.map((b) => {
    const s = stored.get(b.id);
    return s ? { ...s, startDate: b.startDate, endDate: b.endDate, departAt: b.departAt, arriveAt: b.arriveAt } : b;
  });
  const bookings = [...state.bookings.filter((b) => !LIVE_DEMO_IDS.has(b.id)), ...fresh];

  const have = new Set(state.users.map((u) => u.id));
  const seedById = new Map(SEED.users.map((u) => [u.id, u]));
  const users = [
    ...state.users.map((u) => {
      const phone = seedById.get(u.id)?.travelProfile?.phone;
      return phone && !u.travelProfile?.phone ? { ...u, travelProfile: { ...u.travelProfile, phone } } : u;
    }),
    ...SEED.users.filter((u) => !have.has(u.id) && bookings.some((b) => b.travelerId === u.id && LIVE_DEMO_IDS.has(b.id))),
  ];
  return { bookings, users };
}
