/**
 * Built-in geography for the live traveler map: major business-travel cities
 * (center coordinates + IANA time zone) and their main airports by IATA code.
 *
 * Small on purpose — it covers every city in `MAJOR_CITIES` plus the airports
 * that serve them, so trips can be placed on the map without a geocoding API.
 * Anything we don't recognize simply isn't drawn (the traveler still shows in
 * the list).
 */

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface CityInfo extends GeoPoint {
  name: string;
  tz: string;
}

export interface AirportInfo extends GeoPoint {
  code: string;
  city: string;
  tz: string;
}

const NY = 'America/New_York';
const CHI = 'America/Chicago';
const DEN = 'America/Denver';
const LA = 'America/Los_Angeles';

/** [name, lat, lng, tz, aliases?] */
const CITY_ROWS: ReadonlyArray<readonly [string, number, number, string, string?]> = [
  // United States
  ['New York', 40.7128, -74.006, NY, 'nyc|manhattan|brooklyn'],
  ['San Francisco', 37.7749, -122.4194, LA],
  ['Los Angeles', 34.0522, -118.2437, LA, 'santa monica|hollywood'],
  ['Chicago', 41.8781, -87.6298, CHI],
  ['Houston', 29.7604, -95.3698, CHI],
  ['Phoenix', 33.4484, -112.074, 'America/Phoenix'],
  ['Philadelphia', 39.9526, -75.1652, NY],
  ['Dallas', 32.7767, -96.797, CHI],
  ['Austin', 30.2672, -97.7431, CHI],
  ['San Diego', 32.7157, -117.1611, LA],
  ['San Jose', 37.3382, -121.8863, LA],
  ['San Antonio', 29.4241, -98.4936, CHI],
  ['Seattle', 47.6062, -122.3321, LA, 'bellevue'],
  ['Denver', 39.7392, -104.9903, DEN],
  ['Washington', 38.9072, -77.0369, NY, 'washington dc|washington, dc|d.c.'],
  ['Boston', 42.3601, -71.0589, NY, 'cambridge, ma'],
  ['Nashville', 36.1627, -86.7816, CHI],
  ['Atlanta', 33.749, -84.388, NY],
  ['Miami', 25.7617, -80.1918, NY, 'miami beach'],
  ['Orlando', 28.5383, -81.3792, NY],
  ['Tampa', 27.9506, -82.4572, NY],
  ['Las Vegas', 36.1699, -115.1398, LA],
  ['Portland', 45.5152, -122.6784, LA],
  ['Salt Lake City', 40.7608, -111.891, DEN],
  ['Minneapolis', 44.9778, -93.265, CHI],
  ['Detroit', 42.3314, -83.0458, 'America/Detroit'],
  ['Charlotte', 35.2271, -80.8431, NY],
  ['Raleigh', 35.7796, -78.6382, NY, 'durham'],
  ['Pittsburgh', 40.4406, -79.9959, NY],
  ['Baltimore', 39.2904, -76.6122, NY],
  ['St. Louis', 38.627, -90.1994, CHI, 'st louis|saint louis'],
  ['Kansas City', 39.0997, -94.5786, CHI],
  ['Indianapolis', 39.7684, -86.1581, 'America/Indiana/Indianapolis'],
  ['Columbus', 39.9612, -82.9988, NY],
  ['Cleveland', 41.4993, -81.6944, NY],
  ['Cincinnati', 39.1031, -84.512, NY],
  ['New Orleans', 29.9511, -90.0715, CHI],
  ['Sacramento', 38.5816, -121.4944, LA],
  ['Oakland', 37.8044, -122.2712, LA],
  ['Palo Alto', 37.4419, -122.143, LA, 'mountain view|menlo park'],
  ['Honolulu', 21.3069, -157.8583, 'Pacific/Honolulu'],
  ['Anchorage', 61.2181, -149.9003, 'America/Anchorage'],
  ['Scottsdale', 33.4942, -111.9261, 'America/Phoenix'],
  ['Boulder', 40.015, -105.2705, DEN],
  ['Fort Lauderdale', 26.1224, -80.1373, NY],
  ['Jacksonville', 30.3322, -81.6557, NY],
  ['Milwaukee', 43.0389, -87.9065, CHI],
  ['Albuquerque', 35.0844, -106.6504, DEN],
  ['Oklahoma City', 35.4676, -97.5164, CHI],
  ['Louisville', 38.2527, -85.7585, 'America/Kentucky/Louisville'],
  ['Richmond', 37.5407, -77.436, NY],
  ['Hartford', 41.7658, -72.6734, NY],
  ['Providence', 41.824, -71.4128, NY],
  ['Newark', 40.7357, -74.1724, NY],
  ['Jersey City', 40.7178, -74.0431, NY],
  ['Lakeway', 30.3632, -97.9795, CHI],
  // Canada & Mexico
  ['Toronto', 43.6532, -79.3832, 'America/Toronto'],
  ['Vancouver', 49.2827, -123.1207, 'America/Vancouver'],
  ['Montreal', 45.5017, -73.5673, 'America/Toronto', 'montréal'],
  ['Calgary', 51.0447, -114.0719, 'America/Edmonton'],
  ['Ottawa', 45.4215, -75.6972, 'America/Toronto'],
  ['Mexico City', 19.4326, -99.1332, 'America/Mexico_City', 'cdmx|ciudad de mexico'],
  ['Guadalajara', 20.6597, -103.3496, 'America/Mexico_City'],
  ['Monterrey', 25.6866, -100.3161, 'America/Monterrey'],
  ['Cancun', 21.1619, -86.8515, 'America/Cancun', 'cancún'],
  // Latin America
  ['São Paulo', -23.5505, -46.6333, 'America/Sao_Paulo', 'sao paulo'],
  ['Rio de Janeiro', -22.9068, -43.1729, 'America/Sao_Paulo'],
  ['Buenos Aires', -34.6037, -58.3816, 'America/Argentina/Buenos_Aires'],
  ['Santiago', -33.4489, -70.6693, 'America/Santiago'],
  ['Bogotá', 4.711, -74.0721, 'America/Bogota', 'bogota'],
  ['Lima', -12.0464, -77.0428, 'America/Lima'],
  ['Panama City', 8.9824, -79.5199, 'America/Panama'],
  ['San Juan', 18.4655, -66.1057, 'America/Puerto_Rico'],
  // Europe
  ['London', 51.5074, -0.1278, 'Europe/London', 'shoreditch|westminster'],
  ['Manchester', 53.4808, -2.2426, 'Europe/London'],
  ['Edinburgh', 55.9533, -3.1883, 'Europe/London'],
  ['Dublin', 53.3498, -6.2603, 'Europe/Dublin'],
  ['Paris', 48.8566, 2.3522, 'Europe/Paris'],
  ['Nice', 43.7102, 7.262, 'Europe/Paris'],
  ['Berlin', 52.52, 13.405, 'Europe/Berlin', 'mitte|kreuzberg'],
  ['Munich', 48.1351, 11.582, 'Europe/Berlin', 'münchen|munchen'],
  ['Frankfurt', 50.1109, 8.6821, 'Europe/Berlin'],
  ['Hamburg', 53.5511, 9.9937, 'Europe/Berlin'],
  ['Amsterdam', 52.3676, 4.9041, 'Europe/Amsterdam'],
  ['Brussels', 50.8503, 4.3517, 'Europe/Brussels'],
  ['Zurich', 47.3769, 8.5417, 'Europe/Zurich', 'zürich'],
  ['Geneva', 46.2044, 6.1432, 'Europe/Zurich'],
  ['Vienna', 48.2082, 16.3738, 'Europe/Vienna'],
  ['Milan', 45.4642, 9.19, 'Europe/Rome', 'milano'],
  ['Rome', 41.9028, 12.4964, 'Europe/Rome', 'roma'],
  ['Madrid', 40.4168, -3.7038, 'Europe/Madrid'],
  ['Barcelona', 41.3851, 2.1734, 'Europe/Madrid'],
  ['Lisbon', 38.7223, -9.1393, 'Europe/Lisbon', 'lisboa'],
  ['Copenhagen', 55.6761, 12.5683, 'Europe/Copenhagen'],
  ['Stockholm', 59.3293, 18.0686, 'Europe/Stockholm'],
  ['Oslo', 59.9139, 10.7522, 'Europe/Oslo'],
  ['Helsinki', 60.1699, 24.9384, 'Europe/Helsinki'],
  ['Warsaw', 52.2297, 21.0122, 'Europe/Warsaw'],
  ['Prague', 50.0755, 14.4378, 'Europe/Prague'],
  ['Budapest', 47.4979, 19.0402, 'Europe/Budapest'],
  ['Athens', 37.9838, 23.7275, 'Europe/Athens'],
  ['Istanbul', 41.0082, 28.9784, 'Europe/Istanbul'],
  ['Reykjavik', 64.1466, -21.9426, 'Atlantic/Reykjavik', 'reykjavík'],
  // Middle East & Africa
  ['Dubai', 25.2048, 55.2708, 'Asia/Dubai'],
  ['Abu Dhabi', 24.4539, 54.3773, 'Asia/Dubai'],
  ['Doha', 25.2854, 51.531, 'Asia/Qatar'],
  ['Riyadh', 24.7136, 46.6753, 'Asia/Riyadh'],
  ['Tel Aviv', 32.0853, 34.7818, 'Asia/Jerusalem', 'tel aviv-yafo'],
  ['Cairo', 30.0444, 31.2357, 'Africa/Cairo'],
  ['Johannesburg', -26.2041, 28.0473, 'Africa/Johannesburg'],
  ['Cape Town', -33.9249, 18.4241, 'Africa/Johannesburg'],
  ['Nairobi', -1.2921, 36.8219, 'Africa/Nairobi'],
  ['Lagos', 6.5244, 3.3792, 'Africa/Lagos'],
  // Asia-Pacific
  ['Tokyo', 35.6762, 139.6503, 'Asia/Tokyo', 'shinjuku|shibuya|minato'],
  ['Osaka', 34.6937, 135.5023, 'Asia/Tokyo'],
  ['Seoul', 37.5665, 126.978, 'Asia/Seoul'],
  ['Beijing', 39.9042, 116.4074, 'Asia/Shanghai'],
  ['Shanghai', 31.2304, 121.4737, 'Asia/Shanghai'],
  ['Shenzhen', 22.5431, 114.0579, 'Asia/Shanghai'],
  ['Hong Kong', 22.3193, 114.1694, 'Asia/Hong_Kong'],
  ['Taipei', 25.033, 121.5654, 'Asia/Taipei'],
  ['Singapore', 1.3521, 103.8198, 'Asia/Singapore'],
  ['Bangkok', 13.7563, 100.5018, 'Asia/Bangkok'],
  ['Kuala Lumpur', 3.139, 101.6869, 'Asia/Kuala_Lumpur'],
  ['Jakarta', -6.2088, 106.8456, 'Asia/Jakarta'],
  ['Manila', 14.5995, 120.9842, 'Asia/Manila'],
  ['Ho Chi Minh City', 10.8231, 106.6297, 'Asia/Ho_Chi_Minh', 'saigon'],
  ['Mumbai', 19.076, 72.8777, 'Asia/Kolkata', 'bombay'],
  ['Delhi', 28.7041, 77.1025, 'Asia/Kolkata', 'new delhi'],
  ['Bengaluru', 12.9716, 77.5946, 'Asia/Kolkata', 'bangalore'],
  ['Hyderabad', 17.385, 78.4867, 'Asia/Kolkata'],
  ['Sydney', -33.8688, 151.2093, 'Australia/Sydney'],
  ['Melbourne', -37.8136, 144.9631, 'Australia/Melbourne'],
  ['Brisbane', -27.4698, 153.0251, 'Australia/Brisbane'],
  ['Perth', -31.9505, 115.8605, 'Australia/Perth'],
  ['Auckland', -36.8485, 174.7633, 'Pacific/Auckland'],
];

/** [IATA, lat, lng, city] — the city must be a CITY_ROWS name. */
const AIRPORT_ROWS: ReadonlyArray<readonly [string, number, number, string]> = [
  // United States
  ['JFK', 40.6413, -73.7781, 'New York'],
  ['LGA', 40.7769, -73.874, 'New York'],
  ['EWR', 40.6895, -74.1745, 'Newark'],
  ['SFO', 37.6213, -122.379, 'San Francisco'],
  ['OAK', 37.7126, -122.2197, 'Oakland'],
  ['SJC', 37.3639, -121.9289, 'San Jose'],
  ['LAX', 33.9416, -118.4085, 'Los Angeles'],
  ['BUR', 34.2007, -118.3585, 'Los Angeles'],
  ['SAN', 32.7338, -117.1933, 'San Diego'],
  ['ORD', 41.9742, -87.9073, 'Chicago'],
  ['MDW', 41.7868, -87.7522, 'Chicago'],
  ['AUS', 30.1975, -97.6664, 'Austin'],
  ['DFW', 32.8998, -97.0403, 'Dallas'],
  ['DAL', 32.8471, -96.8518, 'Dallas'],
  ['IAH', 29.9902, -95.3368, 'Houston'],
  ['HOU', 29.6454, -95.2789, 'Houston'],
  ['SAT', 29.5337, -98.4698, 'San Antonio'],
  ['PHX', 33.4352, -112.0101, 'Phoenix'],
  ['PHL', 39.8744, -75.2424, 'Philadelphia'],
  ['SEA', 47.4502, -122.3088, 'Seattle'],
  ['DEN', 39.8561, -104.6737, 'Denver'],
  ['DCA', 38.8512, -77.0402, 'Washington'],
  ['IAD', 38.9531, -77.4565, 'Washington'],
  ['BWI', 39.1754, -76.6683, 'Baltimore'],
  ['BOS', 42.3656, -71.0096, 'Boston'],
  ['BNA', 36.1263, -86.6774, 'Nashville'],
  ['ATL', 33.6407, -84.4277, 'Atlanta'],
  ['MIA', 25.7959, -80.287, 'Miami'],
  ['FLL', 26.0742, -80.1506, 'Fort Lauderdale'],
  ['MCO', 28.4312, -81.3081, 'Orlando'],
  ['TPA', 27.9755, -82.5332, 'Tampa'],
  ['LAS', 36.084, -115.1537, 'Las Vegas'],
  ['PDX', 45.5898, -122.5951, 'Portland'],
  ['SLC', 40.7899, -111.9791, 'Salt Lake City'],
  ['MSP', 44.8848, -93.2223, 'Minneapolis'],
  ['DTW', 42.2162, -83.3554, 'Detroit'],
  ['CLT', 35.2144, -80.9473, 'Charlotte'],
  ['RDU', 35.8801, -78.788, 'Raleigh'],
  ['PIT', 40.4915, -80.2329, 'Pittsburgh'],
  ['STL', 38.7499, -90.3748, 'St. Louis'],
  ['MCI', 39.2976, -94.7139, 'Kansas City'],
  ['IND', 39.7173, -86.2944, 'Indianapolis'],
  ['CMH', 39.998, -82.8919, 'Columbus'],
  ['CLE', 41.4058, -81.8539, 'Cleveland'],
  ['CVG', 39.0489, -84.6678, 'Cincinnati'],
  ['MSY', 29.9934, -90.258, 'New Orleans'],
  ['SMF', 38.6951, -121.5908, 'Sacramento'],
  ['HNL', 21.3245, -157.9251, 'Honolulu'],
  ['ANC', 61.1743, -149.9962, 'Anchorage'],
  ['JAX', 30.4941, -81.6879, 'Jacksonville'],
  ['MKE', 42.9476, -87.8966, 'Milwaukee'],
  ['ABQ', 35.0402, -106.609, 'Albuquerque'],
  ['OKC', 35.3931, -97.6007, 'Oklahoma City'],
  ['SDF', 38.1744, -85.736, 'Louisville'],
  ['RIC', 37.5052, -77.3197, 'Richmond'],
  ['BDL', 41.9389, -72.6832, 'Hartford'],
  ['PVD', 41.724, -71.4283, 'Providence'],
  // Canada & Mexico
  ['YYZ', 43.6777, -79.6248, 'Toronto'],
  ['YVR', 49.1967, -123.1815, 'Vancouver'],
  ['YUL', 45.4706, -73.7408, 'Montreal'],
  ['YYC', 51.1215, -114.0076, 'Calgary'],
  ['YOW', 45.3225, -75.6692, 'Ottawa'],
  ['MEX', 19.4361, -99.0719, 'Mexico City'],
  ['GDL', 20.5218, -103.3112, 'Guadalajara'],
  ['MTY', 25.7785, -100.1069, 'Monterrey'],
  ['CUN', 21.0365, -86.8771, 'Cancun'],
  // Latin America
  ['GRU', -23.4356, -46.4731, 'São Paulo'],
  ['GIG', -22.809, -43.2506, 'Rio de Janeiro'],
  ['EZE', -34.8222, -58.5358, 'Buenos Aires'],
  ['SCL', -33.393, -70.7858, 'Santiago'],
  ['BOG', 4.7016, -74.1469, 'Bogotá'],
  ['LIM', -12.0219, -77.1143, 'Lima'],
  ['PTY', 9.0714, -79.3835, 'Panama City'],
  ['SJU', 18.4394, -66.0018, 'San Juan'],
  // Europe
  ['LHR', 51.47, -0.4543, 'London'],
  ['LGW', 51.1537, -0.1821, 'London'],
  ['LCY', 51.5048, 0.0495, 'London'],
  ['STN', 51.886, 0.2389, 'London'],
  ['MAN', 53.3537, -2.275, 'Manchester'],
  ['EDI', 55.9508, -3.3615, 'Edinburgh'],
  ['DUB', 53.4264, -6.2499, 'Dublin'],
  ['CDG', 49.0097, 2.5479, 'Paris'],
  ['ORY', 48.7262, 2.3652, 'Paris'],
  ['NCE', 43.6584, 7.2159, 'Nice'],
  ['BER', 52.3667, 13.5033, 'Berlin'],
  ['MUC', 48.3538, 11.7861, 'Munich'],
  ['FRA', 50.0379, 8.5622, 'Frankfurt'],
  ['HAM', 53.6304, 9.9882, 'Hamburg'],
  ['AMS', 52.3105, 4.7683, 'Amsterdam'],
  ['BRU', 50.901, 4.4856, 'Brussels'],
  ['ZRH', 47.4582, 8.5555, 'Zurich'],
  ['GVA', 46.2381, 6.109, 'Geneva'],
  ['VIE', 48.1103, 16.5697, 'Vienna'],
  ['MXP', 45.6306, 8.7281, 'Milan'],
  ['LIN', 45.4451, 9.2767, 'Milan'],
  ['FCO', 41.8003, 12.2389, 'Rome'],
  ['MAD', 40.4983, -3.5676, 'Madrid'],
  ['BCN', 41.2974, 2.0833, 'Barcelona'],
  ['LIS', 38.7742, -9.1342, 'Lisbon'],
  ['CPH', 55.618, 12.6508, 'Copenhagen'],
  ['ARN', 59.6498, 17.9238, 'Stockholm'],
  ['OSL', 60.1976, 11.1004, 'Oslo'],
  ['HEL', 60.3172, 24.9633, 'Helsinki'],
  ['WAW', 52.1657, 20.9671, 'Warsaw'],
  ['PRG', 50.1008, 14.26, 'Prague'],
  ['BUD', 47.437, 19.2556, 'Budapest'],
  ['ATH', 37.9364, 23.9445, 'Athens'],
  ['IST', 41.2753, 28.7519, 'Istanbul'],
  ['KEF', 63.985, -22.6056, 'Reykjavik'],
  // Middle East & Africa
  ['DXB', 25.2532, 55.3657, 'Dubai'],
  ['AUH', 24.433, 54.6511, 'Abu Dhabi'],
  ['DOH', 25.2731, 51.6081, 'Doha'],
  ['RUH', 24.9576, 46.6988, 'Riyadh'],
  ['TLV', 32.0055, 34.8854, 'Tel Aviv'],
  ['CAI', 30.1219, 31.4056, 'Cairo'],
  ['JNB', -26.1392, 28.246, 'Johannesburg'],
  ['CPT', -33.9715, 18.6021, 'Cape Town'],
  ['NBO', -1.3192, 36.9278, 'Nairobi'],
  ['LOS', 6.5774, 3.3212, 'Lagos'],
  // Asia-Pacific
  ['HND', 35.5494, 139.7798, 'Tokyo'],
  ['NRT', 35.772, 140.3929, 'Tokyo'],
  ['KIX', 34.432, 135.2304, 'Osaka'],
  ['ICN', 37.4602, 126.4407, 'Seoul'],
  ['PEK', 40.0799, 116.6031, 'Beijing'],
  ['PKX', 39.5098, 116.4105, 'Beijing'],
  ['PVG', 31.1443, 121.8083, 'Shanghai'],
  ['SZX', 22.6393, 113.8107, 'Shenzhen'],
  ['HKG', 22.308, 113.9185, 'Hong Kong'],
  ['TPE', 25.0797, 121.2342, 'Taipei'],
  ['SIN', 1.3644, 103.9915, 'Singapore'],
  ['BKK', 13.69, 100.7501, 'Bangkok'],
  ['KUL', 2.7456, 101.7072, 'Kuala Lumpur'],
  ['CGK', -6.1256, 106.6559, 'Jakarta'],
  ['MNL', 14.5086, 121.0194, 'Manila'],
  ['SGN', 10.8188, 106.652, 'Ho Chi Minh City'],
  ['BOM', 19.0896, 72.8656, 'Mumbai'],
  ['DEL', 28.5562, 77.1, 'Delhi'],
  ['BLR', 13.1986, 77.7066, 'Bengaluru'],
  ['HYD', 17.2403, 78.4294, 'Hyderabad'],
  ['SYD', -33.9399, 151.1753, 'Sydney'],
  ['MEL', -37.669, 144.841, 'Melbourne'],
  ['BNE', -27.3842, 153.1175, 'Brisbane'],
  ['PER', -31.9385, 115.9672, 'Perth'],
  ['AKL', -37.0082, 174.785, 'Auckland'],
];

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

export const CITIES: ReadonlyMap<string, CityInfo> = new Map(
  CITY_ROWS.map(([name, lat, lng, tz]) => [name, { name, lat, lng, tz }])
);

export const AIRPORTS: ReadonlyMap<string, AirportInfo> = new Map(
  AIRPORT_ROWS.map(([code, lat, lng, city]) => [
    code,
    { code, lat, lng, city, tz: CITIES.get(city)?.tz ?? 'UTC' },
  ])
);

/** Folded name/alias → city, longest names first so "new york" wins over "york". */
const CITY_KEYS: ReadonlyArray<readonly [string, CityInfo]> = CITY_ROWS.flatMap(([name, , , , aliases]) => {
  const city = CITIES.get(name)!;
  const keys = [name, ...(aliases ? aliases.split('|') : [])].map(fold);
  return keys.map((k) => [k, city] as const);
}).sort((a, b) => b[0].length - a[0].length);

/** Main airport for each city (first listed), for "home city → airport" defaults. */
const CITY_AIRPORT = new Map<string, AirportInfo>();
for (const a of AIRPORTS.values()) if (!CITY_AIRPORT.has(a.city)) CITY_AIRPORT.set(a.city, a);

export function airportByCode(code: string | undefined | null): AirportInfo | null {
  if (!code) return null;
  return AIRPORTS.get(code.trim().toUpperCase()) ?? null;
}

export function mainAirportFor(city: string): AirportInfo | null {
  return CITY_AIRPORT.get(city) ?? null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD_RE = new Map<string, RegExp>();
function hasWord(hay: string, key: string): boolean {
  let re = WORD_RE.get(key);
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9])${escapeRe(key)}($|[^a-z0-9])`);
    WORD_RE.set(key, re);
  }
  return re.test(hay);
}

/**
 * Find a known city in free text ("The Standard, New York", "Downtown Austin",
 * "Seattle, WA", "LHR"). Comma-separated parts are tried from last to first
 * (addresses put the city after the venue), then a bare IATA code.
 */
export function findCity(text: string | undefined | null): CityInfo | null {
  if (!text) return null;
  const parts = text.split(',').map(fold).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    for (const [key, city] of CITY_KEYS) if (hasWord(parts[i], key)) return city;
  }
  const all = fold(text);
  for (const [key, city] of CITY_KEYS) if (hasWord(all, key)) return city;
  const code = text.match(/\b([A-Z]{3})\b/);
  const ap = code ? airportByCode(code[1]) : null;
  return ap ? CITIES.get(ap.city) ?? null : null;
}

/* ------------------------------ geometry ------------------------------ */

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Point a fraction `f` (0..1) of the way along the great circle from a to b. */
export function greatCirclePoint(a: GeoPoint, b: GeoPoint, f: number): GeoPoint {
  const φ1 = rad(a.lat);
  const λ1 = rad(a.lng);
  const φ2 = rad(b.lat);
  const λ2 = rad(b.lng);
  const d = distanceKm(a, b) / R_KM;
  if (d < 1e-9) return { lat: a.lat, lng: a.lng };
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
  const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
  const z = A * Math.sin(φ1) + B * Math.sin(φ2);
  return { lat: deg(Math.atan2(z, Math.sqrt(x * x + y * y))), lng: deg(Math.atan2(y, x)) };
}

/**
 * Sample a great-circle arc. Longitudes are unwrapped so consecutive points
 * never jump by 360° (an arc across the date line keeps going past ±180).
 */
export function greatCircleArc(a: GeoPoint, b: GeoPoint, steps = 64): GeoPoint[] {
  const out: GeoPoint[] = [];
  let prevLng = a.lng;
  for (let i = 0; i <= steps; i++) {
    const p = greatCirclePoint(a, b, i / steps);
    let lng = p.lng;
    while (lng - prevLng > 180) lng -= 360;
    while (lng - prevLng < -180) lng += 360;
    out.push({ lat: p.lat, lng });
    prevLng = lng;
  }
  return out;
}

/* ------------------------------ time zones ----------------------------- */

const DTF = new Map<string, Intl.DateTimeFormat>();
function partsIn(tz: string, ms: number): Record<string, number> {
  let f = DTF.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      f = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
    DTF.set(tz, f);
  }
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return out;
}

/** Offset of a zone from UTC at an instant, in minutes (e.g. -300 for New York in winter). */
export function tzOffsetMinutes(tz: string, ms: number): number {
  const p = partsIn(tz, ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * Wall-clock time in a zone → epoch ms. `local` is "YYYY-MM-DD" or
 * "YYYY-MM-DDTHH:mm[:ss]" with no offset (how flight APIs report local times).
 */
export function zonedToEpoch(local: string, tz: string | undefined): number {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  if (!tz) {
    // No zone known: treat it as the viewer's local wall time.
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)).getTime();
  }
  const off1 = tzOffsetMinutes(tz, guess);
  const t = guess - off1 * 60000;
  const off2 = tzOffsetMinutes(tz, t);
  return off2 === off1 ? t : guess - off2 * 60000;
}

/** Parse a timestamp: absolute when it carries Z/offset, else local to `tz`. */
export function parseStamp(s: string | undefined, tz: string | undefined): number {
  if (!s) return NaN;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s.trim())) return Date.parse(s);
  return zonedToEpoch(s, tz);
}

/** "5:36 am" in a zone (or the viewer's zone when none). */
export function clockIn(ms: number, tz?: string): string {
  try {
    return new Date(ms)
      .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })
      .replace(/\s?AM$/, ' am')
      .replace(/\s?PM$/, ' pm');
  } catch {
    return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  }
}
