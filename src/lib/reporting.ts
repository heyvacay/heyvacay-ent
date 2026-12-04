/**
 * "Ask for any report" — a natural-language reporting engine over the
 * company's REAL workspace data (AppState): travel bookings (flights, hotels,
 * rides), expenses, the points ledger and budgets.
 *
 *   answerQuestion("how much did Marcus spend on hotels in Q4", state, today)
 *
 * parses the question into a structured ReportSpec (measure, grouping,
 * filters, date range), runs it against the data and returns rows + a one-line
 * summary + the filters that were applied. When a word can't be matched to the
 * data (an unknown person, city, airline…) it answers "couldn't understand X"
 * instead of returning a misleading number.
 *
 * Conventions (stated in every answer's "applied" list):
 *  - Travel spend excludes cancelled/declined bookings unless asked; pending
 *    approvals count as committed spend (same as the Reports tabs & budgets).
 *  - Expenses exclude rejected expenses unless asked.
 *  - Bookings are dated by booking date unless the question is about travel
 *    dates ("upcoming", "next month", "travelling", "travel date"…).
 *
 * Pure + dependency-free (only relative type imports) so it runs in the test
 * harness under plain Node: see tests/reporting.test.ts.
 */

import type { AppState, Booking, Budget, BudgetScope, Expense } from './types';
import { companyTimeZone, dayKey } from './dates';
import { budgetWindow, spendForPeriod } from './budgetPeriod';

/* =================================================================== */
/*  Types                                                               */
/* =================================================================== */

export type Dim =
  | 'department'
  | 'person'
  | 'type'
  | 'airline'
  | 'hotel'
  | 'city'
  | 'category'
  | 'merchant'
  | 'status'
  | 'booker'
  | 'month'
  | 'quarter'
  | 'year'
  | 'week'
  | 'item';

export type Measure =
  | 'spend'
  | 'savings'
  | 'market'
  | 'savingsRate'
  | 'count'
  | 'travelers'
  | 'points'
  | 'nightly'
  | 'budget';

export type Domain = 'travel' | 'expenses' | 'all' | 'points';

export interface Filter {
  dim: Dim;
  /** Canonical values (as they appear in the data); OR-ed together. */
  values: string[];
  /** Match by substring (hotel brand "Marriott" → "Courtyard by Marriott"). */
  contains?: boolean;
}

export interface DateRange {
  from: string; // yyyy-mm-dd inclusive
  to: string; // yyyy-mm-dd inclusive
  label: string;
}

export interface ReportSpec {
  domain: Domain;
  measure: Measure;
  /** Average instead of total. */
  avg: boolean;
  /** For averages: average per distinct person / department / … instead of
   *  per booking/expense. */
  avgPer?: Dim;
  groupBy?: Dim;
  splitBy?: Dim;
  filters: Filter[];
  range?: DateRange;
  /** Second period for "this month vs last month". */
  compareRange?: DateRange;
  basis: 'booked' | 'travel';
  /** Include cancelled bookings / rejected expenses. */
  includeAllStatuses: boolean;
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  order: 'desc' | 'asc';
  /** "Today" the question was asked (bounds time-series buckets). */
  asOf?: string;
}

export interface ReportRow {
  key: string;
  label: string;
  split?: string;
  value: number;
  /** Records behind the row. */
  count: number;
  /** For budgets: the budget limit. */
  cap?: number;
  /** Extra context, e.g. date + person for an itemised row. */
  detail?: string;
}

export type ValueFormat = 'money' | 'number' | 'percent' | 'points';

/** One line of "what was applied". `remove` names the spec part a UI can drop. */
export interface AppliedFilter {
  label: string;
  value: string;
  remove?: { kind: 'filter'; index: number } | { kind: 'range' | 'compare' | 'min' | 'max' | 'statuses' };
}

/** The spec with one applied part removed (for removable filter chips). */
export function withoutApplied(spec: ReportSpec, r: NonNullable<AppliedFilter['remove']>): ReportSpec {
  switch (r.kind) {
    case 'filter':
      return { ...spec, filters: spec.filters.filter((_, i) => i !== r.index) };
    case 'range':
      return { ...spec, range: spec.compareRange, compareRange: undefined };
    case 'compare':
      return { ...spec, compareRange: undefined };
    case 'min':
      return { ...spec, minAmount: undefined };
    case 'max':
      return { ...spec, maxAmount: undefined };
    case 'statuses':
      return { ...spec, includeAllStatuses: false };
  }
}

export interface ReportAnswer {
  kind: 'answer' | 'unsure';
  spec: ReportSpec;
  title: string;
  summary: string;
  applied: AppliedFilter[];
  notes: string[];
  rows: ReportRow[];
  /** Headline value over the whole filtered set. */
  total: number;
  /** Records that matched the filters. */
  matched: number;
  format: ValueFormat;
  /** Rows are time buckets in calendar order (render as a column chart). */
  chronological: boolean;
  unsure?: { message: string; suggestions: string[] };
}

/* =================================================================== */
/*  Labels                                                              */
/* =================================================================== */

export const DIM_LABEL: Record<Dim, string> = {
  department: 'Department',
  person: 'Traveler',
  type: 'Type',
  airline: 'Airline',
  hotel: 'Hotel',
  city: 'City',
  category: 'Category',
  merchant: 'Merchant',
  status: 'Status',
  booker: 'Booked by',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
  week: 'Week',
  item: 'Item',
};

export const MEASURE_LABEL: Record<Measure, string> = {
  spend: 'Spend',
  savings: 'Savings vs market',
  market: 'Market price',
  savingsRate: 'Savings rate',
  count: 'Count',
  travelers: 'Travelers',
  points: 'Points',
  nightly: 'Avg nightly rate',
  budget: 'Budget used',
};

export const DOMAIN_LABEL: Record<Domain, string> = {
  travel: 'Travel bookings',
  expenses: 'Expenses',
  all: 'Travel + expenses',
  points: 'Points ledger',
};

/** Dimensions offered in the builder. */
export const GROUPABLE: Dim[] = [
  'department',
  'person',
  'type',
  'airline',
  'hotel',
  'city',
  'category',
  'merchant',
  'status',
  'booker',
  'month',
  'quarter',
  'year',
  'week',
  'item',
];

export const MEASURES: Measure[] = ['spend', 'savings', 'savingsRate', 'market', 'count', 'travelers', 'nightly', 'points', 'budget'];

/** Plural nouns for group summaries ("across 5 departments"). */
const DIM_PLURAL: Record<Dim, string> = {
  department: 'departments',
  person: 'travelers',
  type: 'types',
  airline: 'airlines',
  hotel: 'hotels',
  city: 'cities',
  category: 'categories',
  merchant: 'merchants',
  status: 'statuses',
  booker: 'bookers',
  month: 'months',
  quarter: 'quarters',
  year: 'years',
  week: 'weeks',
  item: 'items',
};

export const TIME_DIMS: Dim[] = ['month', 'quarter', 'year', 'week'];

/* =================================================================== */
/*  Dates (pure ISO arithmetic — no timezone drift)                     */
/* =================================================================== */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_FULL = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

const pad = (n: number) => String(n).padStart(2, '0');
function iso(y: number, m0: number, d: number): string {
  const dt = new Date(Date.UTC(y, m0, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
function parts(s: string) {
  return { y: Number(s.slice(0, 4)), m0: Number(s.slice(5, 7)) - 1, d: Number(s.slice(8, 10)) };
}
function addDaysIso(s: string, n: number): string {
  const p = parts(s);
  return iso(p.y, p.m0, p.d + n);
}
function dow(s: string): number {
  const p = parts(s);
  return new Date(Date.UTC(p.y, p.m0, p.d)).getUTCDay();
}
export function fmtDay(s: string, withYear = true): string {
  const p = parts(s);
  return `${MONTHS[p.m0]} ${p.d}${withYear ? `, ${p.y}` : ''}`;
}
function rangeLabelDates(from: string, to: string): string {
  if (to >= '9999') return `from ${fmtDay(from)}`;
  if (from <= '0001') return `through ${fmtDay(to)}`;
  if (from === to) return fmtDay(from);
  const a = parts(from);
  const b = parts(to);
  return a.y === b.y ? `${fmtDay(from, false)} – ${fmtDay(to)}` : `${fmtDay(from)} – ${fmtDay(to)}`;
}
const quarterOf = (m0: number) => Math.floor(m0 / 3) + 1;

/** yyyy-mm-dd of a record (createdAt may be a full ISO timestamp). */
const day = (s: string | undefined) => (s ?? '').slice(0, 10);

/* =================================================================== */
/*  Reference data: airlines, hotel brands, cities                      */
/* =================================================================== */

const KNOWN_AIRLINES: { name: string; aliases: string[] }[] = [
  { name: 'United', aliases: ['united airlines', 'united'] },
  { name: 'Delta', aliases: ['delta air lines', 'delta airlines', 'delta'] },
  { name: 'American', aliases: ['american airlines', 'american air', 'american'] },
  { name: 'Alaska', aliases: ['alaska airlines', 'alaska air', 'alaska'] },
  { name: 'Southwest', aliases: ['southwest airlines', 'southwest'] },
  { name: 'JetBlue', aliases: ['jetblue airways', 'jetblue', 'jet blue'] },
  { name: 'Spirit', aliases: ['spirit airlines', 'spirit'] },
  { name: 'Frontier', aliases: ['frontier airlines', 'frontier'] },
  { name: 'Hawaiian', aliases: ['hawaiian airlines', 'hawaiian'] },
  { name: 'Lufthansa', aliases: ['lufthansa'] },
  { name: 'British Airways', aliases: ['british airways', 'ba'] },
  { name: 'Air France', aliases: ['air france'] },
  { name: 'KLM', aliases: ['klm royal dutch airlines', 'klm'] },
  { name: 'Emirates', aliases: ['emirates'] },
  { name: 'Qatar Airways', aliases: ['qatar airways', 'qatar'] },
  { name: 'Air Canada', aliases: ['air canada'] },
  { name: 'Virgin Atlantic', aliases: ['virgin atlantic'] },
  { name: 'Singapore Airlines', aliases: ['singapore airlines'] },
  { name: 'Turkish Airlines', aliases: ['turkish airlines', 'turkish'] },
  { name: 'Swiss', aliases: ['swiss international air lines', 'swiss air', 'swiss'] },
  { name: 'Iberia', aliases: ['iberia'] },
  { name: 'Aer Lingus', aliases: ['aer lingus'] },
  { name: 'Qantas', aliases: ['qantas'] },
  { name: 'Etihad', aliases: ['etihad airways', 'etihad'] },
  { name: 'Cathay Pacific', aliases: ['cathay pacific', 'cathay'] },
  { name: 'ANA', aliases: ['all nippon airways', 'ana'] },
  { name: 'Japan Airlines', aliases: ['japan airlines', 'jal'] },
  { name: 'Aeromexico', aliases: ['aeromexico'] },
  { name: 'WestJet', aliases: ['westjet'] },
  { name: 'Sun Country', aliases: ['sun country airlines', 'sun country'] },
  { name: 'Breeze', aliases: ['breeze airways', 'breeze'] },
];

const HOTEL_BRANDS = [
  'Marriott', 'Hilton', 'Hyatt', 'Sheraton', 'Westin', 'Kimpton', 'Four Seasons', 'Ritz-Carlton',
  'Holiday Inn', 'Hampton', 'Courtyard', 'Fairfield', 'Residence Inn', 'DoubleTree', 'Embassy Suites',
  'InterContinental', 'Crowne Plaza', 'Best Western', 'Wyndham', 'Radisson', 'Fairmont', 'Omni',
  'Loews', 'Novotel', 'Ibis', 'Accor', 'Sofitel', 'Moxy', 'Aloft', 'Ace Hotel', 'Pod', 'Standard',
  'Hotel Indigo', 'Canopy', 'Waldorf', 'Conrad', 'St. Regis', 'JW Marriott', 'Le Meridien', 'Renaissance',
];

/** IATA airport → city (common business routes). */
export const IATA_CITY: Record<string, string> = {
  JFK: 'New York', LGA: 'New York', EWR: 'New York', NYC: 'New York',
  SFO: 'San Francisco', OAK: 'San Francisco', SJC: 'San Jose',
  LAX: 'Los Angeles', BUR: 'Los Angeles', SAN: 'San Diego',
  SEA: 'Seattle', PDX: 'Portland', AUS: 'Austin', DFW: 'Dallas', DAL: 'Dallas', IAH: 'Houston', HOU: 'Houston',
  ORD: 'Chicago', MDW: 'Chicago', BOS: 'Boston', MIA: 'Miami', FLL: 'Fort Lauderdale', MCO: 'Orlando',
  ATL: 'Atlanta', DEN: 'Denver', PHX: 'Phoenix', LAS: 'Las Vegas', MSP: 'Minneapolis', DTW: 'Detroit',
  PHL: 'Philadelphia', IAD: 'Washington', DCA: 'Washington', BWI: 'Baltimore', CLT: 'Charlotte',
  SLC: 'Salt Lake City', BNA: 'Nashville', RDU: 'Raleigh', SAT: 'San Antonio', MSY: 'New Orleans',
  HNL: 'Honolulu', YYZ: 'Toronto', YVR: 'Vancouver', YUL: 'Montreal', MEX: 'Mexico City', CUN: 'Cancun',
  LHR: 'London', LGW: 'London', LCY: 'London', CDG: 'Paris', ORY: 'Paris', FRA: 'Frankfurt', MUC: 'Munich',
  AMS: 'Amsterdam', DUB: 'Dublin', MAD: 'Madrid', BCN: 'Barcelona', FCO: 'Rome', MXP: 'Milan', ZRH: 'Zurich',
  BER: 'Berlin', CPH: 'Copenhagen', ARN: 'Stockholm', LIS: 'Lisbon', IST: 'Istanbul', DXB: 'Dubai',
  DOH: 'Doha', SIN: 'Singapore', HKG: 'Hong Kong', NRT: 'Tokyo', HND: 'Tokyo', ICN: 'Seoul', SYD: 'Sydney',
  MEL: 'Melbourne', BOM: 'Mumbai', DEL: 'Delhi', GRU: 'São Paulo', TLV: 'Tel Aviv',
};

const CITY_ALIASES: Record<string, string[]> = {
  'New York': ['new york city', 'new york', 'nyc', 'manhattan', 'brooklyn'],
  'San Francisco': ['san francisco', 'san fran', 'sf', 'bay area'],
  'Los Angeles': ['los angeles', 'la'],
  Washington: ['washington dc', 'washington d.c.', 'washington', 'dc'],
  'Las Vegas': ['las vegas', 'vegas'],
};

const KNOWN_CITIES: string[] = Array.from(new Set(Object.values(IATA_CITY)));

/** Canonical short airline name ("Delta Air Lines" → "Delta"). */
export function normalizeAirline(raw: string | undefined): string | undefined {
  const s = (raw ?? '').trim();
  if (!s) return undefined;
  const low = s.toLowerCase();
  for (const a of KNOWN_AIRLINES) {
    if (a.aliases.some((al) => al.length > 3 && (low === al || low.startsWith(`${al} `)))) return a.name;
    if (low === a.name.toLowerCase()) return a.name;
  }
  return s.replace(/\s+(air\s?lines|airlines|airways)$/i, '').trim() || s;
}

/** Best-effort city name from a free-text location / IATA code. */
export function normalizeCity(raw: string | undefined): string | undefined {
  const s = (raw ?? '').trim();
  if (!s) return undefined;
  if (/^[A-Z]{3}$/.test(s)) return IATA_CITY[s] ?? s;
  const low = s.toLowerCase();
  for (const [city, aliases] of Object.entries(CITY_ALIASES)) {
    if (aliases.some((a) => a.length > 3 && new RegExp(`(^|[^a-z])${esc(a)}([^a-z]|$)`).test(low))) return city;
  }
  // Longest known city contained in the text ("Downtown Austin" → Austin).
  const hit = [...KNOWN_CITIES]
    .sort((a, b) => b.length - a.length)
    .find((c) => new RegExp(`(^|[^a-z])${esc(c.toLowerCase())}([^a-z]|$)`).test(low));
  if (hit) return hit;
  // "Austin, TX" / "Shoreditch, London, UK" → first segment.
  return s.split(',')[0].trim() || undefined;
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function esc(s: string): string {
  return s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

/* =================================================================== */
/*  Facts: one normalised row per booking / expense / points entry      */
/* =================================================================== */

export interface Fact {
  source: 'booking' | 'expense' | 'points';
  id: string;
  date: string;
  label: string;
  amount: number;
  savings: number;
  market: number;
  points: number;
  /** Hotel nights (hotels only; 0 otherwise). */
  nights: number;
  person: string;
  personId: string;
  department: string;
  type: string;
  airline?: string;
  hotel?: string;
  city?: string;
  category: string;
  merchant?: string;
  status: string;
  booker?: string;
}

const TYPE_LABEL: Record<Booking['type'], string> = { flight: 'Flight', hotel: 'Hotel', rideshare: 'Ride' };
const TYPE_CATEGORY: Record<Booking['type'], string> = { flight: 'Airfare', hotel: 'Lodging', rideshare: 'Ground transport' };

function bookingStatus(b: Booking): string {
  if (b.status === 'cancelled') return b.rejected ? 'Declined' : 'Cancelled';
  if (b.status === 'pending_approval') return 'Pending approval';
  return 'Confirmed';
}
function expenseStatus(e: Expense): string {
  return e.status.charAt(0).toUpperCase() + e.status.slice(1);
}

function hotelAndCity(b: Booking): { hotel?: string; city?: string } {
  const title = (b.title ?? '').trim();
  const comma = title.lastIndexOf(',');
  let hotel = title;
  let cityFromTitle: string | undefined;
  if (comma > 0) {
    const tail = title.slice(comma + 1).trim();
    const tailCity = normalizeCity(tail);
    // Only strip the suffix when it looks like a place (known city / matches destination).
    if (tailCity && (KNOWN_CITIES.includes(tailCity) || (b.destination ?? '').toLowerCase().includes(tail.toLowerCase()))) {
      hotel = title.slice(0, comma).trim();
      cityFromTitle = tailCity;
    }
  }
  return { hotel: hotel || undefined, city: cityFromTitle ?? normalizeCity(b.destination) };
}

function flightAirlineAndCity(b: Booking): { airline?: string; city?: string } {
  const airline = normalizeAirline(b.airline || (b.detail ?? '').split('·')[0]);
  const m = /([A-Z]{3})\s*(?:→|->|–|-)\s*([A-Z]{3})/.exec(b.title ?? '');
  const dest = b.destination && /^[A-Z]{3}$/.test(b.destination) ? b.destination : m?.[2];
  return { airline, city: dest ? IATA_CITY[dest] ?? dest : normalizeCity(b.destination) };
}

export function buildFacts(state: AppState, domain: Domain, basis: 'booked' | 'travel'): Fact[] {
  const users = new Map(state.users.map((u) => [u.id, u]));
  // Timestamps → calendar day in the COMPANY's time zone (bare dates unchanged).
  const tz = companyTimeZone(state.company);
  const day = (s: string | undefined) => dayKey(s, tz);
  const nameOf = (id: string) => users.get(id)?.name ?? 'Unknown';
  const out: Fact[] = [];

  if (domain === 'travel' || domain === 'all') {
    for (const b of state.bookings) {
      const extra =
        b.type === 'hotel' ? hotelAndCity(b) : b.type === 'flight' ? flightAirlineAndCity(b) : { city: normalizeCity(b.destination) };
      out.push({
        source: 'booking',
        id: b.id,
        date: basis === 'travel' ? day(b.startDate) : day(b.createdAt) || day(b.startDate),
        label: b.title,
        amount: b.price || 0,
        savings: b.savings || 0,
        market: b.marketPrice || (b.price || 0) + (b.savings || 0),
        points: b.pointsEarned || 0,
        nights: b.type === 'hotel' ? nightsBetween(b.startDate, b.endDate) : 0,
        person: nameOf(b.travelerId),
        personId: b.travelerId,
        department: b.department || users.get(b.travelerId)?.department || 'Unassigned',
        type: TYPE_LABEL[b.type] ?? b.type,
        category: TYPE_CATEGORY[b.type] ?? 'Other',
        status: bookingStatus(b),
        booker: nameOf(b.bookedById),
        merchant: b.type === 'flight' ? ('airline' in extra ? extra.airline : undefined) : 'hotel' in extra ? extra.hotel : undefined,
        ...extra,
      });
    }
  }
  if (domain === 'expenses' || domain === 'all') {
    for (const e of state.expenses) {
      const u = users.get(e.userId);
      out.push({
        source: 'expense',
        id: e.id,
        date: day(e.date),
        label: e.merchant,
        amount: e.amount || 0,
        savings: 0,
        market: e.amount || 0,
        points: 0,
        nights: 0,
        person: u?.name ?? 'Unknown',
        personId: e.userId,
        department: u?.department || 'Unassigned',
        type: 'Expense',
        category: e.category,
        merchant: e.merchant,
        status: expenseStatus(e),
      });
    }
  }
  if (domain === 'points') {
    for (const p of state.points) {
      const u = users.get(p.userId);
      out.push({
        source: 'points',
        id: p.id,
        date: day(p.createdAt),
        label: p.reason,
        amount: 0,
        savings: 0,
        market: 0,
        points: p.delta,
        nights: 0,
        person: u?.name ?? 'Unknown',
        personId: p.userId,
        department: u?.department || 'Unassigned',
        type: p.delta >= 0 ? 'Earned' : 'Redeemed',
        category: p.bucket === 'booker' ? 'Booker rewards' : 'Traveler points',
        status: p.delta >= 0 ? 'Earned' : 'Redeemed',
      });
    }
  }
  return out;
}

function nightsBetween(a: string, b: string): number {
  const x = parts(day(a));
  const y = parts(day(b));
  const n = Math.round((Date.UTC(y.y, y.m0, y.d) - Date.UTC(x.y, x.m0, x.d)) / 86400000);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

const EXCLUDED_BY_DEFAULT = new Set(['Cancelled', 'Declined', 'Rejected']);

/* =================================================================== */
/*  Running a spec                                                      */
/* =================================================================== */

function dimKey(f: Fact, d: Dim): string | undefined {
  switch (d) {
    case 'month':
      return f.date.slice(0, 7);
    case 'quarter': {
      const p = parts(f.date);
      return `${p.y}-Q${quarterOf(p.m0)}`;
    }
    case 'year':
      return f.date.slice(0, 4);
    case 'week': {
      const back = (dow(f.date) + 6) % 7;
      return addDaysIso(f.date, -back);
    }
    case 'item':
      return f.id;
    default:
      return (f as unknown as Record<string, string | undefined>)[d];
  }
}

function keyLabel(d: Dim, key: string, facts?: Fact[]): string {
  switch (d) {
    case 'month': {
      const p = parts(`${key}-01`);
      return `${MONTHS[p.m0]} ${p.y}`;
    }
    case 'quarter':
      return `${key.slice(5)} ${key.slice(0, 4)}`;
    case 'week':
      return `Wk of ${fmtDay(key, false)}`;
    case 'item':
      return facts?.find((f) => f.id === key)?.label ?? key;
    default:
      return key;
  }
}

function matchesFilter(f: Fact, flt: Filter): boolean {
  const v = dimKey(f, flt.dim);
  if (!v) return false;
  const low = v.toLowerCase();
  return flt.values.some((x) => (flt.contains ? low.includes(x.toLowerCase()) : low === x.toLowerCase()));
}

/** Dimensions that only make sense for some records. */
function dimRestriction(d: Dim | undefined): ((f: Fact) => boolean) | null {
  if (d === 'airline') return (f) => f.source === 'booking' && f.type === 'Flight';
  if (d === 'hotel') return (f) => f.source === 'booking' && f.type === 'Hotel';
  if (d === 'merchant') return (f) => !!f.merchant;
  if (d === 'city') return (f) => !!f.city;
  return null;
}

interface Acc {
  nights: number;
  amount: number;
  savings: number;
  market: number;
  points: number;
  n: number;
  people: Set<string>;
  per: Set<string>;
}
const newAcc = (): Acc => ({ nights: 0, amount: 0, savings: 0, market: 0, points: 0, n: 0, people: new Set(), per: new Set() });

function addTo(acc: Acc, f: Fact, avgPer?: Dim) {
  acc.amount += f.amount;
  acc.savings += f.savings;
  acc.market += f.market;
  acc.points += f.points;
  acc.nights += f.nights;
  acc.n += 1;
  acc.people.add(f.personId);
  if (avgPer) acc.per.add(dimKey(f, avgPer) ?? '—');
}

function valueOf(acc: Acc, spec: ReportSpec): number {
  let base: number;
  switch (spec.measure) {
    case 'savings':
      base = acc.savings;
      break;
    case 'market':
      base = acc.market;
      break;
    case 'points':
      base = acc.points;
      break;
    case 'count':
      base = acc.n;
      break;
    case 'travelers':
      return acc.people.size;
    case 'savingsRate':
      return acc.market > 0 ? acc.savings / acc.market : 0;
    case 'nightly':
      return acc.nights > 0 ? acc.amount / acc.nights : 0;
    default:
      base = acc.amount;
  }
  if (!spec.avg) return base;
  const denom = spec.avgPer ? acc.per.size : acc.n;
  return denom > 0 ? base / denom : 0;
}

export function formatFor(spec: ReportSpec): ValueFormat {
  if (spec.measure === 'savingsRate') return 'percent';
  if (spec.measure === 'points') return 'points';
  if (spec.measure === 'count' || spec.measure === 'travelers') return 'number';
  return 'money';
}

export function formatValue(v: number, fmt: ValueFormat): string {
  if (fmt === 'percent') return `${(v * 100).toFixed(1)}%`;
  if (fmt === 'number' || fmt === 'points') {
    const r = Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : Math.round(v * 10) / 10;
    return `${r.toLocaleString('en-US')}${fmt === 'points' ? ' pts' : ''}`;
  }
  const cents = Math.abs(v) < 1000 && Math.abs(v - Math.round(v)) > 0.004;
  return v.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
}

/** Filtered facts for a spec + date range (exported for tests/CSV). */
export function selectFacts(spec: ReportSpec, state: AppState, range?: DateRange): Fact[] {
  const facts = buildFacts(state, spec.domain, spec.basis);
  const statusFiltered = spec.filters.some((f) => f.dim === 'status');
  const restrict = [
    dimRestriction(spec.groupBy),
    dimRestriction(spec.splitBy),
    spec.measure === 'nightly' ? dimRestriction('hotel') : null,
  ].filter(Boolean) as ((f: Fact) => boolean)[];
  return facts.filter((f) => {
    if (!statusFiltered && !spec.includeAllStatuses && EXCLUDED_BY_DEFAULT.has(f.status)) return false;
    if (range && (f.date < range.from || f.date > range.to)) return false;
    if (spec.minAmount != null && f.amount <= spec.minAmount) return false;
    if (spec.maxAmount != null && f.amount >= spec.maxAmount) return false;
    if (!spec.filters.every((flt) => matchesFilter(f, flt))) return false;
    return restrict.every((r) => r(f));
  });
}

function noun(spec: ReportSpec, n: number): string {
  const one =
    spec.domain === 'expenses'
      ? 'expense'
      : spec.domain === 'points'
        ? 'ledger entry'
        : spec.domain === 'all'
          ? 'record'
          : (() => {
              const t = spec.filters.find((f) => f.dim === 'type');
              if (t && t.values.length === 1) return { Flight: 'flight', Hotel: 'hotel stay', Ride: 'ride' }[t.values[0]] ?? 'booking';
              return 'booking';
            })();
  if (n === 1) return one;
  if (one === 'ledger entry') return 'ledger entries';
  return `${one}s`;
}

function measurePhrase(spec: ReportSpec): string {
  const what =
    spec.domain === 'expenses'
      ? 'expense'
      : spec.domain === 'all'
        ? 'travel + expense'
        : spec.domain === 'points'
          ? ''
          : 'travel';
  const m: Record<Measure, string> = {
    spend: `${what} spend`.trim(),
    savings: 'savings vs market',
    market: 'market price',
    savingsRate: 'savings rate (below market)',
    count: `number of ${noun(spec, 2)}`,
    travelers: 'travelers',
    points: 'points',
    nightly: 'average nightly hotel rate',
    budget: 'budget used',
  };
  let s = m[spec.measure];
  if (spec.avg && spec.measure !== 'savingsRate' && spec.measure !== 'travelers' && spec.measure !== 'nightly') {
    const per = spec.avgPer ? DIM_LABEL[spec.avgPer].toLowerCase() : noun(spec, 1);
    s = `average ${s} per ${per}`;
  }
  return s;
}

export function describeFilters(spec: ReportSpec): AppliedFilter[] {
  const out: AppliedFilter[] = [{ label: 'Data', value: DOMAIN_LABEL[spec.domain] }];
  spec.filters.forEach((f, index) => {
    out.push({
      label: f.dim === 'hotel' && f.contains ? 'Hotel name contains' : DIM_LABEL[f.dim],
      value: f.values.join(' or '),
      remove: { kind: 'filter', index },
    });
  });
  if (spec.range) {
    const basis = spec.domain === 'travel' || spec.domain === 'all' ? (spec.basis === 'travel' ? ' · by travel date' : ' · by booking date') : '';
    out.push({ label: 'Period', value: `${cap(spec.range.label)} (${rangeLabelDates(spec.range.from, spec.range.to)})${basis}`, remove: { kind: 'range' } });
  } else {
    out.push({ label: 'Period', value: 'All time' });
  }
  if (spec.compareRange)
    out.push({ label: 'Compared with', value: `${cap(spec.compareRange.label)} (${rangeLabelDates(spec.compareRange.from, spec.compareRange.to)})`, remove: { kind: 'compare' } });
  if (spec.minAmount != null) out.push({ label: 'Amount', value: `over ${formatValue(spec.minAmount, 'money')}`, remove: { kind: 'min' } });
  if (spec.maxAmount != null) out.push({ label: 'Amount', value: `under ${formatValue(spec.maxAmount, 'money')}`, remove: { kind: 'max' } });
  if (!spec.filters.some((f) => f.dim === 'status') && spec.measure !== 'budget') {
    if (spec.includeAllStatuses) out.push({ label: 'Status', value: 'All statuses (incl. cancelled)', remove: spec.groupBy === 'status' ? undefined : { kind: 'statuses' } });
    else if (spec.domain === 'travel') out.push({ label: 'Status', value: 'Excludes cancelled / declined' });
    else if (spec.domain === 'expenses') out.push({ label: 'Status', value: 'Excludes rejected' });
    else if (spec.domain === 'all') out.push({ label: 'Status', value: 'Excludes cancelled & rejected' });
  }
  if (spec.groupBy) out.push({ label: 'Grouped by', value: [spec.groupBy, spec.splitBy].filter(Boolean).map((d) => DIM_LABEL[d as Dim]).join(' → ') });
  if (spec.limit) out.push({ label: 'Showing', value: `${spec.order === 'asc' ? 'Bottom' : 'Top'} ${spec.limit}` });
  return out;
}

function scopePhrase(spec: ReportSpec, opts: { noRange?: boolean; noType?: boolean } = {}): string {
  const bits: string[] = [];
  for (const f of spec.filters) {
    if (f.dim === spec.groupBy) continue;
    if (opts.noType && f.dim === 'type' && f.values.length === 1) continue;
    const v = f.values.join(' or ');
    switch (f.dim) {
      case 'person':
        bits.push(`for ${v}`);
        break;
      case 'department':
        bits.push(`in ${v}`);
        break;
      case 'type':
        bits.push(`on ${f.values.map((x) => ({ Flight: 'flights', Hotel: 'hotels', Ride: 'rides' }[x] ?? x)).join(' or ')}`);
        break;
      case 'airline':
        bits.push(`with ${v}`);
        break;
      case 'hotel':
        bits.push(`at ${v}`);
        break;
      case 'city':
        bits.push(`to ${v}`);
        break;
      case 'category':
        bits.push(`on ${v}`);
        break;
      case 'merchant':
        bits.push(`at ${v}`);
        break;
      case 'status':
        bits.push(`(${v.toLowerCase()})`);
        break;
      default:
        bits.push(`(${DIM_LABEL[f.dim]}: ${v})`);
    }
  }
  if (spec.range && !opts.noRange)
    bits.push(/^(since|from|last|this|next|upcoming|today|yesterday|year to|month to|quarter to)/i.test(spec.range.label) ? spec.range.label : `in ${spec.range.label}`);
  return bits.join(' ');
}


export function runSpec(spec: ReportSpec, state: AppState, notes: string[] = []): ReportAnswer {
  const fmt = formatFor(spec);
  const applied = describeFilters(spec);

  if (spec.measure === 'budget') return runBudget(spec, state, applied, notes);

  const facts = selectFacts(spec, state, spec.range);
  const totalAcc = newAcc();
  for (const f of facts) addTo(totalAcc, f, spec.avgPer);
  const total = valueOf(totalAcc, spec);
  const scope = scopePhrase(spec);
  const title = cap(`${measurePhrase(spec)}${spec.groupBy ? ` by ${DIM_LABEL[spec.groupBy].toLowerCase()}` : ''}${spec.splitBy ? ` and ${DIM_LABEL[spec.splitBy].toLowerCase()}` : ''}`);

  // Period comparison: two rows, one per period.
  if (spec.compareRange) {
    const other = selectFacts(spec, state, spec.compareRange);
    const accB = newAcc();
    for (const f of other) addTo(accB, f, spec.avgPer);
    const a = total;
    const b = valueOf(accB, spec);
    const rows: ReportRow[] = [
      { key: 'a', label: cap(spec.range?.label ?? 'Period 1'), value: a, count: totalAcc.n },
      { key: 'b', label: cap(spec.compareRange.label), value: b, count: accB.n },
    ];
    const diff = a - b;
    const pctTxt = b !== 0 && fmt !== 'percent' ? ` (${diff >= 0 ? '+' : '−'}${Math.abs((diff / b) * 100).toFixed(0)}%)` : '';
    const summary =
      `${cap(measurePhrase(spec))}${scope.replace(spec.range?.label ?? '', '').trim() ? ` ${scopePhrase({ ...spec, range: undefined })}` : ''}: ` +
      `${formatValue(a, fmt)} ${spec.range?.label} vs ${formatValue(b, fmt)} ${spec.compareRange.label} — ` +
      (diff === 0 ? 'no change.' : `${diff > 0 ? 'up' : 'down'} ${formatValue(Math.abs(diff), fmt === 'percent' ? 'percent' : fmt)}${pctTxt}.`);
    return { kind: 'answer', spec, title, summary, applied, notes, rows, total: a, matched: totalAcc.n + accB.n, format: fmt, chronological: false };
  }

  if (!spec.groupBy) {
    const n = totalAcc.n;
    const bare = scopePhrase(spec, { noType: true });
    const perN = spec.avg && spec.avgPer ? totalAcc.per.size : 0;
    const summary =
      n === 0
        ? `No ${noun(spec, 2)} found${bare ? ` ${bare}` : ''} — ${formatValue(0, fmt)}.`
        : `${cap(measurePhrase(spec))}${scope ? ` ${scope}` : ''}: ${formatValue(total, fmt)}` +
          (spec.measure === 'count' && !spec.avg
            ? '.'
            : spec.measure === 'nightly'
              ? ` over ${totalAcc.nights} night${totalAcc.nights === 1 ? '' : 's'} (${n} ${noun(spec, n)}).`
              : perN
                ? ` across ${perN} ${perN === 1 ? DIM_LABEL[spec.avgPer!].toLowerCase() : DIM_PLURAL[spec.avgPer!]} (${n} ${noun(spec, n)}).`
                : ` across ${n} ${noun(spec, n)}.`);
    return {
      kind: 'answer',
      spec,
      title,
      summary,
      applied,
      notes,
      rows: [{ key: 'total', label: 'Total', value: total, count: n }],
      total,
      matched: n,
      format: fmt,
      chronological: false,
    };
  }

  // Grouped.
  const groups = new Map<string, Acc>();
  for (const f of facts) {
    const g = dimKey(f, spec.groupBy) ?? '—';
    const s = spec.splitBy ? dimKey(f, spec.splitBy) ?? '—' : undefined;
    const k = s === undefined ? g : `${g}\u0000${s}`;
    const acc = groups.get(k) ?? newAcc();
    addTo(acc, f, spec.avgPer);
    groups.set(k, acc);
  }
  const chronological = TIME_DIMS.includes(spec.groupBy) && !spec.splitBy;
  // A time series shows every bucket in the period — empty months are zeros,
  // not gaps.
  if (chronological && facts.length) {
    const keys = facts.map((f) => f.date).sort();
    let from = spec.range && spec.range.from > '0001' ? spec.range.from : keys[0];
    let to = spec.range && spec.range.to < '9999' ? spec.range.to : keys[keys.length - 1];
    if (spec.basis === 'booked' && spec.asOf && to > spec.asOf && keys[keys.length - 1] <= spec.asOf) to = spec.asOf;
    if (from > keys[0] && !spec.range) from = keys[0];
    const probe = (d: string): string => dimKey({ date: d } as Fact, spec.groupBy!)!;
    const want: string[] = [];
    for (let d = from, guard = 0; d <= to && guard < 800; guard++) {
      const k = probe(d);
      if (!want.includes(k)) want.push(k);
      const p = parts(d);
      d = spec.groupBy === 'week' ? addDaysIso(d, 7) : spec.groupBy === 'year' ? iso(p.y + 1, 0, 1) : spec.groupBy === 'quarter' ? iso(p.y, p.m0 - (p.m0 % 3) + 3, 1) : iso(p.y, p.m0 + 1, 1);
      if (want.length > 60) break;
    }
    if (!want.includes(probe(to)) && want.length <= 60) want.push(probe(to));
    if (want.length <= 60) for (const k of want) if (!groups.has(k)) groups.set(k, newAcc());
  }
  let rows: ReportRow[] = Array.from(groups.entries()).map(([k, acc]) => {
    const [g, s] = k.split('\u0000');
    const f0 = spec.groupBy === 'item' ? facts.find((f) => f.id === g) : undefined;
    return {
      key: k,
      label: keyLabel(spec.groupBy!, g, facts),
      split: s !== undefined ? keyLabel(spec.splitBy!, s, facts) : undefined,
      value: valueOf(acc, spec),
      count: acc.n,
      detail: f0 ? `${f0.person} · ${fmtDay(f0.date)}${f0.source === 'booking' ? ` · ${f0.type}` : ` · ${f0.category}`}` : undefined,
    };
  });
  if (chronological && !spec.limit) rows.sort((a, b) => (a.key < b.key ? -1 : 1));
  else rows.sort((a, b) => (spec.order === 'asc' ? a.value - b.value : b.value - a.value) || a.label.localeCompare(b.label));
  if (spec.limit && spec.limit > 0) rows = rows.slice(0, spec.limit);
  if (chronological && spec.limit) rows.sort((a, b) => (a.key < b.key ? -1 : 1));

  let summary: string;
  const groupNoun = DIM_LABEL[spec.groupBy].toLowerCase();
  const bare = scopePhrase(spec, { noType: true });
  if (rows.length === 0) {
    summary = `No ${noun(spec, 2)} found${bare ? ` ${bare}` : ''}.`;
  } else if (spec.groupBy === 'item' && !spec.splitBy) {
    const r = rows[0];
    const n = totalAcc.n;
    summary =
      `${n} ${noun(spec, n)}${bare ? ` ${bare}` : ''}${fmt === 'money' && !spec.avg ? ` totalling ${formatValue(total, fmt)}` : ''} — ` +
      `${spec.order === 'asc' ? 'smallest' : 'largest'}: ${r.label} (${formatValue(r.value, fmt)}${r.detail ? `, ${r.detail.split(' · ').slice(0, 2).join(', ')}` : ''}).`;
  } else if (rows.length === 1) {
    const r = rows[0];
    summary = `${r.label}${r.split ? ` · ${r.split}` : ''}: ${formatValue(r.value, fmt)} — ${measurePhrase(spec)}${scope ? ` ${scope}` : ''}.`;
  } else if (rows.length === 2 && spec.filters.some((f) => f.dim === spec.groupBy && f.values.length >= 2)) {
    const [x, y] = rows;
    const d = x.value - y.value;
    summary =
      `${cap(measurePhrase(spec))}${scope ? ` ${scope}` : ''}: ${x.label} ${formatValue(x.value, fmt)} vs ${y.label} ${formatValue(y.value, fmt)}` +
      (d === 0 ? ' — the same.' : ` — ${x.label} is ${formatValue(Math.abs(d), fmt)} ${spec.order === 'asc' ? 'lower' : 'higher'}.`);
  } else if (chronological) {
    const peak = rows.reduce((m, r) => (r.value > m.value ? r : m), rows[0]);
    summary = `${cap(measurePhrase(spec))}${scope ? ` ${scope}` : ''}: ${formatValue(total, fmt)} over ${rows.length} ${groupNoun}s — highest in ${peak.label} (${formatValue(peak.value, fmt)}).`;
  } else {
    const top = rows[0];
    const additive = ['spend', 'savings', 'market', 'points', 'count'].includes(spec.measure) && !spec.avg;
    const share = additive && total > 0 ? ` (${Math.round((top.value / total) * 100)}% of ${formatValue(total, fmt)})` : '';
    const lead = spec.order === 'asc' ? 'lowest' : 'highest';
    summary = `${top.label}${top.split ? ` · ${top.split}` : ''} has the ${lead} ${measurePhrase(spec)}${scope ? ` ${scope}` : ''}: ${formatValue(top.value, fmt)}${share}${
      groups.size > 1 ? `, across ${groups.size} ${spec.splitBy ? 'groups' : DIM_PLURAL[spec.groupBy]}` : ''
    }.`;
  }
  return { kind: 'answer', spec, title, summary, applied, notes, rows, total, matched: totalAcc.n, format: fmt, chronological };
}

function runBudget(
  spec: ReportSpec,
  state: AppState,
  applied: AppliedFilter[],
  notes: string[]
): ReportAnswer {
  // Same definition as the Budgets page / spentForScope: committed (non-
  // cancelled) bookings in each budget's CURRENT period (booking date, company
  // time zone) — see src/lib/budgetPeriod.ts.
  const tz = companyTimeZone(state.company);
  const nowAt = Date.now();
  const spent = (scope: BudgetScope, ref: string | null, period: Budget['period']) =>
    spendForPeriod(state.bookings, scope, ref, period, nowAt, tz);
  const users = new Map(state.users.map((u) => [u.id, u]));
  const deptF = spec.filters.find((f) => f.dim === 'department');
  const personF = spec.filters.find((f) => f.dim === 'person');
  const budgets = state.budgets.filter((b) => {
    if (deptF) return b.scope === 'department' && deptF.values.some((v) => v.toLowerCase() === (b.refId ?? '').toLowerCase());
    if (personF) return b.scope === 'employee' && personF.values.some((v) => v.toLowerCase() === (users.get(b.refId ?? '')?.name ?? '').toLowerCase());
    if (spec.groupBy === 'department') return b.scope === 'department';
    if (spec.groupBy === 'person') return b.scope === 'employee';
    return true;
  });
  const rows: ReportRow[] = budgets.map((b) => {
    const used = spent(b.scope, b.refId, b.period);
    const win = budgetWindow(b.period, nowAt, tz);
    const label = b.scope === 'employee' ? users.get(b.refId ?? '')?.name ?? b.label : b.label;
    return {
      key: b.id,
      label,
      value: used,
      count: 0,
      cap: b.limit,
      detail: `${formatValue(used, 'money')} of ${formatValue(b.limit, 'money')} (${b.limit > 0 ? Math.round((used / b.limit) * 100) : 0}%) · ${formatValue(Math.max(0, b.limit - used), 'money')} left · ${win.label}`,
    };
  });
  rows.sort((a, b) => (b.cap ? b.value / b.cap : 0) - (a.cap ? a.value / a.cap : 0));
  const title = 'Budget used';
  let summary: string;
  if (!rows.length) {
    summary = deptF || personF ? `No budget is set ${deptF ? `for ${deptF.values.join(' or ')}` : `for ${personF!.values.join(' or ')}`}.` : 'No budgets are set yet.';
  } else if (rows.length === 1) {
    const r = rows[0];
    summary = `${r.label}: ${r.detail}.`;
  } else {
    const r = rows[0];
    summary = `${r.label} has used the largest share of its budget — ${r.detail}.`;
  }
  const appliedB = applied.filter((a) => a.label !== 'Period').concat({ label: 'Spend counted', value: 'Committed bookings (excl. cancelled) in each budget’s current period, as on Budgets' });
  return { kind: 'answer', spec, title, summary, applied: appliedB, notes, rows, total: rows.reduce((s, r) => s + r.value, 0), matched: rows.length, format: 'money', chronological: false };
}

/* =================================================================== */
/*  Natural-language parsing                                            */
/* =================================================================== */

/** A mutable view of the question: matched phrases are blanked out so the
 *  words left over can be checked for things we didn't understand. */
class Q {
  s: string;
  constructor(s: string) {
    this.s = s;
  }
  has(re: RegExp): boolean {
    return re.test(this.s);
  }
  take(re: RegExp): RegExpExecArray | null {
    const m = re.exec(this.s);
    if (m) this.s = this.s.slice(0, m.index) + ' '.repeat(m[0].length) + this.s.slice(m.index + m[0].length);
    return m;
  }
}

const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, a: 1, an: 1,
};
const NUM = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)';
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUM_WORDS[s] ?? 0);

const MONTH_RE =
  '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
function monthIndex(w: string): number {
  const k = w.slice(0, 3);
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(k);
}

interface FoundRange extends DateRange {
  future?: boolean;
}

/** Extract every date range mentioned (in order of appearance). */
function takeRanges(q: Q, today: string, travelBasis: boolean): FoundRange[] {
  const T = parts(today);
  const found: { at: number; r: FoundRange }[] = [];
  const add = (m: RegExpExecArray | null, r: FoundRange) => {
    if (m) found.push({ at: m.index, r });
    return !!m;
  };
  const yearOr = (y: string | undefined, startM0: number) => {
    if (y) return Number(y);
    // Bare month/quarter: the most recent one that has started (or this
    // year's when asking about travel dates, which can be in the future).
    if (travelBasis) return T.y;
    return iso(T.y, startM0, 1) <= today ? T.y : T.y - 1;
  };
  const monthRange = (m0: number, y: number, label?: string): FoundRange => ({
    from: iso(y, m0, 1),
    to: iso(y, m0 + 1, 0),
    label: label ?? `${MONTH_FULL[m0].charAt(0).toUpperCase()}${MONTH_FULL[m0].slice(1)} ${y}`,
  });
  const quarterRange = (qn: number, y: number, label?: string): FoundRange => ({
    from: iso(y, (qn - 1) * 3, 1),
    to: iso(y, qn * 3, 0),
    label: label ?? `Q${qn} ${y}`,
  });
  const thisWeekStart = addDaysIso(today, -((dow(today) + 6) % 7));
  const curQ = quarterOf(T.m0);
  let m: RegExpExecArray | null;

  for (let guard = 0; guard < 6; guard++) {
    let hit = false;
    // explicit spans: "from march to may", "between jan and mar 2026"
    m = q.take(new RegExp(`\\b(?:from|between)\\s+${MONTH_RE}(?:\\s+(20\\d{2}))?\\s+(?:to|and|through|until|-)\\s+${MONTH_RE}(?:\\s+(20\\d{2}))?\\b`));
    if (m) {
      const a = monthIndex(m[1]);
      const b = monthIndex(m[3]);
      const yb = m[4] ? Number(m[4]) : m[2] ? Number(m[2]) : yearOr(undefined, b);
      const ya = m[2] ? Number(m[2]) : a <= b ? yb : yb - 1;
      add(m, { from: iso(ya, a, 1), to: iso(yb, b + 1, 0), label: `${MONTHS[a]} – ${MONTHS[b]} ${yb}` });
      hit = true;
    }
    m = q.take(new RegExp(`\\bsince\\s+${MONTH_RE}(?:\\s+(20\\d{2}))?\\b`));
    if (m) {
      const a = monthIndex(m[1]);
      const y = m[2] ? Number(m[2]) : yearOr(undefined, a);
      add(m, { from: iso(y, a, 1), to: today, label: `since ${MONTHS[a]} ${y}` });
      hit = true;
    }
    m = q.take(/\bsince\s+(20\d{2})\b/);
    if (m) hit = add(m, { from: `${m[1]}-01-01`, to: today, label: `since ${m[1]}` }) || hit;

    m = q.take(/\b(?:today|so far today)\b/);
    if (m) hit = add(m, { from: today, to: today, label: 'today' }) || hit;
    m = q.take(/\byesterday\b/);
    if (m) hit = add(m, { from: addDaysIso(today, -1), to: addDaysIso(today, -1), label: 'yesterday' }) || hit;

    m = q.take(/\b(?:year[- ]to[- ]date|ytd|so far this year|this year so far)\b/);
    if (m) hit = add(m, { from: iso(T.y, 0, 1), to: today, label: 'year to date' }) || hit;
    m = q.take(/\b(?:month[- ]to[- ]date|mtd|so far this month)\b/);
    if (m) hit = add(m, { from: iso(T.y, T.m0, 1), to: today, label: 'month to date' }) || hit;
    m = q.take(/\b(?:quarter[- ]to[- ]date|qtd)\b/);
    if (m) hit = add(m, { from: iso(T.y, (curQ - 1) * 3, 1), to: today, label: 'quarter to date' }) || hit;

    m = q.take(new RegExp(`\\b(?:in\\s+|over\\s+|during\\s+|for\\s+)?(?:the\\s+)?(?:last|past|previous|prior|trailing)\\s+${NUM}\\s+(days?|weeks?|months?|years?|quarters?)\\b`));
    if (m) {
      const n = toNum(m[1]);
      const unit = m[2].replace(/s$/, '');
      let from: string;
      if (unit === 'day') from = addDaysIso(today, -(n - 1));
      else if (unit === 'week') from = addDaysIso(today, -(n * 7 - 1));
      else if (unit === 'month') from = iso(T.y, T.m0 - n, T.d + 1);
      else if (unit === 'quarter') from = iso(T.y, T.m0 - n * 3, T.d + 1);
      else from = iso(T.y - n, T.m0, T.d + 1);
      add(m, { from, to: today, label: `last ${n} ${unit}${n === 1 ? '' : 's'}` });
      hit = true;
    }
    m = q.take(new RegExp(`\\b(?:in\\s+|over\\s+|during\\s+)?(?:the\\s+)?next\\s+${NUM}\\s+(days?|weeks?|months?)\\b`));
    if (m) {
      const n = toNum(m[1]);
      const unit = m[2].replace(/s$/, '');
      const to = unit === 'day' ? addDaysIso(today, n) : unit === 'week' ? addDaysIso(today, n * 7) : iso(T.y, T.m0 + n, T.d);
      add(m, { from: today, to, label: `next ${n} ${unit}${n === 1 ? '' : 's'}`, future: true });
      hit = true;
    }

    m = q.take(/\b(?:in\s+|during\s+|for\s+)?(this|current|last|previous|prior|next)\s+(week|month|quarter|year)\b/);
    if (m) {
      const which = m[1] === 'current' ? 'this' : m[1] === 'previous' || m[1] === 'prior' ? 'last' : m[1];
      const unit = m[2];
      const k = which === 'this' ? 0 : which === 'last' ? -1 : 1;
      let r: FoundRange;
      if (unit === 'week') {
        const s = addDaysIso(thisWeekStart, 7 * k);
        r = { from: s, to: addDaysIso(s, 6), label: `${which} week` };
      } else if (unit === 'month') {
        r = { from: iso(T.y, T.m0 + k, 1), to: iso(T.y, T.m0 + k + 1, 0), label: `${which} month` };
      } else if (unit === 'quarter') {
        const qi = curQ - 1 + k; // may be -1 / 4 — iso() normalises
        r = { from: iso(T.y, qi * 3, 1), to: iso(T.y, qi * 3 + 3, 0), label: `${which} quarter` };
      } else {
        r = { from: iso(T.y + k, 0, 1), to: iso(T.y + k, 11, 31), label: `${which} year` };
      }
      if (k === 1) r.future = true;
      add(m, r);
      hit = true;
    }

    m = q.take(/\b(?:in\s+|during\s+|for\s+)?(?:the\s+)?(?:q([1-4])|(first|second|third|fourth|1st|2nd|3rd|4th)\s+quarter)(?:\s+(?:of\s+)?(?:fy\s*)?(20\d{2}))?\b/);
    if (m) {
      const qn = m[1] ? Number(m[1]) : { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4 }[m[2] as 'first'] ?? 1;
      add(m, quarterRange(qn, yearOr(m[3], (qn - 1) * 3)));
      hit = true;
    }
    m = q.take(/\b(?:in\s+|during\s+)?(?:the\s+)?(?:h([12])|(first|second)\s+half)(?:\s+(?:of\s+)?(20\d{2}))?\b/);
    if (m) {
      const h = m[1] ? Number(m[1]) : m[2] === 'first' ? 1 : 2;
      const y = yearOr(m[3], h === 1 ? 0 : 6);
      add(m, { from: iso(y, h === 1 ? 0 : 6, 1), to: iso(y, h === 1 ? 6 : 12, 0), label: `H${h} ${y}` });
      hit = true;
    }
    // "in March", "march 2026", "for may" ("may" alone is a verb, so it needs a
    // preposition or a year).
    m = q.take(new RegExp(`\\b(?:(?:in|during|for|of)\\s+)${MONTH_RE}(?:\\s+(20\\d{2}))?\\b`));
    if (!m) m = q.take(new RegExp(`\\b${MONTH_RE}\\s+(20\\d{2})\\b`));
    if (!m) m = q.take(/\b(january|february|march|april|june|july|august|september|october|november|december)\b/);
    if (m) {
      const mi = monthIndex(m[1]);
      add(m, monthRange(mi, yearOr(m[2], mi)));
      hit = true;
    }
    m = q.take(/\b(?:in\s+|during\s+|for\s+)?(?:fy\s*)?(20\d{2})\b/);
    if (m) hit = add(m, { from: `${m[1]}-01-01`, to: `${m[1]}-12-31`, label: m[1] }) || hit;

    m = q.take(/\b(?:recently|recent|lately)\b/);
    if (m) hit = add(m, { from: addDaysIso(today, -29), to: today, label: 'last 30 days' }) || hit;
    m = q.take(/\b(?:upcoming|coming up|future|scheduled)\b/);
    if (m) hit = add(m, { from: today, to: '9999-12-31', label: 'upcoming', future: true }) || hit;
    m = q.take(/\b(?:all[- ]time|ever|to date|overall)\b/);
    if (m) hit = true;
    if (!hit) break;
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.r);
}

/* ---------- entity index ---------- */

interface Entity {
  dim: Dim;
  value: string;
  alias: string; // lowercase
  contains?: boolean;
}

const DEPT_ALIASES: Record<string, string[]> = {
  engineering: ['eng', 'engineers', 'engineering team', 'r&d', 'dev', 'developers'],
  operations: ['ops', 'operations team'],
  marketing: ['mktg', 'marketing team', 'marketers'],
  sales: ['sales team', 'sellers'],
  finance: ['finance team', 'accounting'],
  'human resources': ['hr', 'people ops'],
  executive: ['exec', 'execs', 'executives', 'leadership', 'c-suite'],
  'customer success': ['cs', 'customer success team', 'support'],
  product: ['product team', 'pm'],
  legal: ['legal team'],
};

const CATEGORY_ALIASES: Record<string, string[]> = {
  Meals: ['meals', 'meal', 'food', 'dining', 'dinners', 'dinner', 'lunches', 'lunch', 'breakfast', 'restaurants', 'restaurant', 'coffee', 'drinks', 'entertainment'],
  'Ground transport': ['ground transport', 'ground transportation', 'ground', 'taxis', 'taxi', 'cabs', 'cab', 'transport', 'transportation', 'parking', 'tolls', 'car rental', 'car rentals'],
  Lodging: ['lodging', 'accommodation', 'accommodations'],
  Airfare: ['airfare', 'air fare'],
  Supplies: ['supplies', 'office supplies', 'equipment'],
  Other: ['other', 'misc', 'miscellaneous'],
};

const TYPE_ALIASES: Record<string, string[]> = {
  Flight: ['flights', 'flight', 'airfare', 'air travel', 'air', 'plane tickets', 'plane', 'flying', 'tickets', 'ticket'],
  Hotel: ['hotels', 'hotel', 'hotel stays', 'stays', 'stay', 'lodging', 'accommodation', 'accommodations', 'rooms', 'room nights', 'nights'],
  Ride: ['rides', 'ride', 'rideshare', 'rideshares', 'ride share', 'ride-share', 'uber', 'lyft', 'taxis', 'taxi', 'cabs', 'ground transport', 'car service', 'cars'],
};

function buildIndex(state: AppState, domain: Domain): Entity[] {
  const ents: Entity[] = [];
  const push = (dim: Dim, value: string, alias: string, contains?: boolean) => {
    const a = alias.trim().toLowerCase();
    if (a.length >= 2) ents.push({ dim, value, alias: a, contains });
  };

  // People: full name, first name, last name.
  for (const u of state.users) {
    const name = u.name?.trim();
    if (!name) continue;
    push('person', name, name);
    const bits = name.split(/\s+/);
    if (bits[0]?.length >= 2) push('person', name, bits[0]);
    if (bits.length > 1 && bits[bits.length - 1].length >= 3) push('person', name, bits[bits.length - 1]);
    const email = u.email?.split('@')[0];
    if (email && email.length >= 3 && email !== bits[0]?.toLowerCase()) push('person', name, email);
  }

  // Departments: everything seen in users / bookings / budgets.
  const depts = new Set<string>();
  state.users.forEach((u) => u.department && depts.add(u.department));
  state.bookings.forEach((b) => b.department && depts.add(b.department));
  state.budgets.forEach((b) => b.scope === 'department' && b.refId && depts.add(b.refId));
  for (const d of depts) {
    push('department', d, d);
    if (!d.toLowerCase().endsWith('s')) push('department', d, `${d}s`);
    for (const a of DEPT_ALIASES[d.toLowerCase()] ?? []) push('department', d, a);
  }

  // Airlines in the data + well-known carriers (so "Lufthansa" is understood
  // even when there are no Lufthansa flights — it answers $0, not "huh?").
  const airlines = new Set<string>();
  for (const b of state.bookings) if (b.type === 'flight') {
    const a = flightAirlineAndCity(b).airline;
    if (a) airlines.add(a);
  }
  for (const a of airlines) push('airline', a, a);
  for (const a of KNOWN_AIRLINES) {
    push('airline', a.name, a.name);
    for (const al of a.aliases) if (al.length > 2) push('airline', a.name, al);
  }

  // Hotels in the data (full name, and without a leading "The"/"Hotel").
  const hotels = new Set<string>();
  for (const b of state.bookings) if (b.type === 'hotel') {
    const h = hotelAndCity(b).hotel;
    if (h) hotels.add(h);
  }
  for (const h of hotels) {
    push('hotel', h, h);
    const short = h.replace(/^(the|hotel)\s+/i, '').trim();
    if (short.length >= 4 && short.toLowerCase() !== h.toLowerCase()) push('hotel', h, short);
  }
  for (const brand of HOTEL_BRANDS) push('hotel', brand, brand, true);

  // Cities in the data + well-known ones.
  const cities = new Set<string>(KNOWN_CITIES);
  for (const f of buildFacts(state, 'travel', 'booked')) if (f.city) cities.add(f.city);
  for (const c of cities) push('city', c, c);
  for (const [c, al] of Object.entries(CITY_ALIASES)) for (const a of al) push('city', c, a);

  // Expense categories + merchants.
  for (const [c, al] of Object.entries(CATEGORY_ALIASES)) {
    push('category', c, c);
    for (const a of al) push('category', c, a);
  }
  const merchants = new Set(state.expenses.map((e) => e.merchant).filter(Boolean));
  for (const m of merchants) push('merchant', m, m);

  // Booking types.
  for (const [t, al] of Object.entries(TYPE_ALIASES)) for (const a of al) push('type', t, a);

  // In an expenses question, category words win over booking types
  // ("meals", "taxis", "lodging"); in a travel question, types win.
  const pri: Record<string, number> =
    domain === 'expenses'
      ? { merchant: 0, category: 1, person: 2, department: 3, airline: 4, hotel: 5, city: 6, type: 7 }
      : { person: 0, department: 1, airline: 2, hotel: 3, city: 4, type: 5, merchant: 6, category: 7 };
  // Longest alias first so "new york city" beats "york", "ground transport" beats "ground".
  return ents.sort((a, b) => b.alias.length - a.alias.length || (pri[a.dim] ?? 9) - (pri[b.dim] ?? 9));
}

/* ---------- grouping words ---------- */

const DIM_WORDS: [Dim, string][] = [
  ['department', 'departments?|depts?|teams?|divisions?|business units?|groups?|org(?:anization)?s?'],
  ['person', 'people|persons?|travell?ers?|employees?|staff|users?|members?|spenders?|individuals?|reps?|savers?|names?|person|whom?|owners?|report owners?'],
  ['airline', 'airlines?|carriers?'],
  ['hotel', 'hotels?|propert(?:y|ies)|hotel chains?|chains?'],
  ['city', 'cit(?:y|ies)|destinations?|locations?|places?|markets?|metros?'],
  ['category', 'categor(?:y|ies)|expense types?|expense categor(?:y|ies)|spend categor(?:y|ies)'],
  ['merchant', 'merchants?|vendors?|suppliers?|stores?|shops?|restaurants?'],
  ['status', 'status(?:es)?|states?|outcomes?'],
  ['booker', 'bookers?|booked by|bookings? agents?|assistants?'],
  ['type', 'types?|products?|kinds?|booking types?|trip types?|modes?|travel types?'],
  ['month', 'months?|monthly|month by month|month over month|mom'],
  ['quarter', 'quarters?|quarterly|qoq'],
  ['year', 'years?|yearly|annually|annual|yoy'],
  ['week', 'weeks?|weekly|week by week'],
  ['item', 'bookings?|trips?|expenses?|transactions?|purchases?|receipts?|flights?|hotel stays?|stays?|items?|line items?|charges?'],
];

function dimWordRe(): string {
  return `(${DIM_WORDS.map(([, w]) => w).join('|')})`;
}
function dimForWord(w: string): Dim | undefined {
  for (const [d, re] of DIM_WORDS) if (new RegExp(`^(?:${re})$`).test(w)) return d;
  return undefined;
}

/* ---------- vocabulary (words that carry no entity) ---------- */

const VOCAB = new Set(
  (
    'a an the of for in on at to from with and or but nor our my we us me i you your their they he she him her his hers its it is are was were be been being am ' +
    'do did does done doing has have had having how much many what which who whom whose where when why show shows showing give tell get got find list display see view ' +
    'report reports reporting breakdown broken down split up out about over under above below than then vs versus compare compared comparing comparison against between ' +
    'total totals overall all any each every per by more less most least top bottom highest lowest biggest largest smallest best worst greatest max maximum min minimum ' +
    'so far this that these those there here please can could would should will shall may might must just only also too very really quite each other ' +
    'spend spent spending spends cost costs costing paid pay paying payment payments amount amounts money dollars dollar usd value values price prices priced pricing ' +
    'expensive cheap cheapest priciest pricey charged charges charge bill billed sum ' +
    'trip trips travel traveled travelled traveling travelling travels traveler travelers traveller travellers journey journeys business ' +
    'booking bookings booked book books made make making ' +
    'expense expenses expensed receipt receipts reimbursed reimbursement reimbursements reimbursable submitted outstanding approved rejected pending confirmed ' +
    'cancelled canceled cancellation cancellations declined active completed awaiting approval approvals unapproved status statuses including include included incl excluding exclude ' +
    'save saved saves saving savings saver savers market rate rates percent percentage below vs discount discounts negotiated ' +
    'average avg mean typical median count number numbers howmany often frequency frequently times ' +
    'points point rewards reward earned earn earns redeemed redeem balance ' +
    'budget budgets left remaining remain used utilization utilisation headroom limit limits cap caps ' +
    'company companies org organization organisation whole entire everyone everybody someone anyone team teams department departments ' +
    'people person employee employees staff traveler user users member members individual individuals spender spenders ' +
    'airline airlines carrier carriers hotel hotels property properties city cities destination destinations location locations place places ' +
    'category categories merchant merchants vendor vendors type types kind kinds product products month months monthly quarter quarters quarterly ' +
    'year years yearly annual annually week weeks weekly day days date dates time period periods range ' +
    'did doing went go going gone goes flew fly flying stayed stay stays staying ' +
    'one two three four five six seven eight nine ten eleven twelve fifteen twenty thirty ' +
    'like as into onto via near not no yes ok okay hey hi thanks thank ' +
    'item items line transaction transactions purchase purchases ' +
    'trend trends over time growth change changed difference ' +
    'q qtd ytd mtd fy ' +
    'take takes took taken taking use uses used using visit visits visited visiting buy buys bought need needs needed want wants ' +
    'know see look looking looks happen happened come came coming went been whats what\'s it\'s let lets doing does ' +
    'nightly night nights rate room rooms stay stays'
  ).split(/\s+/)
);

/* ---------- fuzzy matching ---------- */

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/* ---------- the parser ---------- */

export interface ParseResult {
  spec: ReportSpec;
  notes: string[];
  unsure?: { message: string; suggestions: string[] };
}

export const EXAMPLE_QUESTIONS = [
  'How much did Marcus spend on hotels in Q4?',
  'Which department saves the most?',
  'Travel spend by month this year',
  'Top 3 travelers by spend',
  'Expenses by category last 30 days',
  'Sales vs Engineering spend',
  'Average flight price by airline',
  'Cancelled vs confirmed bookings',
  'Budget used by department',
  'Upcoming trips by traveler',
];

/** Plain-language rendering of what a ReportSpec asks for. */
export function describeSpec(spec: ReportSpec): string {
  const t = measurePhrase(spec);
  const by = spec.groupBy ? ` by ${DIM_LABEL[spec.groupBy].toLowerCase()}${spec.splitBy ? ` and ${DIM_LABEL[spec.splitBy].toLowerCase()}` : ''}` : '';
  const scope = scopePhrase(spec);
  return cap(`${spec.limit ? `${spec.order === 'asc' ? 'bottom' : 'top'} ${spec.limit} · ` : ''}${t}${by}${scope ? ` ${scope}` : ''}`);
}

export function parseQuestion(text: string, state: AppState, today: string): ParseResult {
  const notes: string[] = [];
  const raw = ` ${text
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[“”"]/g, ' ')
    .replace(/[?!;:]/g, ' ')
    .replace(/(\w)'s\b/g, '$1')
    .replace(/(\w)s'(\s|$)/g, '$1s$2')
    .replace(/\s+/g, ' ')} `;
  const q = new Q(raw);

  /* ---- domain ---- */
  let domain: Domain = 'travel';
  if (q.has(/\b(t ?& ?e|t and e|travel (?:and|&) expenses?|all spend|everything|including expenses|incl\.? expenses|plus expenses|bookings? and expenses)\b/)) domain = 'all';
  else if (q.has(/\bpoints?\b|\brewards?\b/)) domain = 'points';
  else if (
    q.has(/\b(expenses?|expensed|receipts?|reimburs\w*|out[- ]of[- ]pocket|card spend|merchants?|vendors?)\b/) ||
    q.has(/\b(meals?|food|dining|dinners?|lunch(?:es)?|breakfast|restaurants?|coffee|supplies|office supplies|ground transport(?:ation)?|taxis?|cabs?|parking|tolls|car rentals?|misc(?:ellaneous)?)\b/) ||
    state.expenses.some((e) => e.merchant && !/^(uber|lyft)$/i.test(e.merchant) && q.has(new RegExp(`\\b${esc(e.merchant.toLowerCase())}\\b`)))
  )
    domain = 'expenses';
  q.take(/\b(t ?& ?e|t and e|travel (?:and|&) expenses?|including expenses|incl\.? expenses|plus expenses)\b/);

  /* ---- measure ---- */
  let measure: Measure = 'spend';
  let avg = false;
  if (q.has(/\bbudgets?\b/)) measure = 'budget';
  else if (q.has(/\b(savings?|saved) (rate|percent(age)?|%)|\b(percent|percentage|%) (saved|savings|below market|off)\b|\bbelow market\b|\bsavings? rate\b|\bdiscount rate\b/)) measure = 'savingsRate';
  else if (q.has(/\bmarket (price|rate|value|cost|fare)s?\b|\bpublic (rate|fare|price)s?\b/)) measure = 'market';
  else if (q.take(/\b(?:average |avg )?(?:nightly(?: rate| price| cost| spend)?|per night|a night|night(?:ly)? rates?|room rates?|adr)\b/)) measure = 'nightly';
  else if (q.has(/\bsav(e|es|ed|ing|ings)\b|\bsavers?\b/)) measure = 'savings';
  else if (domain === 'points') measure = 'points';
  else if (q.has(/\bhow many (people|travell?ers|employees|persons|staff|users)\b|\bnumber of (people|travell?ers|employees)\b|\b(distinct|unique) travell?ers\b|\bhow many of us\b/)) measure = 'travelers';
  else if (q.has(/\bhow many\b|\bnumber of\b|\bcount\b|# of|\bhow often\b|\bfrequen\w*|\bmost (trips|bookings|flights|stays|rides|expenses)\b|\bfewest\b/)) measure = 'count';
  if (q.has(/\b(average|avg|mean|typical)\b/)) avg = true;
  // "which hotels do we use most", "who travels the most" — frequency, not dollars.
  if (
    measure === 'spend' &&
    !q.has(/\b(spend|spent|spending|cost|costs|paid|pay|amount|dollars|money|\$|price|prices|expensive|cheap\w*|pricey|priciest|value)\b/) &&
    q.has(/\b(use|used|uses|visit\w*|fly|flies|flew|stay\w*|book|books|travels?|travell?ed|go|goes|went|trips|bookings|flights)\b[^.]*\b(most|least|fewest|often)\b|\b(most|least) (often|frequent\w*|popular|used|visited)\b|\bbusiest\b/)
  )
    measure = 'count';
  if (measure === 'budget' && domain !== 'travel') domain = 'travel';

  /* ---- statuses ---- */
  const filters: Filter[] = [];
  let includeAllStatuses = false;
  let groupBy: Dim | undefined;
  let splitBy: Dim | undefined;
  if (q.take(/\b(?:including|incl\.?|with|and|plus) (?:the )?(?:cancell?ed|cancellations|declined|rejected)(?: ones| bookings| trips| expenses)?\b|\ball statuses\b|\bany status\b/)) includeAllStatuses = true;
  const wantsCancelled = q.has(/\b(cancell?ed|cancellations?|declined)\b/);
  const wantsConfirmed = q.has(/\b(confirmed|completed|active|approved|live)\b/);
  const wantsPending = q.has(/\b(pending|awaiting approval|waiting (?:for|on) approval|unapproved|needs? approval|submitted|outstanding|unreimbursed)\b/);
  const statusCompare = q.has(/\bby status\b|\bstatus breakdown\b/) || [wantsCancelled, wantsConfirmed, wantsPending].filter(Boolean).length >= 2;
  if (statusCompare) {
    includeAllStatuses = true;
    groupBy = 'status';
  } else if (domain === 'expenses') {
    if (q.has(/\brejected|declined\b/)) filters.push({ dim: 'status', values: ['Rejected'] });
    else if (q.has(/\breimbursed\b/) && !q.has(/\bunreimbursed\b|\breimbursable\b/)) filters.push({ dim: 'status', values: ['Reimbursed'] });
    else if (wantsPending) filters.push({ dim: 'status', values: ['Submitted'] });
    else if (q.has(/\bapproved\b/)) filters.push({ dim: 'status', values: ['Approved'] });
  } else if (domain === 'travel' || domain === 'all') {
    if (q.has(/\bdeclined|rejected\b/) && !wantsCancelled) filters.push({ dim: 'status', values: ['Declined'] });
    else if (wantsCancelled) filters.push({ dim: 'status', values: ['Cancelled', 'Declined'] });
    else if (wantsPending) filters.push({ dim: 'status', values: ['Pending approval'] });
    else if (q.has(/\bconfirmed\b/)) filters.push({ dim: 'status', values: ['Confirmed'] });
  }
  q.take(/\b(?:by status|status breakdown)\b/);

  /* ---- amount thresholds ---- */
  let minAmount: number | undefined;
  let maxAmount: number | undefined;
  const amt = (n: string, k?: string) => Number(n.replace(/,/g, '')) * (k ? 1000 : 1);
  let m = q.take(/\b(?:over|above|more than|greater than|at least|exceeding|bigger than|larger than)\s*\$\s?([\d,]+(?:\.\d+)?)(k)?\b|\b(?:over|above|more than|greater than|at least|exceeding)\s+([\d,]+(?:\.\d+)?)(k)?\s*(?:dollars|usd|bucks)\b/);
  if (m) minAmount = amt(m[1] ?? m[3], m[2] ?? m[4]);
  m = q.take(/\b(?:under|below|less than|cheaper than|at most|smaller than)\s*\$\s?([\d,]+(?:\.\d+)?)(k)?\b|\b(?:under|below|less than|at most)\s+([\d,]+(?:\.\d+)?)(k)?\s*(?:dollars|usd|bucks)\b/);
  if (m) maxAmount = amt(m[1] ?? m[3], m[2] ?? m[4]);
  if (minAmount == null) {
    m = q.take(/\b(?:over|above|more than|greater than|at least)\s+([\d,]{3,}(?:\.\d+)?)(k)?\b(?!\s*(?:days?|weeks?|months?|years?))/);
    if (m) minAmount = amt(m[1], m[2]);
  }

  /* ---- order / limit ---- */
  let order: 'desc' | 'asc' = 'desc';
  if (q.has(/\b(least|lowest|smallest|fewest|cheapest|min(imum)?|bottom|worst|lowest-cost)\b/)) order = 'asc';
  let limit: number | undefined;
  // Read (don't consume) "top 5" — "top 5 airlines" is also a grouping.
  m = new RegExp(`\\b(?:top|bottom|first)\\s+${NUM}\\b`).exec(q.s);
  if (m) limit = toNum(m[1]);
  if (!limit) {
    m = q.take(new RegExp(`\\b${NUM}\\s+(?=(?:most|least|biggest|largest|highest|lowest|smallest|cheapest|priciest|top)\\b)`));
    if (m) limit = toNum(m[1]);
  }

  /* ---- date basis + ranges ---- */
  const travelWords = /\b(upcoming|travell?ing|travel dates?|trip dates?|departing|departures?|flying|check-?ins?|staying|away|on the road|next (?:week|month|quarter|year|\d+|few))\b/;
  let basis: 'booked' | 'travel' = q.has(travelWords) || q.has(/\bbooked for\b/) ? 'travel' : 'booked';
  q.take(/\b(?:by )?(?:travel|trip) dates?\b/);
  q.take(/\b(?:by )?booking dates?\b/);
  const ranges = takeRanges(q, today, basis === 'travel');
  if (ranges.some((r) => r.future)) basis = 'travel';
  const range = ranges[0];
  const compareRange =
    ranges.length >= 2 && (q.has(/\b(vs\.?|versus|compared?(?: to| with)?|against|and)\b/) || true) ? ranges[1] : undefined;

  /* ---- grouping ---- */
  const DW = dimWordRe();
  const groupHits: { at: number; dim: Dim }[] = [];
  // "most expensive flight" = itemised, flights only.
  const itemWord = (w: string) => {
    if (/^flights?$/.test(w)) filters.push({ dim: 'type', values: ['Flight'] });
    else if (/stays?$/.test(w)) filters.push({ dim: 'type', values: ['Hotel'] });
    else if (/^rides?$/.test(w)) filters.push({ dim: 'type', values: ['Ride'] });
    if (/^(expenses?|receipts?|purchases?)$/.test(w) && domain === 'travel') domain = 'expenses';
  };
  const takeGroup = (re: RegExp, wordIdx: number) => {
    for (let i = 0; i < 4; i++) {
      const g = q.take(re);
      if (!g) break;
      const d = dimForWord(g[wordIdx]);
      if (d) groupHits.push({ at: g.index, dim: d });
      if (d === 'item') itemWord(g[wordIdx]);
    }
  };
  takeGroup(new RegExp(`\\b(?:broken down by|break(?:ing)? (?:it )?down by|split by|grouped by|group(?:ed)? by|breakdown by|by|per|for each|for every|each|every|across|among|between)\\s+(?:the\\s+|each\\s+|our\\s+|their\\s+)?(?:top\\s+${NUM}\\s+)?${DW}\\b`), 2);
  takeGroup(new RegExp(`\\b(?:which|what|whose)\\s+${DW}\\b`), 1);
  takeGroup(new RegExp(`\\b(?:top|bottom|first|biggest|largest|highest|lowest|most expensive|cheapest|priciest|costliest|busiest|most popular|most used|most frequent|most visited|least visited|most booked|most common|least expensive)\\s+(?:${NUM}\\s+)?${DW}\\b`), 2);
  q.take(new RegExp(`\\b(?:top|bottom|first)\\s+${NUM}\\b`));
  takeGroup(new RegExp(`\\b${DW}\\s+(?:with|that|who)\\s+(?:the\\s+)?(?:most|least|highest|lowest|biggest|fewest)\\b`), 1);
  if (q.take(/\b(?:who|whom|whose|anyone|someone)\b/)) groupHits.push({ at: q.s.length, dim: 'person' });
  if (q.take(/\b(?:trend|over time|month by month|month over month|monthly)\b/)) groupHits.push({ at: q.s.length + 1, dim: 'month' });
  if (q.take(/\b(?:quarterly|quarter by quarter|quarter over quarter)\b/)) groupHits.push({ at: q.s.length + 1, dim: 'quarter' });
  if (q.take(/\b(?:weekly|week by week)\b/)) groupHits.push({ at: q.s.length + 1, dim: 'week' });
  if (q.take(/\b(?:yearly|annually|year over year|yoy)\b/)) groupHits.push({ at: q.s.length + 1, dim: 'year' });
  if (q.take(/\bbiggest spenders?\b|\btop spenders?\b|\bbig spenders?\b/)) groupHits.push({ at: 0, dim: 'person' });
  // "most expensive trip/booking/expense" → itemised.
  if (!groupHits.some((g) => g.dim === 'item') && q.has(/\b(most expensive|priciest|biggest|largest|cheapest|costliest|list|show (?:me )?(?:all|every|the)?|itemi[sz]ed?|individual)\b/)) {
    const it = q.take(/\b(bookings?|trips?|expenses?|transactions?|purchases?|receipts?|flights?|hotel stays?|stays?|rides?|items?|charges?)\b/);
    if (it) {
      groupHits.push({ at: it.index, dim: 'item' });
      itemWord(it[1]);
    }
  }
  // "item" only groups when explicitly itemised ("per trip" = average per trip).
  const per = groupHits.filter((g) => g.dim === 'item');
  for (const p of per) {
    const ctx = raw.slice(Math.max(0, p.at - 6), p.at + 14);
    if (/\b(per|each|every)\b/.test(ctx) && avg) groupHits.splice(groupHits.indexOf(p), 1);
  }
  // "average spend per traveler" → per-person average, not grouping.
  let avgPer: Dim | undefined;
  if (avg) {
    const perHit = groupHits.find((g) => {
      const ctx = raw.slice(Math.max(0, g.at), g.at + 6);
      return /^\s*per\b/.test(ctx) && g.dim !== 'item' && !TIME_DIMS.includes(g.dim);
    });
    if (perHit && groupHits.length > 1) {
      avgPer = perHit.dim;
      groupHits.splice(groupHits.indexOf(perHit), 1);
    } else if (perHit && groupHits.length === 1 && /\b(average|avg|mean)\b[^.]*\bper\b/.test(raw) && !/\b(by|each|which|who)\b/.test(raw)) {
      avgPer = perHit.dim;
      groupHits.splice(groupHits.indexOf(perHit), 1);
    }
  }
  const dimsInOrder: Dim[] = [];
  for (const g of groupHits.sort((a, b) => a.at - b.at)) if (!dimsInOrder.includes(g.dim)) dimsInOrder.push(g.dim);
  if (!groupBy) groupBy = dimsInOrder[0];
  splitBy = dimsInOrder.find((d) => d !== groupBy);

  /* ---- entities ---- */
  const index = buildIndex(state, domain);
  const hits = new Map<Dim, { values: Set<string>; contains?: boolean; firstAt: number }>();
  const ambiguous: { alias: string; options: string[] }[] = [];
  const tryMatch = () => {
    for (const e of index) {
      if (e.dim === 'merchant' && /^(uber|lyft)$/.test(e.alias) && domain !== 'expenses') continue;
      if (e.dim === 'category' && domain !== 'expenses' && domain !== 'all') continue;
      if (e.dim === 'type' && domain === 'expenses') continue;
      const re = new RegExp(`(^|[^a-z0-9&])${esc(e.alias)}(?=$|[^a-z0-9&])`);
      const mm = re.exec(q.s);
      if (!mm) continue;
      // Same alias pointing at several people ("sam" → two Sams): ask.
      const same = index.filter((x) => x.alias === e.alias && x.dim === e.dim).map((x) => x.value);
      const uniq = Array.from(new Set(same));
      q.s = q.s.slice(0, mm.index + mm[1].length) + ' '.repeat(e.alias.length) + q.s.slice(mm.index + mm[1].length + e.alias.length);
      if (uniq.length > 1 && e.dim === 'person') {
        ambiguous.push({ alias: e.alias, options: uniq });
        continue;
      }
      const h = hits.get(e.dim) ?? { values: new Set<string>(), contains: e.contains, firstAt: mm.index };
      h.values.add(e.value);
      if (e.contains) h.contains = true;
      hits.set(e.dim, h);
    }
  };
  tryMatch();

  /* ---- leftovers: typos & unknown words ---- */
  const unknown: string[] = [];
  const leftovers = q.s.split(/[^a-z0-9&'.-]+/).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, '')).filter(Boolean);
  for (const w of leftovers) {
    if (VOCAB.has(w) || /^\$?[\d,.]+k?%?$/.test(w) || w.length <= 1) continue;
    if (dimForWord(w)) continue;
    // Fuzzy: one typo for 4–6 letters, two for 7+.
    const maxD = w.length >= 7 ? 2 : w.length >= 4 ? 1 : 0;
    let best: Entity | undefined;
    let bestD = Infinity;
    if (maxD > 0)
      for (const e of index) {
        if (e.alias.includes(' ') || Math.abs(e.alias.length - w.length) > maxD) continue;
        const d = lev(w, e.alias);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
    if (best && bestD <= maxD) {
      const h = hits.get(best.dim) ?? { values: new Set<string>(), contains: best.contains, firstAt: 0 };
      h.values.add(best.value);
      hits.set(best.dim, h);
      notes.push(`Read “${w}” as ${best.value}.`);
      continue;
    }
    unknown.push(w);
  }

  // Domain follow-ups from entities.
  if (hits.has('merchant') && domain === 'travel' && !hits.has('type')) domain = 'expenses';
  if (hits.has('category') && domain === 'travel') domain = 'expenses';

  for (const [dim, h] of hits) filters.push({ dim, values: Array.from(h.values), contains: h.contains });

  // Grouping by a dimension the question also filters to ONE value is
  // redundant ("which hotel … at the Standard") — but several values of the
  // same dimension ("Sales vs Engineering") is a comparison: group by it.
  const multi = filters.find((f) => f.values.length >= 2 && f.dim !== 'status');
  if (!groupBy && multi) groupBy = multi.dim;
  if (groupBy && filters.some((f) => f.dim === groupBy && f.values.length === 1) && groupBy !== 'item') {
    groupBy = splitBy;
    splitBy = undefined;
  }
  if (splitBy === groupBy) splitBy = undefined;
  // "cheapest airline" / "most expensive hotel" ranks by the typical price,
  // not by how much in total we happened to spend there.
  if (groupBy && groupBy !== 'item' && measure === 'spend' && /\b(cheapest|priciest|most expensive|least expensive|costliest)\b/.test(raw)) {
    avg = true;
    notes.push('Ranked by average price per booking.');
  }

  // Airline/hotel grouping implies flights/hotels.
  if (domain === 'expenses' && (groupBy === 'airline' || groupBy === 'hotel')) domain = 'travel';

  // A superlative without a grouping ("who/which … the most") still needs one.
  if (!groupBy && !avg && /\b(most|least|highest|lowest|biggest|largest|fewest)\b/.test(raw) && measure !== 'budget') {
    // nothing to rank by — leave as a total; the summary states the total
  }

  const spec: ReportSpec = {
    domain,
    measure,
    avg: avg && measure !== 'savingsRate' && measure !== 'travelers' && measure !== 'nightly',
    avgPer,
    groupBy,
    splitBy,
    filters,
    range,
    compareRange,
    basis,
    includeAllStatuses,
    minAmount,
    maxAmount,
    limit: limit ?? (groupBy === 'item' ? (/\b(most expensive|priciest|biggest|largest|cheapest|costliest)\b/.test(raw) && !/s\b/.test(raw.match(/\b(?:bookings?|trips?|expenses?|flights?|stays?|rides?)\b/)?.[0] ?? '') ? 1 : 10) : undefined),
    order,
    asOf: today,
  };
  if (spec.groupBy === 'item' && spec.limit === 1) spec.limit = 5; // show context, summary names the top one

  if (ambiguous.length) {
    const a = ambiguous[0];
    return {
      spec,
      notes,
      unsure: {
        message: `“${a.alias}” matches more than one person (${a.options.join(', ')}). Use the full name.`,
        suggestions: a.options.map((o) => text.replace(new RegExp(`\\b${esc(a.alias)}\\b`, 'i'), o)),
      },
    };
  }
  if (unknown.length) {
    const words = unknown.map((w) => `“${w}”`).join(', ');
    // Closest things we DO know, to steer the rephrase.
    const near = new Set<string>();
    for (const w of unknown)
      for (const e of index)
        if (!e.alias.includes(' ') && e.alias.length >= 4 && e.alias[0] === w[0] && lev(w, e.alias) <= (w.length >= 7 ? 3 : 2))
          near.add(e.value);
    return {
      spec,
      notes,
      unsure: {
        message: `I couldn't understand ${words} — it doesn't match a person, department, airline, hotel, city, category or date I know.${
          near.size ? ` Did you mean ${Array.from(near).slice(0, 3).join(', ')}?` : ''
        }`,
        suggestions: EXAMPLE_QUESTIONS.slice(0, 4),
      },
    };
  }
  return { spec, notes };
}

/** Parse + run. Never returns numbers it isn't sure about. */
export function answerQuestion(text: string, state: AppState, today: string): ReportAnswer {
  const trimmed = text.trim();
  if (!trimmed) {
    const spec = parseQuestion('total travel spend', state, today).spec;
    return {
      kind: 'unsure',
      spec,
      title: 'Ask a question',
      summary: '',
      applied: [],
      notes: [],
      rows: [],
      total: 0,
      matched: 0,
      format: 'money',
      chronological: false,
      unsure: { message: 'Type a question about your travel, expenses, savings or budgets.', suggestions: EXAMPLE_QUESTIONS.slice(0, 4) },
    };
  }
  const p = parseQuestion(trimmed, state, today);
  if (p.unsure) {
    return {
      kind: 'unsure',
      spec: p.spec,
      title: 'Not sure what you meant',
      summary: p.unsure.message,
      applied: describeFilters(p.spec),
      notes: p.notes,
      rows: [],
      total: 0,
      matched: 0,
      format: formatFor(p.spec),
      chronological: false,
      unsure: p.unsure,
    };
  }
  return runSpec(p.spec, state, p.notes);
}
