/**
 * One date rule for money and reporting: every record is reduced to a calendar
 * day "YYYY-MM-DD" in the COMPANY's time zone, and periods (month, quarter,
 * year) are compared as plain strings. No `Date` getters that depend on the
 * viewer's browser zone, no UTC slicing of timestamps, so Enterprise, Nova and
 * the server put a booking made at 7 pm on Dec 31 in Chicago in the same period.
 *
 *   • A bare calendar date ("2026-12-31") has no time zone — it is used as is.
 *   • A timestamp ("2026-12-31T23:30:00.000Z") is converted to the company zone.
 *
 * Pure + isomorphic (Intl only).
 */

/** Used when a company has not chosen a zone (HeyVacay bills in US Central). */
export const DEFAULT_TIME_ZONE = 'America/Chicago';

const BARE_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The company's IANA time zone (falls back to DEFAULT_TIME_ZONE). */
export function companyTimeZone(company?: { timeZone?: string } | null): string {
  const tz = company?.timeZone?.trim();
  if (tz && isValidTimeZone(tz)) return tz;
  return DEFAULT_TIME_ZONE;
}

const tzOk = new Map<string, boolean>();
export function isValidTimeZone(tz: string): boolean {
  const hit = tzOk.get(tz);
  if (hit !== undefined) return hit;
  let ok = false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    ok = true;
  } catch {
    ok = false;
  }
  tzOk.set(tz, ok);
  return ok;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function dayFormatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/**
 * The calendar day of a record in `tz`, as "YYYY-MM-DD". Bare dates are
 * returned unchanged; timestamps / Date / epoch ms are converted. Returns ''
 * for anything unparseable.
 */
export function dayKey(value: string | number | Date | null | undefined, tz: string = DEFAULT_TIME_ZONE): string {
  if (value == null || value === '') return '';
  if (typeof value === 'string') {
    const s = value.trim();
    if (BARE_DAY.test(s)) return s;
    // "YYYY-MM-DDTHH:mm" with no zone = a local wall-clock time already.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return s.slice(0, 10);
  }
  const d = value instanceof Date ? value : new Date(value);
  const t = d.getTime();
  if (!Number.isFinite(t)) return '';
  // en-CA formats as YYYY-MM-DD.
  const parts = dayFormatter(tz).formatToParts(d);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Today in the company's zone. */
export function todayKey(tz: string = DEFAULT_TIME_ZONE, now: Date | number = Date.now()): string {
  return dayKey(typeof now === 'number' ? new Date(now) : now, tz);
}

/** "2026-12-31" → "2026-12". */
export const monthOf = (day: string) => day.slice(0, 7);
/** "2026-12-31" → "2026-Q4". */
export const quarterOf = (day: string) => `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
/** "2026-12-31" → "2026". */
export const yearOf = (day: string) => day.slice(0, 4);

const pad = (n: number) => String(n).padStart(2, '0');

/** Calendar arithmetic on bare days (UTC math, so no DST/zone drift). */
export function addDaysKey(day: string, days: number): string {
  const m = BARE_DAY.exec(day);
  if (!m) return day;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Whole days from a → b (b − a) between two bare days. */
export function daysBetweenKeys(a: string, b: string): number {
  const ma = BARE_DAY.exec(a);
  const mb = BARE_DAY.exec(b);
  if (!ma || !mb) return NaN;
  const ta = Date.UTC(Number(ma[1]), Number(ma[2]) - 1, Number(ma[3]));
  const tb = Date.UTC(Number(mb[1]), Number(mb[2]) - 1, Number(mb[3]));
  return Math.round((tb - ta) / 86400000);
}

export type CalendarPeriod = 'month' | 'quarter' | 'year';

/** Stable key of the period containing `day`, e.g. "2026-11", "2026-Q4", "2026". */
export function periodKeyOfDay(period: CalendarPeriod, day: string): string {
  if (period === 'month') return monthOf(day);
  if (period === 'quarter') return quarterOf(day);
  return yearOf(day);
}

/** [start, end) of the period containing `day`, as bare days (end exclusive). */
export function periodRange(period: CalendarPeriod, day: string): { start: string; end: string } {
  const y = Number(day.slice(0, 4));
  const m0 = Number(day.slice(5, 7)) - 1;
  const first = (yy: number, mm0: number) => {
    const yr = yy + Math.floor(mm0 / 12);
    const mo = ((mm0 % 12) + 12) % 12;
    return `${yr}-${pad(mo + 1)}-01`;
  };
  if (period === 'month') return { start: first(y, m0), end: first(y, m0 + 1) };
  if (period === 'quarter') {
    const q0 = Math.floor(m0 / 3) * 3;
    return { start: first(y, q0), end: first(y, q0 + 3) };
  }
  return { start: `${y}-01-01`, end: `${y + 1}-01-01` };
}

/** Is `day` inside the period that contains `ref`? */
export function sameCalendarPeriod(period: CalendarPeriod, day: string, ref: string): boolean {
  if (!day || !ref) return false;
  return periodKeyOfDay(period, day) === periodKeyOfDay(period, ref);
}

/**
 * Share of the period elapsed at `now` in `tz` (0..1), measured in whole days
 * plus the fraction of today, so it is the same on every device.
 */
export function periodElapsedShare(period: CalendarPeriod, now: Date | number, tz: string): number {
  const d = typeof now === 'number' ? new Date(now) : now;
  const today = dayKey(d, tz);
  const { start, end } = periodRange(period, today);
  const total = daysBetweenKeys(start, end);
  const done = daysBetweenKeys(start, today);
  // Fraction of the current day in the company zone.
  const hm = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const h = Number(hm.find((p) => p.type === 'hour')?.value ?? 0);
  const mi = Number(hm.find((p) => p.type === 'minute')?.value ?? 0);
  const frac = (h * 60 + mi) / 1440;
  return Math.min(1, Math.max(0, (done + frac) / total));
}
