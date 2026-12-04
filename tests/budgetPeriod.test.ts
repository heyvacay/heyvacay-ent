/**
 * Budget periods + Budget Guard alerts: spend is counted inside each budget's
 * own period (booking date, company time zone), so the 1 January rollover
 * starts every annual budget at zero and can't fire false "over budget"
 * alerts, and an alert fires at most once per budget per period.
 * Run: npm run test:budget
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEED } from '../src/lib/seed';
import type { AppState, Booking, Budget } from '../src/lib/types';
import { budgetWindow, spendForPeriod } from '../src/lib/budgetPeriod';
import { computeBudgetAlerts, periodKey, runGuard, type SpentFor } from '../src/lib/autoPolicy';
import { addDaysKey, dayKey, periodElapsedShare } from '../src/lib/dates';

const TZ = 'America/Chicago';

function bk(id: string, createdAt: string, price: number, dept = 'Sales', status: Booking['status'] = 'confirmed'): Booking {
  return {
    id,
    type: 'hotel',
    title: `Hotel ${id}`,
    detail: '',
    travelerId: 'u_marcus',
    bookedById: 'u_marcus',
    department: dept,
    startDate: createdAt.slice(0, 10),
    endDate: createdAt.slice(0, 10),
    marketPrice: price,
    price,
    savings: 0,
    pointsEarned: 0,
    status,
    createdAt,
  };
}

const SALES_YEAR: Budget = { id: 'b_sales', scope: 'department', refId: 'Sales', label: 'Sales', limit: 10000, period: 'year' };
const CO_YEAR: Budget = { id: 'b_co', scope: 'company', refId: null, label: 'Company', limit: 20000, period: 'year' };

// 2026 was a big year: Sales spent 15,000 against a 10,000 annual budget.
const BOOKINGS_2026: Booking[] = [
  bk('a', '2026-03-10', 6000),
  bk('b', '2026-09-02T15:00:00.000Z', 5000),
  bk('c', '2026-12-30', 4000),
  bk('x', '2026-11-11', 9999, 'Sales', 'cancelled'),
];

function state(bookings: Booking[], budgets: Budget[] = [CO_YEAR, SALES_YEAR], extra: Partial<AppState> = {}): AppState {
  return {
    ...SEED,
    company: { ...SEED.company, timeZone: TZ },
    bookings,
    budgets,
    budgetAlertsSent: {},
    notifications: [],
    autoPolicy: { mode: 'off', recommendations: [], log: [], rules: [], dismissed: {} },
    ...extra,
  };
}

const JAN1_2027 = new Date('2027-01-01T14:00:00.000Z'); // 8 am in Chicago
const DEC15_2026 = new Date('2026-12-15T18:00:00.000Z');

/* ---------------- period windows ---------------- */

test('annual window rolls over on 1 January in the company time zone', () => {
  assert.equal(budgetWindow('year', DEC15_2026, TZ).key, '2026');
  assert.equal(budgetWindow('year', JAN1_2027, TZ).key, '2027');
  // 1 Jan 03:00 UTC is still 31 Dec (9 pm) in Chicago.
  assert.equal(budgetWindow('year', new Date('2027-01-01T03:00:00.000Z'), TZ).key, '2026');
  assert.deepEqual(
    { start: budgetWindow('year', JAN1_2027, TZ).start, end: budgetWindow('year', JAN1_2027, TZ).end },
    { start: '2027-01-01', end: '2028-01-01' }
  );
});

test('month and quarter windows', () => {
  const w = budgetWindow('month', JAN1_2027, TZ);
  assert.deepEqual([w.start, w.end, w.key, w.label], ['2027-01-01', '2027-02-01', '2027-01', 'January 2027']);
  const q = budgetWindow('quarter', new Date('2026-11-20T12:00:00Z'), TZ);
  assert.deepEqual([q.start, q.end, q.key, q.label], ['2026-10-01', '2027-01-01', '2026-Q4', 'Q4 2026']);
  assert.equal(periodKey('quarter', JAN1_2027, TZ), '2027-Q1');
});

test('elapsed share is 0 at the start of the year and ~1 at the end', () => {
  assert.ok(periodElapsedShare('year', new Date('2027-01-01T06:05:00Z'), TZ) < 0.001);
  assert.ok(periodElapsedShare('year', new Date('2026-12-31T23:00:00-06:00'), TZ) > 0.99);
});

test('dayKey converts timestamps to the company zone and leaves calendar dates alone', () => {
  assert.equal(dayKey('2027-01-01T03:00:00.000Z', TZ), '2026-12-31');
  assert.equal(dayKey('2027-01-01T03:00:00.000Z', 'UTC'), '2027-01-01');
  assert.equal(dayKey('2026-12-31', TZ), '2026-12-31');
  assert.equal(addDaysKey('2026-12-31', 1), '2027-01-01');
});

/* ---------------- spend ---------------- */

test('spend counts only the current period (cancelled excluded)', () => {
  assert.equal(spendForPeriod(BOOKINGS_2026, 'department', 'Sales', 'year', DEC15_2026, TZ), 15000);
  assert.equal(spendForPeriod(BOOKINGS_2026, 'department', 'Sales', 'year', JAN1_2027, TZ), 0);
  assert.equal(spendForPeriod(BOOKINGS_2026, 'department', 'Sales', 'month', DEC15_2026, TZ), 4000);
  assert.equal(spendForPeriod(BOOKINGS_2026, 'department', 'Sales', 'quarter', DEC15_2026, TZ), 4000);
  assert.equal(spendForPeriod(BOOKINGS_2026, 'company', null, 'quarter', new Date('2026-09-30T12:00:00Z'), TZ), 5000);
});

test('a New Year’s Eve booking made at 9 pm Chicago time counts in the old year', () => {
  const nye = [bk('nye', '2027-01-01T03:00:00.000Z', 700)];
  assert.equal(spendForPeriod(nye, 'company', null, 'year', JAN1_2027, TZ), 0);
  assert.equal(spendForPeriod(nye, 'company', null, 'year', DEC15_2026, TZ), 700);
});

/* ---------------- alerts ---------------- */

const spentFrom = (bookings: Booking[]): SpentFor => (scope, refId, o) =>
  spendForPeriod(bookings, scope, refId, o?.period ?? 'year', o?.now ?? Date.now(), TZ);

test('over budget in December 2026 → one 100% alert for the 2026 period', () => {
  const alerts = computeBudgetAlerts([SALES_YEAR], spentFrom(BOOKINGS_2026), {}, DEC15_2026, TZ);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'pct100');
  assert.equal(alerts[0].periodKey, '2026');
  assert.ok(alerts[0].keys.includes('b_sales:2026:pct100'));
  assert.ok(alerts[0].keys.includes('b_sales:2026:pct80'));
  assert.match(alerts[0].message, /in 2026/);
});

test('1 January 2027: no false "over budget" alert from 2026 bookings', () => {
  const alerts = computeBudgetAlerts([CO_YEAR, SALES_YEAR], spentFrom(BOOKINGS_2026), {}, JAN1_2027, TZ);
  assert.deepEqual(alerts, []);
});

test('runGuard on 1 January sends no emails even though 2026 was over budget', () => {
  const s = state(BOOKINGS_2026, [CO_YEAR, SALES_YEAR], {
    budgetAlertsSent: { 'b_sales:2026:pct100': '2026-12-15T18:00:00.000Z', 'b_sales:2026:pct80': '2026-12-15T18:00:00.000Z' },
  });
  const res = runGuard(s, undefined, JAN1_2027);
  assert.equal(res.emails.length, 0);
  assert.equal(res.changed, false);
});

test('an alert fires once per budget per period, and again only in a new period', () => {
  const s0 = state(BOOKINGS_2026);
  const first = runGuard(s0, undefined, DEC15_2026);
  const salesEmails = first.emails.filter((e) => e.template === 'budgetAlert' && e.data.label === 'Sales');
  assert.ok(salesEmails.length > 0, 'first run alerts');
  assert.ok(salesEmails.every((e) => e.dedupeKey?.startsWith('b_sales:2026:pct100:')));
  assert.equal(salesEmails[0].data.period, '2026');

  // Same period, run again (another tab, the 30-min sweep…) → nothing new.
  const second = runGuard(first.state, undefined, new Date('2026-12-20T18:00:00Z'));
  assert.equal(second.emails.length, 0);

  // New year, new spend that crosses 80% of the 2027 budget → a fresh 2027 alert.
  const s2027 = { ...second.state, bookings: [...BOOKINGS_2026, bk('d', '2027-02-01', 8500)] };
  const feb = new Date('2027-02-10T18:00:00Z');
  const third = runGuard(s2027, undefined, feb);
  const keys = third.emails.map((e) => e.dedupeKey ?? '');
  assert.ok(keys.some((k) => k.startsWith('b_sales:2027:pct80:')), keys.join(', '));
  assert.ok(!keys.some((k) => k.includes(':2026:')));
});

test('monthly budgets reset on the 1st', () => {
  const monthly: Budget = { ...SALES_YEAR, id: 'b_m', period: 'month', limit: 3000 };
  const dec = computeBudgetAlerts([monthly], spentFrom(BOOKINGS_2026), {}, new Date('2026-12-31T18:00:00Z'), TZ);
  assert.equal(dec.length, 1);
  assert.equal(dec[0].periodKey, '2026-12');
  const jan = computeBudgetAlerts([monthly], spentFrom(BOOKINGS_2026), {}, JAN1_2027, TZ);
  assert.deepEqual(jan, []);
});
