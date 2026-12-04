/**
 * Budget spend for the budget's OWN period — the single definition used by the
 * Budgets page, Budget Guard AI (pacing + alerts), the approval screen, the
 * employee "my budget" view and "Ask for any report".
 *
 *   • A booking counts on its BOOKING date (createdAt, falling back to the
 *     travel start date), taken as a calendar day in the company's time zone
 *     (see ./dates). That matches invoices and reports, which also go by
 *     booking date.
 *   • month → this calendar month, quarter → this calendar quarter,
 *     year → this calendar year. A per-trip budget caps each trip, so its
 *     running total is shown for the calendar year.
 *   • Cancelled bookings never count.
 *
 * Pure + isomorphic.
 */

import type { Budget, BudgetScope } from './types';
import {
  DEFAULT_TIME_ZONE,
  dayKey,
  periodKeyOfDay,
  periodRange,
  type CalendarPeriod,
} from './dates';

export type BudgetPeriod = Budget['period'];

/** The calendar window a budget period is measured over. */
export function calendarPeriodOf(period: BudgetPeriod | undefined): CalendarPeriod {
  if (period === 'month' || period === 'quarter') return period;
  return 'year'; // 'year', 'trip' and unknown
}

export interface BudgetWindow {
  period: CalendarPeriod;
  /** First day (inclusive), "YYYY-MM-DD" in the company zone. */
  start: string;
  /** Day after the last day (exclusive). */
  end: string;
  /** "2026", "2026-Q4", "2026-11". */
  key: string;
  /** "2026", "Q4 2026", "November 2026". */
  label: string;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function budgetWindow(
  period: BudgetPeriod | undefined,
  now: Date | number = Date.now(),
  tz: string = DEFAULT_TIME_ZONE
): BudgetWindow {
  const cal = calendarPeriodOf(period);
  const today = dayKey(typeof now === 'number' ? new Date(now) : now, tz);
  const { start, end } = periodRange(cal, today);
  const key = periodKeyOfDay(cal, today);
  const label =
    cal === 'month'
      ? `${MONTHS[Number(today.slice(5, 7)) - 1]} ${today.slice(0, 4)}`
      : cal === 'quarter'
        ? `${key.slice(5)} ${key.slice(0, 4)}`
        : key;
  return { period: cal, start, end, key, label };
}

export interface SpendBooking {
  status: string;
  price: number;
  department?: string;
  travelerId: string;
  createdAt?: string;
  startDate?: string;
}

/** The calendar day a booking's spend lands on (company zone). */
export function bookingSpendDay(b: Pick<SpendBooking, 'createdAt' | 'startDate'>, tz: string = DEFAULT_TIME_ZONE): string {
  return dayKey(b.createdAt || b.startDate || '', tz);
}

export function bookingInScope(b: SpendBooking, scope: BudgetScope, refId: string | null): boolean {
  if (scope === 'company') return true;
  if (scope === 'department') return b.department === refId;
  return b.travelerId === refId;
}

/** Committed (non-cancelled) booking spend for a scope inside a budget window. */
export function spendInWindow(
  bookings: SpendBooking[],
  scope: BudgetScope,
  refId: string | null,
  win: Pick<BudgetWindow, 'start' | 'end'>,
  tz: string = DEFAULT_TIME_ZONE
): number {
  let sum = 0;
  for (const b of bookings) {
    if (b.status === 'cancelled') continue;
    if (!bookingInScope(b, scope, refId)) continue;
    const d = bookingSpendDay(b, tz);
    if (!d || d < win.start || d >= win.end) continue;
    sum += Number(b.price) || 0;
  }
  return Math.round(sum * 100) / 100;
}

/** Spend for a scope in the CURRENT period of `period`. */
export function spendForPeriod(
  bookings: SpendBooking[],
  scope: BudgetScope,
  refId: string | null,
  period: BudgetPeriod | undefined,
  now: Date | number = Date.now(),
  tz: string = DEFAULT_TIME_ZONE
): number {
  return spendInWindow(bookings, scope, refId, budgetWindow(period, now, tz), tz);
}

/** The period of the budget that governs a scope (its own budget, else annual). */
export function budgetPeriodFor(
  budgets: Pick<Budget, 'scope' | 'refId' | 'period'>[],
  scope: BudgetScope,
  refId: string | null
): BudgetPeriod {
  const b = budgets.find((x) => x.scope === scope && (scope === 'company' || x.refId === refId));
  return b?.period ?? 'year';
}

/** "this year" / "this quarter" / "this month" — for labels next to spend. */
export function periodPhrase(period: BudgetPeriod | undefined): string {
  const cal = calendarPeriodOf(period);
  return cal === 'month' ? 'this month' : cal === 'quarter' ? 'this quarter' : 'this year';
}
