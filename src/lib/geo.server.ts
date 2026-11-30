import 'server-only';

/**
 * Server-side geocoding + routing for the ride flow (keyless, open data).
 *
 *  - Address search:   Photon (komoot) → Nominatim (OSM) fallback
 *  - Reverse geocode:  Photon → Nominatim
 *  - Driving route:    OSRM `route/v1/driving` (GeoJSON geometry)
 *
 * Requests carry only the typed query / coordinates and an app User-Agent — no
 * user identity, cookies or IP forwarding. Results are memo-cached in-process to
 * stay well inside the public services' fair-use limits; point GEO_* at a
 * commercial or self-hosted instance for production volume (config.server.ts).
 *
 * If every upstream is unreachable, search falls back to a small built-in list
 * of real US airports, venues and downtowns (flagged `offline` so the UI can say
 * so), and routing falls back to `estimateRoute` (curved line + modeled time).
 */

import { GEO } from '@/lib/config.server';
import { estimateRoute, haversineMiles, type GeoPlace, type GeoRoute } from '@/lib/geo';

const TIMEOUT_MS = 4500;

/* --------------------------------- cache --------------------------------- */

const CACHE_MAX = 600;
const cache = new Map<string, { at: number; value: unknown }>();
const TTL_MS = 6 * 60 * 60 * 1000;

function cached<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.value as T;
}
function remember<T>(key: string, value: T): T {
  if (cache.size >= CACHE_MAX) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { 'User-Agent': GEO.userAgent, Accept: 'application/json', 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return (await res.json()) as T;
}

/* ------------------------------- formatting ------------------------------ */

const US_STATES: Record<string, string> = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO',
  Connecticut: 'CT', Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA',
  Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY',
  Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH',
  'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND',
  Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI',
  'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT',
  Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
};

function detailLine(city?: string, state?: string, countryCode?: string, country?: string): string {
  const us = (countryCode ?? '').toUpperCase() === 'US';
  const st = state ? (us ? US_STATES[state] ?? state : state) : undefined;
  const parts = [city, st];
  if (!us && country) parts.push(country);
  return parts.filter(Boolean).join(', ');
}

function kindFor(key?: string, value?: string, hasHouse?: boolean): GeoPlace['kind'] {
  if (value === 'aerodrome' || value === 'terminal') return 'airport';
  if (key === 'place' && ['city', 'town', 'village', 'suburb', 'neighbourhood', 'state'].includes(value ?? ''))
    return 'city';
  if (hasHouse || key === 'highway' || key === 'building' || value === 'house') return 'address';
  return 'poi';
}

/* --------------------------------- Photon -------------------------------- */

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    osm_id?: number;
    osm_type?: string;
    osm_key?: string;
    osm_value?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    district?: string;
    locality?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    type?: string;
  };
}

function fromPhoton(f: PhotonFeature): GeoPlace | null {
  const p = f.properties;
  const [lng, lat] = f.geometry?.coordinates ?? [];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const city = p.city ?? p.locality ?? p.district ?? p.county;
  const name = p.name || street || city || p.state;
  if (!name) return null;
  const detailParts = [p.name && street && p.name !== street ? street : '', detailLine(city !== name ? city : undefined, p.state, p.countrycode, p.country)];
  return {
    id: `p:${p.osm_type ?? ''}${p.osm_id ?? `${lat},${lng}`}`,
    name,
    detail: detailParts.filter(Boolean).join(', '),
    lat,
    lng,
    kind: kindFor(p.osm_key, p.osm_value, Boolean(p.housenumber)),
  };
}

async function photonSearch(q: string, near?: { lat: number; lng: number }): Promise<GeoPlace[]> {
  const params = new URLSearchParams({ q, limit: '7', lang: 'en' });
  if (near) {
    params.set('lat', String(near.lat));
    params.set('lon', String(near.lng));
  }
  const data = await getJson<{ features?: PhotonFeature[] }>(`${GEO.photonUrl}/api/?${params}`);
  return (data.features ?? []).map(fromPhoton).filter((x): x is GeoPlace => !!x);
}

async function photonReverse(lat: number, lng: number): Promise<GeoPlace | null> {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lng), limit: '1', lang: 'en' });
  const data = await getJson<{ features?: PhotonFeature[] }>(`${GEO.photonUrl}/reverse?${params}`);
  const f = data.features?.[0];
  return f ? fromPhoton(f) : null;
}

/* ------------------------------- Nominatim ------------------------------- */

interface NominatimRow {
  place_id?: number;
  lat: string;
  lon: string;
  name?: string;
  display_name?: string;
  category?: string;
  type?: string;
  address?: Record<string, string | undefined>;
}

function fromNominatim(r: NominatimRow): GeoPlace | null {
  const lat = Number(r.lat);
  const lng = Number(r.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const a = r.address ?? {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const city = a.city ?? a.town ?? a.village ?? a.suburb ?? a.county;
  const name = r.name || street || city || r.display_name?.split(',')[0];
  if (!name) return null;
  const detailParts = [r.name && street ? street : '', detailLine(city !== name ? city : undefined, a.state, a.country_code, a.country)];
  return {
    id: `n:${r.place_id ?? `${lat},${lng}`}`,
    name,
    detail: detailParts.filter(Boolean).join(', '),
    lat,
    lng,
    kind: kindFor(r.category, r.type, Boolean(a.house_number)),
  };
}

async function nominatimSearch(q: string, near?: { lat: number; lng: number }): Promise<GeoPlace[]> {
  const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: '7' });
  if (near) {
    // soft bias: a ~1.5° viewbox around the rider (not bounded)
    const d = 0.75;
    params.set('viewbox', [near.lng - d, near.lat + d, near.lng + d, near.lat - d].join(','));
  }
  const rows = await getJson<NominatimRow[]>(`${GEO.nominatimUrl}/search?${params}`);
  return rows.map(fromNominatim).filter((x): x is GeoPlace => !!x);
}

async function nominatimReverse(lat: number, lng: number): Promise<GeoPlace | null> {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lng), format: 'jsonv2', addressdetails: '1', zoom: '18' });
  const row = await getJson<NominatimRow>(`${GEO.nominatimUrl}/reverse?${params}`);
  return row && row.lat ? fromNominatim(row) : null;
}

/* ------------------------- offline fallback gazetteer ------------------------- */

type Seed = [name: string, detail: string, lat: number, lng: number, kind: GeoPlace['kind'], keys?: string];

/** Real coordinates for major US airports, venues and downtowns. */
const OFFLINE: Seed[] = [
  ['San Francisco International Airport (SFO)', 'San Francisco, CA', 37.6213, -122.379, 'airport', 'sfo'],
  ['Oakland International Airport (OAK)', 'Oakland, CA', 37.7126, -122.2197, 'airport', 'oak'],
  ['San José Mineta International Airport (SJC)', 'San Jose, CA', 37.3639, -121.9289, 'airport', 'sjc san jose'],
  ['Los Angeles International Airport (LAX)', 'Los Angeles, CA', 33.9416, -118.4085, 'airport', 'lax'],
  ['Hollywood Burbank Airport (BUR)', 'Burbank, CA', 34.2007, -118.359, 'airport', 'bur'],
  ['San Diego International Airport (SAN)', 'San Diego, CA', 32.7338, -117.1933, 'airport', 'san'],
  ['Seattle–Tacoma International Airport (SEA)', 'Seattle, WA', 47.4502, -122.3088, 'airport', 'sea seatac'],
  ['Portland International Airport (PDX)', 'Portland, OR', 45.5898, -122.5951, 'airport', 'pdx'],
  ['Harry Reid International Airport (LAS)', 'Las Vegas, NV', 36.084, -115.1537, 'airport', 'las vegas'],
  ['Phoenix Sky Harbor International Airport (PHX)', 'Phoenix, AZ', 33.4352, -112.0101, 'airport', 'phx'],
  ['Denver International Airport (DEN)', 'Denver, CO', 39.8561, -104.6737, 'airport', 'den'],
  ['Dallas/Fort Worth International Airport (DFW)', 'Dallas, TX', 32.8998, -97.0403, 'airport', 'dfw'],
  ['George Bush Intercontinental Airport (IAH)', 'Houston, TX', 29.9902, -95.3368, 'airport', 'iah'],
  ['Austin–Bergstrom International Airport (AUS)', 'Austin, TX', 30.1975, -97.6664, 'airport', 'aus'],
  ["O'Hare International Airport (ORD)", 'Chicago, IL', 41.9742, -87.9073, 'airport', 'ord ohare'],
  ['Chicago Midway International Airport (MDW)', 'Chicago, IL', 41.7868, -87.7522, 'airport', 'mdw'],
  ['Minneapolis–Saint Paul International Airport (MSP)', 'Minneapolis, MN', 44.8848, -93.2223, 'airport', 'msp'],
  ['Hartsfield–Jackson Atlanta International Airport (ATL)', 'Atlanta, GA', 33.6407, -84.4277, 'airport', 'atl'],
  ['Miami International Airport (MIA)', 'Miami, FL', 25.7959, -80.287, 'airport', 'mia'],
  ['Orlando International Airport (MCO)', 'Orlando, FL', 28.4312, -81.3081, 'airport', 'mco'],
  ['Boston Logan International Airport (BOS)', 'Boston, MA', 42.3656, -71.0096, 'airport', 'bos logan'],
  ['John F. Kennedy International Airport (JFK)', 'Queens, NY', 40.6413, -73.7781, 'airport', 'jfk new york'],
  ['LaGuardia Airport (LGA)', 'Queens, NY', 40.7769, -73.874, 'airport', 'lga new york'],
  ['Newark Liberty International Airport (EWR)', 'Newark, NJ', 40.6895, -74.1745, 'airport', 'ewr'],
  ['Ronald Reagan Washington National Airport (DCA)', 'Arlington, VA', 38.8512, -77.0402, 'airport', 'dca washington'],
  ['Washington Dulles International Airport (IAD)', 'Dulles, VA', 38.9531, -77.4565, 'airport', 'iad washington'],
  ['Philadelphia International Airport (PHL)', 'Philadelphia, PA', 39.8744, -75.2424, 'airport', 'phl'],
  ['Charlotte Douglas International Airport (CLT)', 'Charlotte, NC', 35.2144, -80.9473, 'airport', 'clt'],
  ['Salt Lake City International Airport (SLC)', 'Salt Lake City, UT', 40.7899, -111.9791, 'airport', 'slc'],
  ['Nashville International Airport (BNA)', 'Nashville, TN', 36.1263, -86.6774, 'airport', 'bna'],
  ['Union Square', 'San Francisco, CA', 37.788, -122.4075, 'poi'],
  ['Moscone Center', '747 Howard St, San Francisco, CA', 37.7842, -122.4016, 'poi'],
  ['Ferry Building', '1 Ferry Building, San Francisco, CA', 37.7955, -122.3937, 'poi'],
  ['Salesforce Tower', '415 Mission St, San Francisco, CA', 37.7897, -122.3972, 'poi'],
  ['Times Square', 'Manhattan, New York, NY', 40.758, -73.9855, 'poi'],
  ['Grand Central Terminal', '89 E 42nd St, New York, NY', 40.7527, -73.9772, 'poi'],
  ['Penn Station', 'Manhattan, New York, NY', 40.7506, -73.9935, 'poi'],
  ['Javits Center', '429 11th Ave, New York, NY', 40.7577, -74.0022, 'poi'],
  ['New York Stock Exchange', '11 Wall St, New York, NY', 40.7069, -74.0113, 'poi'],
  ['Los Angeles Convention Center', '1201 S Figueroa St, Los Angeles, CA', 34.0403, -118.2696, 'poi'],
  ['Santa Monica Pier', 'Santa Monica, CA', 34.0094, -118.4973, 'poi'],
  ['Millennium Park', 'Chicago, IL', 41.8826, -87.6226, 'poi', 'loop'],
  ['McCormick Place', '2301 S King Dr, Chicago, IL', 41.8517, -87.6155, 'poi'],
  ['Las Vegas Convention Center', '3150 Paradise Rd, Las Vegas, NV', 36.1314, -115.1517, 'poi'],
  ['Bellagio', '3600 Las Vegas Blvd S, Las Vegas, NV', 36.1126, -115.1767, 'poi', 'strip'],
  ['Boston Common', 'Boston, MA', 42.355, -71.0656, 'poi'],
  ['Boston Convention & Exhibition Center', '415 Summer St, Boston, MA', 42.3459, -71.0446, 'poi', 'seaport bcec'],
  ['Pike Place Market', 'Seattle, WA', 47.6097, -122.3422, 'poi'],
  ['Austin Convention Center', '500 E Cesar Chavez St, Austin, TX', 30.2635, -97.7396, 'poi'],
  ['Miami Beach Convention Center', '1901 Convention Center Dr, Miami Beach, FL', 25.7952, -80.134, 'poi'],
  ['United States Capitol', 'Washington, DC', 38.8899, -77.0091, 'poi'],
  ['Colorado Convention Center', '700 14th St, Denver, CO', 39.7424, -104.9965, 'poi'],
  ['Georgia World Congress Center', '285 Andrew Young Intl Blvd NW, Atlanta, GA', 33.7594, -84.397, 'poi'],
  ['San Francisco', 'California', 37.7749, -122.4194, 'city', 'sf'],
  ['New York', 'New York', 40.7128, -74.006, 'city', 'nyc manhattan'],
  ['Los Angeles', 'California', 34.0522, -118.2437, 'city', 'la'],
  ['Chicago', 'Illinois', 41.8781, -87.6298, 'city'],
  ['Seattle', 'Washington', 47.6062, -122.3321, 'city'],
  ['Austin', 'Texas', 30.2672, -97.7431, 'city'],
  ['Boston', 'Massachusetts', 42.3601, -71.0589, 'city'],
  ['Las Vegas', 'Nevada', 36.1699, -115.1398, 'city'],
  ['Miami', 'Florida', 25.7617, -80.1918, 'city'],
  ['Denver', 'Colorado', 39.7392, -104.9903, 'city'],
  ['Atlanta', 'Georgia', 33.749, -84.388, 'city'],
  ['Washington', 'District of Columbia', 38.9072, -77.0369, 'city', 'dc'],
];

function offlineSearch(q: string, near?: { lat: number; lng: number }): GeoPlace[] {
  const terms = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!terms.length) return [];
  const scored: { place: GeoPlace; score: number }[] = [];
  OFFLINE.forEach(([name, detail, lat, lng, kind, keys], i) => {
    const hay = `${name} ${detail} ${keys ?? ''}`.toLowerCase();
    if (!terms.every((t) => hay.includes(t))) return;
    const words = hay.split(/[^a-z0-9]+/).filter(Boolean);
    // exact word (e.g. an airport code) > word prefix > substring
    const score = terms.reduce(
      (acc, t) => acc + (words.includes(t) ? 3 : words.some((w) => w.startsWith(t)) ? 2 : 0),
      0
    );
    scored.push({ place: { id: `o:${i}`, name, detail, lat, lng, kind }, score });
  });
  scored.sort(
    (a, b) => b.score - a.score || (near ? haversineMiles(near, a.place) - haversineMiles(near, b.place) : 0)
  );
  return scored.slice(0, 7).map((s) => s.place);
}

/* --------------------------------- public -------------------------------- */

export async function geoSearch(
  q: string,
  near?: { lat: number; lng: number }
): Promise<{ places: GeoPlace[]; offline: boolean }> {
  const key = `s:${q.toLowerCase()}:${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ''}`;
  const hit = cached<GeoPlace[]>(key);
  if (hit) return { places: hit, offline: false };
  for (const run of [photonSearch, nominatimSearch]) {
    try {
      const places = await run(q, near);
      return { places: remember(key, dedupe(places)), offline: false };
    } catch {
      /* try the next provider */
    }
  }
  return { places: offlineSearch(q, near), offline: true };
}

export async function geoReverse(lat: number, lng: number): Promise<GeoPlace | null> {
  const key = `r:${lat.toFixed(5)},${lng.toFixed(5)}`;
  const hit = cached<GeoPlace>(key);
  if (hit) return hit;
  for (const run of [photonReverse, nominatimReverse]) {
    try {
      const place = await run(lat, lng);
      if (place) return remember(key, { ...place, lat, lng });
    } catch {
      /* try the next provider */
    }
  }
  return null;
}

export async function geoRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): Promise<GeoRoute> {
  const key = `t:${from.lat.toFixed(5)},${from.lng.toFixed(5)};${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
  const hit = cached<GeoRoute>(key);
  if (hit) return hit;
  try {
    const url = `${GEO.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const data = await getJson<{
      code?: string;
      routes?: { distance: number; duration: number; geometry: { coordinates: [number, number][] } }[];
    }>(url);
    const r = data.routes?.[0];
    if (data.code === 'Ok' && r && r.geometry?.coordinates?.length > 1) {
      return remember(key, {
        coords: decimate(r.geometry.coordinates, 700),
        miles: Math.round((r.distance / 1609.344) * 10) / 10,
        // OSRM durations are free-flow; pad ~15% for city traffic + pickup.
        minutes: Math.max(2, Math.round((r.duration / 60) * 1.15)),
        source: 'osrm',
      });
    }
  } catch {
    /* fall through to the estimate */
  }
  return estimateRoute(from, to);
}

/* -------------------------------- helpers -------------------------------- */

function dedupe(places: GeoPlace[]): GeoPlace[] {
  const seen = new Set<string>();
  return places.filter((p) => {
    const k = `${p.name}|${p.detail}`.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Keep at most `max` points (always the endpoints) — plenty for an SVG line. */
function decimate(coords: [number, number][], max: number): [number, number][] {
  if (coords.length <= max) return coords;
  const step = (coords.length - 1) / (max - 1);
  const out: [number, number][] = [];
  for (let i = 0; i < max; i++) out.push(coords[Math.round(i * step)]);
  return out;
}
