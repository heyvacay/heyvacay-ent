'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Bell } from '@/components/icons';
import { cn } from './ui';
import type { AppNotification } from '@/lib/types';

const TONE: Record<NonNullable<AppNotification['tone']>, string> = {
  brand: 'bg-brand',
  amber: 'bg-amber-400',
  red: 'bg-red-500',
};

/** "just now" / "5m ago" / "3h ago" / "2d ago" / "Oct 4". */
export function ago(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Topbar bell for admins: budget alerts, auto-policy changes and
 * recommendations. Unread count badge; opening an item marks it read.
 */
export function NotificationBell() {
  const { role, notifications, markNotificationsRead } = useStore();
  const [open, setOpen] = useState(false);
  if (role !== 'admin') return null;
  const unread = notifications.filter((n) => !n.read).length;
  const list = notifications.slice(0, 20);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
        className="relative grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700"
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread > 0 && (
          <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-40 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <p className="text-sm font-semibold text-slate-800">Notifications</p>
              {unread > 0 && (
                <button
                  type="button"
                  onClick={() => markNotificationsRead()}
                  className="text-xs font-semibold text-brand-dark hover:underline"
                >
                  Mark all read
                </button>
              )}
            </div>
            {list.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-400">You&apos;re all caught up.</p>
            ) : (
              <ul className="max-h-[26rem] overflow-y-auto">
                {list.map((n) => (
                  <li key={n.id} className="border-t border-slate-100 first:border-t-0">
                    <Link
                      href={n.href ?? '/app/dashboard'}
                      onClick={() => {
                        markNotificationsRead([n.id]);
                        setOpen(false);
                      }}
                      className={cn('flex gap-3 px-4 py-3 hover:bg-slate-50', !n.read && 'bg-brand/5')}
                    >
                      <span
                        className={cn(
                          'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                          n.read ? 'bg-slate-200' : TONE[n.tone ?? 'brand']
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-slate-800">{n.title}</span>
                        <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-slate-500">
                          {n.body}
                        </span>
                        <span className="mt-1 block text-[11px] text-slate-400">{ago(n.createdAt)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
