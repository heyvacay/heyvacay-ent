'use client';

import { useEffect, useState } from 'react';
import { Input, Select, cn } from './ui';
import { diningTimeOptions, localISODate } from '@/lib/diningTime';

/**
 * A clock that ticks every 30s, so past-time rules (disabled slots, the inline
 * "that time has passed" message) stay right while a page sits open.
 */
export function useDiningClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Date input that can't go before today. */
export function DiningDateInput({
  value,
  onChange,
  now,
  invalid,
  className,
}: {
  value: string;
  onChange: (date: string) => void;
  now: Date;
  invalid?: boolean;
  className?: string;
}) {
  return (
    <Input
      type="date"
      value={value}
      min={localISODate(now)}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid || undefined}
      className={cn(invalid && 'border-rose-400 focus:border-rose-500 focus:ring-rose-200', className)}
    />
  );
}

/**
 * 15-minute time picker. For today, times that have already passed (rounded up
 * to the next slot) are disabled; for a past date every time is.
 */
export function DiningTimeSelect({
  date,
  value,
  onChange,
  now,
  invalid,
  className,
}: {
  date: string;
  value: string;
  onChange: (time: string) => void;
  now: Date;
  invalid?: boolean;
  className?: string;
}) {
  const options = diningTimeOptions(date, now, value);
  return (
    <Select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-invalid={invalid || undefined}
      className={cn(invalid && 'border-rose-400 focus:border-rose-500 focus:ring-rose-200', className)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

/** Inline validation message under a dining date/time row. */
export function DiningWhenError({
  message,
  fixLabel,
  onFix,
  className,
}: {
  message: string | null;
  fixLabel?: string;
  onFix?: () => void;
  className?: string;
}) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
        className
      )}
    >
      <span>{message}</span>
      {onFix && fixLabel && (
        <button
          type="button"
          onClick={onFix}
          className="font-semibold text-rose-800 underline underline-offset-2 hover:text-rose-900 dark:text-rose-200"
        >
          {fixLabel}
        </button>
      )}
    </div>
  );
}
