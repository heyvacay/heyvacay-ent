/**
 * Realistic "Ask for any report" questions, each with an INDEPENDENT expected
 * computation straight from AppState (plain filter/reduce — no engine code).
 * Run by tests/reporting.test.ts (npm run test:reporting).
 *
 * Two datasets:
 *  - SEED: the demo workspace (src/lib/seed.ts), exactly as a new company sees it.
 *  - EXT : SEED + ~30 more bookings/expenses spanning 15 months, several
 *          airlines/hotels/cities, cancellations, a declined trip and a second
 *          "Sam" — so time ranges, groupings and ambiguity are really exercised.
 */

import type { AppState, Booking, Expense, User } from '../src/lib/types';
import { SEED } from '../src/lib/seed';
import { addDays, todayISO } from '../src/lib/format';

export const TODAY = todayISO();
const Y = Number(TODAY.slice(0, 4));
const M0 = Number(TODAY.slice(5, 7)) - 1;

/* ---------------- independent date helpers ---------------- */

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const firstOf = (y: number, m0: number) => ymd(new Date(y, m0, 1));
const lastOf = (y: number, m0: number) => ymd(new Date(y, m0 + 1, 0));
const inRange = (d: string, from: string, to: string) => d >= from && d <= to;
const booked = (b: Booking) => b.createdAt.slice(0, 10);

/* ---------------- extended fixture ---------------- */

const T = TODAY;
type Row = [string, Booking['type'], string, string, number, number, number, number, Booking['status'], string, string, string?];
// id, type, traveler, dept, createdAgo, startIn, price, market, status, title, detail, airline
const EXTRA: Row[] = [
  ['x1', 'flight', 'u_marcus', 'Sales', 400, -390, 520, 610, 'confirmed', 'SFO → ORD', 'United · Economy', 'United Airlines'],
  ['x2', 'hotel', 'u_marcus', 'Sales', 400, -390, 880, 1010, 'confirmed', 'Courtyard by Marriott, Chicago', '2 nights'],
  ['x3', 'flight', 'u_dana', 'Sales', 330, -320, 1340, 1500, 'confirmed', 'SFO → LHR', 'British Airways · Economy', 'British Airways'],
  ['x4', 'hotel', 'u_dana', 'Sales', 330, -320, 1620, 1900, 'confirmed', 'The Hoxton, London', '4 nights'],
  ['x5', 'flight', 'u_priya', 'Engineering', 300, -290, 410, 455, 'confirmed', 'AUS → SEA', 'Alaska · Economy', 'Alaska Airlines'],
  ['x6', 'flight', 'u_leo', 'Engineering', 260, -250, 690, 760, 'cancelled', 'SEA → JFK', 'Delta · Economy', 'Delta Air Lines'],
  ['x7', 'hotel', 'u_leo', 'Engineering', 240, -230, 1180, 1300, 'confirmed', 'Marriott Marquis, New York', '3 nights'],
  ['x8', 'flight', 'u_nadia', 'Finance', 200, -190, 380, 430, 'confirmed', 'ORD → JFK', 'Delta · Economy', 'Delta Air Lines'],
  ['x9', 'hotel', 'u_nadia', 'Finance', 200, -190, 960, 1100, 'confirmed', 'The Standard, New York', '3 nights'],
  ['x10', 'flight', 'u_marcus', 'Sales', 150, -140, 640, 700, 'confirmed', 'JFK → AUS', 'Delta · Economy', 'Delta Air Lines'],
  ['x11', 'hotel', 'u_marcus', 'Sales', 150, -140, 740, 820, 'confirmed', 'Hotel Van Zandt, Austin', '2 nights'],
  ['x12', 'flight', 'u_admin', 'Operations', 120, -100, 455, 455, 'confirmed', 'AUS → DEN', 'United · Economy', 'United Airlines'],
  ['x13', 'hotel', 'u_admin', 'Operations', 120, -100, 600, 690, 'cancelled', 'Hilton Denver City Center', '2 nights'],
  ['x14', 'flight', 'u_priya', 'Engineering', 95, -80, 980, 1100, 'confirmed', 'AUS → FRA', 'Lufthansa · Economy', 'Lufthansa'],
  ['x15', 'hotel', 'u_priya', 'Engineering', 95, -80, 1250, 1400, 'confirmed', 'Hyatt Regency, Frankfurt', '4 nights'],
  ['x16', 'flight', 'u_dana', 'Sales', 70, -60, 730, 800, 'confirmed', 'SFO → JFK', 'United · Economy', 'United Airlines'],
  ['x17', 'hotel', 'u_dana', 'Sales', 70, -60, 1400, 1560, 'confirmed', 'Marriott Marquis, New York', '3 nights'],
  ['x18', 'flight', 'u_leo', 'Engineering', 45, -30, 520, 560, 'cancelled', 'SEA → SFO', 'Alaska · Economy', 'Alaska Airlines'],
  ['x19', 'hotel', 'u_marcus', 'Sales', 20, 5, 1300, 1450, 'confirmed', 'Kimpton Hotel Eventi, New York', '3 nights'],
  ['x20', 'flight', 'u_marcus', 'Sales', 20, 5, 610, 690, 'confirmed', 'SFO → JFK', 'United · Economy', 'United Airlines'],
  ['x21', 'flight', 'u_nadia', 'Finance', 10, 14, 1210, 1210, 'pending_approval', 'ORD → LHR', 'British Airways · Economy', 'British Airways'],
  ['x22', 'hotel', 'u_sam2', 'Marketing', 8, 20, 990, 1100, 'confirmed', 'Ace Hotel, Chicago', '3 nights'],
  ['x23', 'flight', 'u_sam2', 'Marketing', 8, 20, 300, 340, 'confirmed', 'AUS → ORD', 'American · Economy', 'American Airlines'],
  ['x24', 'hotel', 'u_dana', 'Sales', 3, 40, 700, 700, 'cancelled', 'Hilton Union Square, San Francisco', '2 nights'],
];

const extraBookings: Booking[] = EXTRA.map(([id, type, trav, dept, ago, startIn, price, market, status, title, detail, airline]) => ({
  id,
  type,
  title,
  detail,
  travelerId: trav,
  bookedById: trav,
  department: dept,
  startDate: addDays(T, startIn),
  endDate: addDays(T, startIn + 3),
  marketPrice: market,
  price,
  savings: market - price,
  pointsEarned: Math.round(price / 4),
  status,
  createdAt: addDays(T, -ago),
  airline,
  destination: type === 'flight' ? title.slice(-3) : undefined,
  rejected: id === 'x24' ? true : undefined,
}));

const extraExpenses: Expense[] = [
  { id: 'xe1', userId: 'u_marcus', merchant: 'Le Bernardin', category: 'Meals', amount: 212.4, date: addDays(T, -140), status: 'approved', hasReceipt: true },
  { id: 'xe2', userId: 'u_dana', merchant: 'Uber', category: 'Ground transport', amount: 48.9, date: addDays(T, -60), status: 'reimbursed', hasReceipt: true },
  { id: 'xe3', userId: 'u_priya', merchant: 'Lufthansa Lounge', category: 'Meals', amount: 35, date: addDays(T, -80), status: 'rejected', hasReceipt: false },
  { id: 'xe4', userId: 'u_nadia', merchant: 'Staples', category: 'Supplies', amount: 129.99, date: addDays(T, -12), status: 'approved', hasReceipt: true },
  { id: 'xe5', userId: 'u_sam2', merchant: 'Lyft', category: 'Ground transport', amount: 31.25, date: addDays(T, -7), status: 'submitted', hasReceipt: true },
];

const sam2: User = {
  id: 'u_sam2', name: 'Sam Lee', email: 'samlee@northwind.co', role: 'employee', department: 'Marketing',
  title: 'Field Marketing', status: 'active', loyalty: [], personalLinked: false,
};

export const EXT: AppState = {
  ...SEED,
  users: [...SEED.users, sam2],
  bookings: [...SEED.bookings, ...extraBookings],
  expenses: [...SEED.expenses, ...extraExpenses],
};

/* ---------------- result shape the cases check ---------------- */

export interface AnswerLike {
  kind: 'answer' | 'unsure';
  total: number;
  rows: { label: string; value: number; count: number }[];
}

export interface Case {
  q: string;
  data: 'SEED' | 'EXT';
  /** Return null when correct, else a reason. */
  check: (a: AnswerLike, s: AppState) => string | null;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.005;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const live = (s: AppState) => s.bookings.filter((b) => b.status !== 'cancelled');
const nameOf = (s: AppState, id: string) => s.users.find((u) => u.id === id)?.name ?? id;

function expectTotal(expected: (s: AppState) => number) {
  return (a: AnswerLike, s: AppState) => {
    if (a.kind !== 'answer') return `expected an answer, got "${a.kind}"`;
    const e = expected(s);
    return near(a.total, e) ? null : `total ${a.total} ≠ expected ${e}`;
  };
}

function expectGroups(expected: (s: AppState) => Record<string, number>, opts: { ordered?: boolean; top?: number } = {}) {
  return (a: AnswerLike, s: AppState) => {
    if (a.kind !== 'answer') return `expected an answer, got "${a.kind}"`;
    const exp = Object.entries(expected(s)).filter(([, v]) => v !== 0 || true);
    let want = exp.sort((x, y) => y[1] - x[1]);
    if (opts.top) want = want.slice(0, opts.top);
    // Time series include empty buckets as explicit zeros — fine when expected has none.
    const rows = a.rows.filter((r) => r.value !== 0 || want.some(([k]) => k === r.label));
    const got = new Map(rows.map((r) => [r.label, r.value]));
    if (rows.length !== want.length) return `rows ${a.rows.map((r) => `${r.label}=${r.value}`).join(', ')} ≠ expected ${want.map(([k, v]) => `${k}=${v}`).join(', ')}`;
    for (const [k, v] of want) {
      if (!got.has(k)) return `missing row "${k}" (got ${[...got.keys()].join(', ')})`;
      if (!near(got.get(k)!, v)) return `row "${k}" = ${got.get(k)} ≠ expected ${v}`;
    }
    if (opts.ordered && rows[0] && rows[0].label !== want[0][0]) return `top row ${a.rows[0].label} ≠ ${want[0][0]}`;
    return null;
  };
}

function groupBy<T>(xs: T[], key: (x: T) => string, val: (x: T) => number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + val(x);
  return out;
}

const q4Year = TODAY >= `${Y}-10-01` ? Y : Y - 1;
const Q4 = [`${q4Year}-10-01`, `${q4Year}-12-31`] as const;
const curQ = Math.floor(M0 / 3);
const lastQStart = ymd(new Date(Y, (curQ - 1) * 3, 1));
const lastQEnd = ymd(new Date(Y, curQ * 3, 0));
const last30 = [addDays(TODAY, -29), TODAY] as const;
const last90 = [addDays(TODAY, -89), TODAY] as const;
const isUnited = (b: Booking) => b.type === 'flight' && /united/i.test(b.airline ?? b.detail);
const airlineOf = (b: Booking) => {
  const raw = (b.airline ?? b.detail.split('·')[0]).trim();
  return raw.replace(/\s+(Air Lines|Airlines|Airways)$/i, '') === 'British' ? 'British Airways' : raw.replace(/\s+(Air Lines|Airlines)$/i, '');
};
const nycTitle = (b: Booking) =>
  b.type === 'flight' ? /(JFK|LGA|EWR)$/.test(b.title) : /New York/.test(b.title);

export const CASES: Case[] = [
  /* ---------------- SEED ---------------- */
  {
    q: 'How much did Marcus spend on hotels in Q4?',
    data: 'SEED',
    check: expectTotal((s) => sum(live(s).filter((b) => b.travelerId === 'u_marcus' && b.type === 'hotel' && inRange(booked(b), Q4[0], Q4[1])).map((b) => b.price))),
  },
  {
    q: 'Which department saves the most?',
    data: 'SEED',
    check: expectGroups((s) => groupBy(live(s), (b) => b.department, (b) => b.savings), { ordered: true }),
  },
  { q: 'Total travel spend', data: 'SEED', check: expectTotal((s) => sum(live(s).map((b) => b.price))) },
  {
    q: 'top 3 travelers by spend',
    data: 'SEED',
    check: expectGroups((s) => groupBy(live(s), (b) => nameOf(s, b.travelerId), (b) => b.price), { ordered: true, top: 3 }),
  },
  {
    q: 'expenses by category',
    data: 'SEED',
    check: expectGroups((s) => groupBy(s.expenses.filter((e) => e.status !== 'rejected'), (e) => e.category, (e) => e.amount), { ordered: true }),
  },
  {
    q: 'Sales vs Engineering spend',
    data: 'SEED',
    check: expectGroups((s) => groupBy(live(s).filter((b) => ['Sales', 'Engineering'].includes(b.department)), (b) => b.department, (b) => b.price)),
  },
  {
    q: 'How many bookings are pending approval?',
    data: 'SEED',
    check: expectTotal((s) => s.bookings.filter((b) => b.status === 'pending_approval').length),
  },
  {
    q: 'average flight price',
    data: 'SEED',
    check: expectTotal((s) => {
      const f = live(s).filter((b) => b.type === 'flight');
      return sum(f.map((b) => b.price)) / f.length;
    }),
  },
  { q: 'how much did we spend with united?', data: 'SEED', check: expectTotal((s) => sum(live(s).filter(isUnited).map((b) => b.price))) },
  { q: 'spend in NYC', data: 'SEED', check: expectTotal((s) => sum(live(s).filter(nycTitle).map((b) => b.price))) },
  {
    q: 'travel spend in the last 30 days',
    data: 'SEED',
    check: expectTotal((s) => sum(live(s).filter((b) => inRange(booked(b), last30[0], last30[1])).map((b) => b.price))),
  },
  {
    q: 'How many points did Marcus earn?',
    data: 'SEED',
    check: expectTotal((s) => sum(s.points.filter((p) => p.userId === 'u_marcus' && p.delta > 0).map((p) => p.delta))),
  },
  {
    q: 'budget used by department',
    data: 'SEED',
    check: expectGroups((s) =>
      Object.fromEntries(
        // Annual budgets count only this calendar year's bookings (by booking date).
        s.budgets.filter((b) => b.scope === 'department').map((b) => [b.label, sum(live(s).filter((x) => x.department === b.refId && booked(x).slice(0, 4) === TODAY.slice(0, 4)).map((x) => x.price))])
      )
    ),
  },
  {
    q: 'How many upcoming trips does engineering have?',
    data: 'SEED',
    check: expectTotal((s) => live(s).filter((b) => b.department === 'Engineering' && b.startDate >= TODAY).length),
  },
  { q: 'Lufthansa spend this year', data: 'SEED', check: expectTotal(() => 0) },
  { q: 'How much did Bob spend?', data: 'SEED', check: (a) => (a.kind === 'unsure' ? null : `expected "unsure" for unknown person, got total ${a.total}`) },
  {
    q: "what did marcus spend on meals",
    data: 'SEED',
    check: expectTotal((s) => sum(s.expenses.filter((e) => e.userId === 'u_marcus' && e.category === 'Meals' && e.status !== 'rejected').map((e) => e.amount))),
  },
  {
    q: 'savings rate by department',
    data: 'SEED',
    check: expectGroups((s) => {
      const sv = groupBy(live(s), (b) => b.department, (b) => b.savings);
      const mk = groupBy(live(s), (b) => b.department, (b) => b.marketPrice);
      return Object.fromEntries(Object.keys(sv).map((k) => [k, sv[k] / mk[k]]));
    }),
  },

  /* ---------------- EXT ---------------- */
  {
    q: 'How much did Marcus spend on hotels in Q4?',
    data: 'EXT',
    check: expectTotal((s) => sum(live(s).filter((b) => b.travelerId === 'u_marcus' && b.type === 'hotel' && inRange(booked(b), Q4[0], Q4[1])).map((b) => b.price))),
  },
  {
    q: 'travel spend by month this year',
    data: 'EXT',
    check: expectGroups((s) =>
      groupBy(
        live(s).filter((b) => booked(b).startsWith(String(Y))),
        (b) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(booked(b).slice(5, 7)) - 1]} ${Y}`,
        (b) => b.price
      )
    ),
  },
  {
    q: 'Which airline do we spend the most on?',
    data: 'EXT',
    check: expectGroups((s) => groupBy(live(s).filter((b) => b.type === 'flight'), airlineOf, (b) => b.price), { ordered: true }),
  },
  {
    q: 'average hotel spend per trip by department',
    data: 'EXT',
    check: expectGroups((s) => {
      const h = live(s).filter((b) => b.type === 'hotel');
      const tot = groupBy(h, (b) => b.department, (b) => b.price);
      const n = groupBy(h, (b) => b.department, () => 1);
      return Object.fromEntries(Object.keys(tot).map((k) => [k, tot[k] / n[k]]));
    }),
  },
  {
    q: 'spend by quarter last year',
    data: 'EXT',
    check: expectGroups((s) =>
      groupBy(live(s).filter((b) => booked(b).startsWith(String(Y - 1))), (b) => `Q${Math.floor((Number(booked(b).slice(5, 7)) - 1) / 3) + 1} ${Y - 1}`, (b) => b.price)
    ),
  },
  {
    q: 'cancelled bookings in the last 90 days',
    data: 'EXT',
    check: expectTotal((s) => sum(s.bookings.filter((b) => b.status === 'cancelled' && inRange(booked(b), last90[0], last90[1])).map((b) => b.price))),
  },
  {
    q: 'cancelled vs confirmed bookings',
    data: 'EXT',
    check: (a, s) => {
      if (a.kind !== 'answer') return 'expected an answer';
      const c = a.rows.find((r) => r.label === 'Confirmed');
      const x = a.rows.filter((r) => r.label === 'Cancelled' || r.label === 'Declined');
      const expC = sum(s.bookings.filter((b) => b.status === 'confirmed').map((b) => b.price));
      const expX = sum(s.bookings.filter((b) => b.status === 'cancelled').map((b) => b.price));
      if (!c || !near(c.value, expC)) return `Confirmed ${c?.value} ≠ ${expC}`;
      if (!near(sum(x.map((r) => r.value)), expX)) return `Cancelled+Declined ${sum(x.map((r) => r.value))} ≠ ${expX}`;
      return null;
    },
  },
  {
    q: 'most expensive flight',
    data: 'EXT',
    check: (a, s) => {
      if (a.kind !== 'answer') return 'expected an answer';
      const top = live(s).filter((b) => b.type === 'flight').sort((x, y) => y.price - x.price)[0];
      return a.rows[0] && near(a.rows[0].value, top.price) && a.rows[0].label === top.title ? null : `top ${a.rows[0]?.label}=${a.rows[0]?.value} ≠ ${top.title}=${top.price}`;
    },
  },
  {
    q: 'hotel spend at Marriott',
    data: 'EXT',
    check: expectTotal((s) => sum(live(s).filter((b) => b.type === 'hotel' && /marriott/i.test(b.title)).map((b) => b.price))),
  },
  {
    q: 'spend this month vs last month',
    data: 'EXT',
    check: (a, s) => {
      if (a.kind !== 'answer' || a.rows.length !== 2) return `expected 2 period rows, got ${a.rows.length}`;
      const thisM = sum(live(s).filter((b) => inRange(booked(b), firstOf(Y, M0), lastOf(Y, M0))).map((b) => b.price));
      const prevM = sum(live(s).filter((b) => inRange(booked(b), ymd(new Date(Y, M0 - 1, 1)), ymd(new Date(Y, M0, 0)))).map((b) => b.price));
      return near(a.rows[0].value, thisM) && near(a.rows[1].value, prevM) ? null : `${a.rows[0].value}/${a.rows[1].value} ≠ ${thisM}/${prevM}`;
    },
  },
  {
    q: 'How many people traveled last quarter?',
    data: 'EXT',
    check: expectTotal((s) => new Set(live(s).filter((b) => inRange(booked(b), lastQStart, lastQEnd)).map((b) => b.travelerId)).size),
  },
  {
    q: 'top 2 cities by spend',
    data: 'EXT',
    check: (a, s) => {
      if (a.kind !== 'answer') return 'expected an answer';
      const nyc = sum(live(s).filter(nycTitle).map((b) => b.price));
      return a.rows[0]?.label === 'New York' && near(a.rows[0].value, nyc) && a.rows.length === 2
        ? null
        : `rows ${a.rows.map((r) => `${r.label}=${r.value}`).join(', ')} (expected New York=${nyc} first, 2 rows)`;
    },
  },
  {
    q: 'How much did Marcos spend?',
    data: 'EXT',
    check: expectTotal((s) => sum(live(s).filter((b) => b.travelerId === 'u_marcus').map((b) => b.price))),
  },
  { q: 'How much did Sam spend?', data: 'EXT', check: (a) => (a.kind === 'unsure' ? null : 'expected "unsure": two people are called Sam') },
  {
    q: 'expenses over $100',
    data: 'EXT',
    check: expectTotal((s) => sum(s.expenses.filter((e) => e.status !== 'rejected' && e.amount > 100).map((e) => e.amount))),
  },
  {
    q: 'Delta spend in the last 12 months',
    data: 'EXT',
    check: expectTotal((s) =>
      sum(live(s).filter((b) => b.type === 'flight' && /delta/i.test(b.airline ?? b.detail) && booked(b) > ymd(new Date(Y - 1, M0, Number(TODAY.slice(8, 10)))) && booked(b) <= TODAY).map((b) => b.price))
    ),
  },
  {
    q: 'Who saved the most in Sales?',
    data: 'EXT',
    check: expectGroups((s) => groupBy(live(s).filter((b) => b.department === 'Sales'), (b) => nameOf(s, b.travelerId), (b) => b.savings), { ordered: true }),
  },
  {
    q: 'ground transport expenses this year',
    data: 'EXT',
    check: expectTotal((s) => sum(s.expenses.filter((e) => e.category === 'Ground transport' && e.status !== 'rejected' && e.date.startsWith(String(Y))).map((e) => e.amount))),
  },
  { q: 'spend in Zurichh by gizmo', data: 'EXT', check: (a) => (a.kind === 'unsure' ? null : 'expected "unsure" for nonsense words') },
];
