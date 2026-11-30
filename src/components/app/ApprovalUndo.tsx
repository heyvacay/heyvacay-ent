'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Check, X, AlertTriangle, RotateCcw } from 'lucide-react';
import { cn } from './ui';
import {
  UNDO_WINDOW_MS,
  useNow,
  usePendingApprovals,
  type PendingApproval,
} from '@/lib/pendingApprovals';

/* Undo-window UI: the countdown ring, the inline banner/pill pages render, and
   the floating tray (mounted once in AppShell) that follows the manager around
   the app while an approval is counting down or booking. */

function remainingOf(entry: PendingApproval | undefined, now: number) {
  if (!entry) return 0;
  return Math.max(0, Math.min(UNDO_WINDOW_MS, entry.deadline - now));
}

/** Circular countdown with the whole seconds left in the middle. */
export function CountdownRing({
  remainingMs,
  totalMs = UNDO_WINDOW_MS,
  size = 44,
  stroke = 4,
  className,
  trackClassName = 'text-slate-200',
  arcClassName = 'text-brand-dark',
  labelClassName = 'text-slate-900',
}: {
  remainingMs: number;
  totalMs?: number;
  size?: number;
  stroke?: number;
  className?: string;
  trackClassName?: string;
  arcClassName?: string;
  labelClassName?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, remainingMs / totalMs));
  const secs = Math.ceil(remainingMs / 1000);
  return (
    <span
      className={cn('relative inline-grid shrink-0 place-items-center', className)}
      style={{ width: size, height: size }}
      role="timer"
      aria-label={`${secs} seconds left to undo`}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          className={trackClassName}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
          className={cn(arcClassName, 'transition-[stroke-dashoffset] duration-100 ease-linear')}
        />
      </svg>
      <span
        className={cn(
          'absolute inset-0 grid place-items-center font-display font-bold tabular-nums',
          size >= 56 ? 'text-lg' : size >= 40 ? 'text-sm' : 'text-[11px]',
          labelClassName
        )}
      >
        {secs}
      </span>
    </span>
  );
}

/** The entry for `key`, registered as shown inline on this page (so the
 *  floating tray doesn't duplicate it). */
export function useInlineApproval(key: string, show = true) {
  const pa = usePendingApprovals();
  const { registerInline } = pa;
  useEffect(() => (show ? registerInline(key) : undefined), [key, show, registerInline]);
  return { entry: pa.get(key), undo: () => pa.undo(key), commitNow: () => pa.commitNow(key) };
}

/** Prominent inline banner for the review page while the undo window runs. */
export function ApprovalUndoBanner({
  entry,
  travelerName,
  onUndo,
  onCommitNow,
}: {
  entry: PendingApproval;
  travelerName?: string;
  onUndo: () => void;
  onCommitNow: () => void;
}) {
  const now = useNow(entry.status === 'counting');
  const left = remainingOf(entry, now);
  const secs = Math.ceil(left / 1000);
  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-brand/40 bg-white shadow-sm">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <CountdownRing remainingMs={left} size={64} stroke={5} />
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-bold text-slate-900">
            Approved — booking starts in {secs}s
          </p>
          <p className="mt-0.5 text-sm text-slate-500">
            Changed your mind? Undo before the timer runs out and nothing is booked or sent. After
            that we book with the supplier and email {travelerName ?? 'the traveler'} the confirmation.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onUndo}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50"
          >
            <RotateCcw className="h-4 w-4" /> Undo
          </button>
          <button
            type="button"
            onClick={onCommitNow}
            className="rounded-lg px-3 py-2.5 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
          >
            Book now
          </button>
        </div>
      </div>
      <div className="h-1 w-full bg-slate-100">
        <div
          className="h-full bg-brand-dark transition-[width] duration-100 ease-linear"
          style={{ width: `${(left / UNDO_WINDOW_MS) * 100}%` }}
        />
      </div>
    </div>
  );
}

/** Compact countdown + Undo for list rows (approvals list, packages, bookings). */
export function InlineApprovalCountdown({ entryKey, className }: { entryKey: string; className?: string }) {
  const { entry, undo } = useInlineApproval(entryKey);
  const now = useNow(entry?.status === 'counting');
  if (!entry) return null;
  if (entry.status !== 'counting') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 text-sm font-medium text-slate-600',
          className
        )}
      >
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-brand-dark" />
        Booking…
      </span>
    );
  }
  const left = remainingOf(entry, now);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 rounded-xl border border-brand/40 bg-white py-1 pl-1 pr-1 shadow-sm',
        className
      )}
    >
      <CountdownRing remainingMs={left} size={30} stroke={3} />
      <span className="text-sm font-medium text-slate-700">
        Booking in <span className="tabular-nums">{Math.ceil(left / 1000)}s</span>
      </span>
      <button
        type="button"
        onClick={undo}
        className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-semibold text-slate-800 transition hover:bg-slate-200 dark:hover:bg-white/10"
      >
        <RotateCcw className="h-3.5 w-3.5" /> Undo
      </button>
    </span>
  );
}

/* ---------------- floating tray ---------------- */

const AUTO_CLEAR_MS = 7000;

function ToastCard({ entry }: { entry: PendingApproval }) {
  const { undo, dismiss } = usePendingApprovals();
  const now = useNow(entry.status === 'counting');
  const left = remainingOf(entry, now);

  // Successful outcomes clear themselves; warnings stay until closed.
  useEffect(() => {
    if (entry.status !== 'done' || entry.outcome?.tone !== 'success') return;
    const t = setTimeout(() => dismiss(entry.key), AUTO_CLEAR_MS);
    return () => clearTimeout(t);
  }, [entry.status, entry.outcome?.tone, entry.key, dismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto overflow-hidden rounded-2xl bg-[#0b1730] text-white shadow-2xl shadow-slate-900/20 ring-1 ring-white/10 dark:bg-[#1a2947] dark:ring-white/15"
    >
      <div className="flex items-center gap-3 p-3 pr-3.5">
        {entry.status === 'counting' ? (
          <CountdownRing
            remainingMs={left}
            size={40}
            stroke={3.5}
            trackClassName="text-white/15"
            arcClassName="text-brand"
            labelClassName="text-white"
          />
        ) : entry.status === 'running' ? (
          <span className="grid h-10 w-10 shrink-0 place-items-center">
            <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-white/15 border-t-brand" />
          </span>
        ) : (
          <span
            className={cn(
              'grid h-10 w-10 shrink-0 place-items-center rounded-full',
              entry.outcome?.tone === 'success'
                ? 'bg-emerald-400/15 text-emerald-300'
                : entry.outcome?.tone === 'error'
                  ? 'bg-red-400/15 text-red-300'
                  : 'bg-amber-400/15 text-amber-300'
            )}
          >
            {entry.outcome?.tone === 'success' ? (
              <Check className="h-5 w-5" />
            ) : (
              <AlertTriangle className="h-5 w-5" />
            )}
          </span>
        )}

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {entry.status === 'counting'
              ? `Approved · ${entry.title}`
              : entry.status === 'running'
                ? `Booking ${entry.title}…`
                : entry.title}
          </p>
          <p className="truncate text-xs text-white/60">
            {entry.status === 'counting' ? (
              <>
                Booking starts in <span className="tabular-nums">{Math.ceil(left / 1000)}s</span>
                {entry.subtitle ? ` · ${entry.subtitle}` : ''}
              </>
            ) : entry.status === 'running' ? (
              'Confirming with the supplier on the company account'
            ) : (
              entry.outcome?.headline
            )}
          </p>
        </div>

        {entry.status === 'counting' ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => undo(entry.key)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-sm font-bold text-[#06101f] transition hover:brightness-95"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Undo
            </button>
          </div>
        ) : entry.status === 'done' ? (
          <div className="flex shrink-0 items-center gap-1">
            {entry.outcome?.tone !== 'success' && (
              <Link
                href={entry.href}
                onClick={() => dismiss(entry.key)}
                className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-brand transition hover:bg-white/10"
              >
                View
              </Link>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismiss(entry.key)}
              className="grid h-7 w-7 place-items-center rounded-lg text-white/50 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </div>
      {entry.status === 'counting' && (
        <div className="h-1 w-full bg-white/10">
          <div
            className="h-full bg-brand transition-[width] duration-100 ease-linear"
            style={{ width: `${(left / UNDO_WINDOW_MS) * 100}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** Floating tray of live approval countdowns — visible on every /app page. */
export function ApprovalUndoToasts() {
  const { entries, inlineKeys } = usePendingApprovals();
  const visible = entries.filter((e) => !e.dismissed && !inlineKeys.has(e.key));
  if (!visible.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-[70] flex flex-col gap-2 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[400px]">
      {visible.map((e) => (
        <ToastCard key={e.key} entry={e} />
      ))}
    </div>
  );
}
