'use client';

/**
 * Yesterday → Tomorrow scrubber for the live map. "Now" sits in the middle;
 * dragging the handle (or arrow keys) moves everyone to where they were or
 * will be at that moment. Snaps back to live near the center.
 */

import { useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { cn } from '@/components/app/ui';
import { clockIn } from '@/lib/airports';

const H = 3_600_000;
const STEP = 5 * 60_000;

interface Props {
  now: number;
  /** The instant shown; equals `now` when live. */
  value: number;
  /** null = back to live. */
  onChange: (t: number | null) => void;
  /** Hours either side of now. */
  span?: number;
}

const weekday = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short' });

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function TimeSlider({ now, value, onChange, span = 24 }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const min = now - span * H;
  const max = now + span * H;
  const live = Math.abs(value - now) < 60_000;
  const pct = ((value - min) / (max - min)) * 100;

  const commit = (t: number) => {
    const clamped = Math.max(min, Math.min(max, t));
    // Magnetic "now": within ±10 min snaps back to live.
    if (Math.abs(clamped - now) <= 10 * 60_000) return onChange(null);
    onChange(Math.round(clamped / STEP) * STEP);
  };

  const fromClientX = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    commit(min + f * (max - min));
  };

  // Midnights inside the range → day segments.
  const days: { start: number; end: number; label: string }[] = [];
  const today0 = startOfDay(now);
  for (let d = -1; d <= 1; d++) {
    const s = new Date(today0);
    s.setDate(s.getDate() + d);
    const e = new Date(today0);
    e.setDate(e.getDate() + d + 1);
    const start = Math.max(min, s.getTime());
    const end = Math.min(max, e.getTime());
    if (end - start > H) days.push({ start, end, label: d === -1 ? 'Yesterday' : d === 0 ? 'Today' : 'Tomorrow' });
  }
  const pos = (t: number) => ((t - min) / (max - min)) * 100;
  const fillFrom = Math.min(pos(now), pct);
  const fillTo = Math.max(pos(now), pct);
  const dayOf = (t: number) => {
    const d = Math.round((startOfDay(t) - today0) / (24 * H));
    return d === 0 ? 'Today' : d === -1 ? 'Yesterday' : d === 1 ? 'Tomorrow' : '';
  };

  return (
    <div className="flex items-center gap-3 sm:gap-4">
      <button
        type="button"
        onClick={() => onChange(null)}
        disabled={live}
        className={cn(
          'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors',
          live
            ? 'cursor-default bg-emerald-50 text-emerald-700'
            : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:hover:bg-white/10'
        )}
        title={live ? 'Showing where everyone is right now' : 'Jump back to now'}
      >
        {live ? (
          <>
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            Live
          </>
        ) : (
          <>
            <RotateCcw className="h-3.5 w-3.5" /> Now
          </>
        )}
      </button>

      <div className="relative min-w-0 flex-1 pb-5 pt-9">
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Time"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={`${dayOf(value)} ${clockIn(value)}${live ? ' (now)' : ''}`}
          className="relative h-2 cursor-pointer touch-none rounded-full bg-slate-200 outline-none focus-visible:ring-2 focus-visible:ring-brand/60 dark:bg-white/10"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            setDragging(true);
            fromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (dragging) fromClientX(e.clientX);
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onKeyDown={(e) => {
            const big = e.shiftKey ? 4 : 1;
            let next: number | null = null;
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = value + 15 * 60_000 * big;
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = value - 15 * 60_000 * big;
            else if (e.key === 'PageUp') next = value + 3 * H;
            else if (e.key === 'PageDown') next = value - 3 * H;
            else if (e.key === 'Home') next = min;
            else if (e.key === 'End') next = max;
            if (next == null) return;
            e.preventDefault();
            const c = Math.max(min, Math.min(max, next));
            onChange(Math.abs(c - now) < 60_000 ? null : c);
          }}
        >
          {/* now → handle */}
          <div
            className="pointer-events-none absolute inset-y-0 rounded-full bg-orange-400/80"
            style={{ left: `${fillFrom}%`, width: `${fillTo - fillFrom}%` }}
          />
          {/* midnight ticks */}
          {days.slice(1).map((d) => (
            <span
              key={d.start}
              className="pointer-events-none absolute top-1/2 h-4 w-px -translate-y-1/2 bg-slate-300 dark:bg-white/20"
              style={{ left: `${pos(d.start)}%` }}
            />
          ))}
          {/* now tick */}
          <span
            className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-emerald-500 shadow dark:border-[#16223c]"
            style={{ left: '50%' }}
          />
          {/* handle */}
          <span
            className={cn(
              'pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-orange-500 shadow-md ring-1 ring-black/10 transition-transform dark:border-[#16223c]',
              dragging && 'scale-110'
            )}
            style={{ left: `${pct}%` }}
          />
          {/* time bubble */}
          <span
            className="pointer-events-none absolute -top-9 -translate-x-1/2 whitespace-nowrap rounded-lg bg-navy px-2 py-1 text-[11px] font-semibold tabular-nums text-white shadow-md dark:bg-brand dark:text-navy-deep"
            style={{ left: `clamp(36px, ${pct}%, calc(100% - 36px))` }}
          >
            {!live && dayOf(value) !== 'Today' ? `${dayOf(value)} · ` : ''}
            {clockIn(value)}
          </span>
        </div>
        {/* day labels */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 text-[11px] font-medium text-slate-400">
          {days.map((d) => {
            const w = pos(d.end) - pos(d.start);
            return (
              <span
                key={d.label}
                className={cn('absolute whitespace-nowrap text-center', d.label === 'Today' && 'text-slate-500')}
                style={{ left: `${pos(d.start)}%`, width: `${w}%` }}
              >
                {w >= 12 ? d.label : w >= 6 ? weekday(d.start) : ''}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
