/**
 * Dining date/time rules, shared by every place a table time is chosen (Dining
 * search, results refine bar, event group-dinner picker) and by the slot
 * pickers that show availability. Pure functions — safe on server and client.
 *
 * "Now" is the traveler's device clock. Restaurants don't come with a timezone
 * in the directory, so a search for a venue in another timezone is judged by
 * the traveler's local time (the same convention the date inputs already use).
 */

/** Slot granularity for the time picker (OpenTable books on 15-minute slots). */
export const SLOT_STEP_MIN = 15;
/** Earliest / latest time offered in the picker. */
export const FIRST_SLOT_MIN = 7 * 60; // 7:00 AM
export const LAST_SLOT_MIN = 23 * 60 + 30; // 11:30 PM
/** Preferred default dinner time. */
export const DEFAULT_DINING_TIME = '19:00';

const pad = (n: number) => String(n).padStart(2, '0');

export function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function fromMinutes(mins: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(mins)));
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** Local calendar date (YYYY-MM-DD) for a Date. */
export function localISODate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return localISODate(new Date(y, (m || 1) - 1, (d || 1) + days));
}

function label12h(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h % 12 || 12}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`;
}

/**
 * The earliest bookable minute-of-day for `date`, given `now`:
 *  - a future date → the first slot of the day,
 *  - today → now rounded UP to the next slot (6:07 → 6:15; 6:15 → 6:30),
 *  - a past date → Infinity (nothing is bookable).
 */
export function earliestSlotMinutes(date: string, now: Date = new Date()): number {
  const today = localISODate(now);
  if (!date || date < today) return Infinity;
  if (date > today) return FIRST_SLOT_MIN;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const next = Math.ceil((nowMin + 1) / SLOT_STEP_MIN) * SLOT_STEP_MIN;
  return Math.max(FIRST_SLOT_MIN, next);
}

/** True when date+time is already in the past (or not bookable today). */
export function isPastDiningTime(date: string, time: string, now: Date = new Date()): boolean {
  const t = toMinutes(time);
  if (!Number.isFinite(t)) return true;
  return t < earliestSlotMinutes(date, now);
}

export interface TimeOption {
  value: string;
  label: string;
  disabled: boolean;
}

/** Every slot of the day for the time picker, past ones disabled for today. */
export function diningTimeOptions(date: string, now: Date = new Date(), current?: string): TimeOption[] {
  const earliest = earliestSlotMinutes(date, now);
  const out: TimeOption[] = [];
  for (let m = FIRST_SLOT_MIN; m <= LAST_SLOT_MIN; m += SLOT_STEP_MIN) {
    out.push({ value: fromMinutes(m), label: label12h(m), disabled: m < earliest });
  }
  // Keep an off-grid current value (e.g. 7:10 from an old link) selectable/visible.
  const cur = current ? toMinutes(current) : NaN;
  if (Number.isFinite(cur) && !out.some((o) => o.value === fromMinutes(cur))) {
    out.push({ value: fromMinutes(cur), label: label12h(cur), disabled: cur < earliest });
    out.sort((a, b) => a.value.localeCompare(b.value));
  }
  return out;
}

/**
 * The best default date+time: today at the preferred time if that's still
 * ahead, today's next open slot if the preferred time has passed, or tomorrow
 * at the preferred time once today is over.
 */
export function defaultDiningWhen(
  now: Date = new Date(),
  preferred = DEFAULT_DINING_TIME,
  preferredDate?: string
): { date: string; time: string } {
  const today = localISODate(now);
  const date = preferredDate && preferredDate >= today ? preferredDate : today;
  const earliest = earliestSlotMinutes(date, now);
  const want = toMinutes(preferred);
  if (earliest <= LAST_SLOT_MIN) {
    return { date, time: fromMinutes(Math.max(want, earliest)) };
  }
  return { date: addDaysISO(date, 1), time: preferred };
}

/**
 * Snap a date+time forward to the next valid slot if it's in the past.
 * Used when the date changes to today (so the time picker never sits on a
 * time that's already gone).
 */
export function clampDiningWhen(
  date: string,
  time: string,
  now: Date = new Date()
): { date: string; time: string } {
  if (!isPastDiningTime(date, time, now)) return { date, time };
  return defaultDiningWhen(now, time, date);
}

/**
 * Human message for an invalid date/time, or null when it's bookable.
 * Shown inline next to the search button.
 */
export function diningWhenError(date: string, time: string, now: Date = new Date()): string | null {
  if (!date) return 'Pick a date.';
  if (!Number.isFinite(toMinutes(time))) return 'Pick a time.';
  const today = localISODate(now);
  if (date < today) return 'That date has already passed — pick today or a later date.';
  const earliest = earliestSlotMinutes(date, now);
  if (toMinutes(time) < earliest) {
    return earliest <= LAST_SLOT_MIN
      ? `That time has already passed — the next available time today is ${label12h(earliest)}.`
      : 'It’s too late to book today — pick a time tomorrow or later.';
  }
  return null;
}

/* ------------------------------------------------------------ slot picking -- */

/**
 * Order slot times by how close they are to the requested time (ties go to the
 * later slot — a table 15 min after is usually more useful than 15 min before).
 */
export function sortByCloseness<T extends { time: string }>(slots: T[], requested: string): T[] {
  const r = toMinutes(requested);
  return [...slots].sort((a, b) => {
    const da = Math.abs(toMinutes(a.time) - r);
    const db = Math.abs(toMinutes(b.time) - r);
    if (da !== db) return da - db;
    return toMinutes(b.time) - toMinutes(a.time);
  });
}

/**
 * The `n` bookable times nearest the requested time (the requested time
 * itself included when it's open), dropping anything already in the past for
 * `date`. Returned in clock order for display; use `closestTime` to highlight.
 */
export function nearestTimes(
  avail: { requestedAvailable: boolean; slots: { time: string; available: boolean }[] } | null | undefined,
  requested: string,
  date: string,
  n = 5,
  now: Date = new Date()
): string[] {
  if (!avail) return [];
  const earliest = earliestSlotMinutes(date, now);
  const all = new Set<string>();
  if (avail.requestedAvailable) all.add(fromMinutes(toMinutes(requested)));
  for (const s of avail.slots ?? []) if (s.available) all.add(s.time);
  const future = [...all]
    .filter((t) => Number.isFinite(toMinutes(t)) && toMinutes(t) >= earliest)
    .map((time) => ({ time }));
  return sortByCloseness(future, requested)
    .slice(0, n)
    .map((s) => s.time)
    .sort((a, b) => toMinutes(a) - toMinutes(b));
}

/** The single time from `times` closest to `requested` (for highlighting). */
export function closestTime(times: string[], requested: string): string | null {
  if (!times.length) return null;
  return sortByCloseness(
    times.map((time) => ({ time })),
    requested
  )[0].time;
}

/** "15 min earlier" / "30 min later" / "Exact" — short label for a slot. */
export function offsetLabel(time: string, requested: string): string {
  const d = toMinutes(time) - toMinutes(requested);
  if (!Number.isFinite(d) || d === 0) return 'Exact';
  const abs = Math.abs(d);
  const span = abs >= 60 && abs % 60 === 0 ? `${abs / 60} hr` : abs > 60 ? `${Math.floor(abs / 60)} hr ${abs % 60} min` : `${abs} min`;
  return `${span} ${d < 0 ? 'earlier' : 'later'}`;
}
