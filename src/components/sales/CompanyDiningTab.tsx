'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Input, cn } from '@/components/app/ui';
import { fetchCompanyReservations, type DiningReservation } from '@/lib/diningReservations';
import { fetchEvents, fetchWorkspace } from '@/lib/workspaceSync';
import { eventDinners, type TravelEvent } from '@/lib/events';
import { shortDate, time12h, todayISO } from '@/lib/format';
import { Calendar, Users, Utensils } from '@/components/icons';

/** One row in Nova's view: an individual OpenTable booking or a booked event group dinner. */
interface Row {
  id: string;
  date: string;
  time: string;
  restaurant: string;
  city?: string;
  guest: string;
  guestEmail?: string;
  party: number;
  confirmation: string;
  status: 'confirmed' | 'cancelled';
  kind: 'individual' | 'event';
  eventName?: string;
  manageUrl?: string;
  specialRequest?: string;
  bookedAt?: string;
}

type Filter = 'upcoming' | 'past' | 'all';

/**
 * Nova → company → OpenTable. Every restaurant reservation the company's
 * travelers made through HeyVacay (individual bookings on the Dining page, plus
 * group dinners booked for events), read from the company's shared workspace.
 */
export function CompanyDiningTab({ companyId, companyName }: { companyId: string; companyName: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [filter, setFilter] = useState<Filter>('upcoming');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    const [reservations, events, workspace] = await Promise.all([
      fetchCompanyReservations(companyId),
      fetchEvents<TravelEvent>(companyId),
      fetchWorkspace(companyId),
    ]);
    if (reservations === null) {
      setError(true);
      setLoading(false);
      return;
    }
    const nameOf = (userId: string) =>
      workspace?.state.users.find((u) => u.id === userId)?.name;
    const emailOf = (userId: string) =>
      workspace?.state.users.find((u) => u.id === userId)?.email;

    const individual: Row[] = reservations.map((r: DiningReservation) => ({
      id: r.id,
      date: r.date,
      time: r.time,
      restaurant: r.restaurantName,
      city: r.city,
      guest: r.name || nameOf(r.userId) || 'Traveler',
      guestEmail: r.email || emailOf(r.userId),
      party: r.partySize,
      confirmation: r.confirmation,
      status: r.status,
      kind: 'individual',
      manageUrl: r.manageUrl,
      specialRequest: r.specialRequest,
      bookedAt: r.createdAt,
    }));

    const groupDinners: Row[] = (events ?? []).flatMap((e) =>
      eventDinners(e)
        .filter((d) => d.reservation)
        .map((d) => {
          const res = d.reservation!;
          return {
            id: `${e.id}:${d.id}`,
            date: res.date,
            time: res.time,
            restaurant: res.restaurantName,
            city: e.city,
            guest: nameOf(d.hostId) || 'Event host',
            guestEmail: emailOf(d.hostId),
            party: res.partySize,
            confirmation: res.confirmation,
            status: 'confirmed' as const,
            kind: 'event' as const,
            eventName: e.name,
          };
        })
    );

    setRows([...individual, ...groupDinners]);
    setUpdatedAt(new Date());
    setLoading(false);
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const today = todayISO();
  const stats = useMemo(() => {
    const all = rows ?? [];
    const live = all.filter((r) => r.status === 'confirmed');
    return {
      total: live.length,
      upcoming: live.filter((r) => r.date >= today).length,
      covers: live.reduce((s, r) => s + (r.party || 0), 0),
      cancelled: all.length - live.length,
    };
  }, [rows, today]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (rows ?? [])
      .filter((r) =>
        filter === 'all' ? true : filter === 'upcoming' ? r.date >= today : r.date < today
      )
      .filter(
        (r) =>
          !needle ||
          [r.restaurant, r.city, r.guest, r.guestEmail, r.confirmation, r.eventName]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(needle))
      )
      .sort((a, b) => {
        const ka = `${a.date}T${a.time}`;
        const kb = `${b.date}T${b.time}`;
        // Upcoming: soonest first. Past / all: most recent first.
        return filter === 'upcoming' ? (ka < kb ? -1 : 1) : ka < kb ? 1 : -1;
      });
  }, [rows, filter, q, today]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {[
          { label: 'Reservations', value: stats.total },
          { label: 'Upcoming', value: stats.upcoming },
          { label: 'Covers', value: stats.covers },
          { label: 'Cancelled', value: stats.cancelled },
        ].map((s) => (
          <Card key={s.label} className="py-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{s.label}</p>
            <p className="mt-1 font-display text-2xl font-bold text-slate-900">
              {rows === null ? '—' : s.value}
            </p>
          </Card>
        ))}
      </div>

      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
          <div className="flex items-center gap-2">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand/10 text-brand-dark">
              <Utensils className="h-4 w-4" />
            </span>
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">OpenTable bookings</h3>
              <p className="text-xs text-slate-400">
                {companyName} · individual reservations and event group dinners
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
              {(['upcoming', 'past', 'all'] as Filter[]).map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-semibold capitalize transition-colors',
                    filter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                  )}
                >
                  {f}
                </button>
              ))}
            </div>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search restaurant, guest, confirmation…"
              className="w-56 py-1.5"
            />
            <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </Button>
          </div>
        </div>

        {rows === null && !error ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-400">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-brand" />
            Loading reservations…
          </div>
        ) : error ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Couldn&apos;t reach {companyName}&apos;s workspace.{' '}
            <button onClick={() => void load()} className="font-semibold text-brand-dark hover:underline">
              Try again
            </button>
          </div>
        ) : shown.length === 0 ? (
          <div className="p-10 text-center">
            <p className="font-semibold text-slate-700">
              {rows && rows.length > 0
                ? `No ${filter === 'all' ? '' : filter + ' '}reservations match.`
                : 'No OpenTable bookings yet'}
            </p>
            <p className="mt-1 text-sm text-slate-400">
              {rows && rows.length > 0
                ? 'Try another filter or search.'
                : `Reservations ${companyName} travelers make on the Dining page or for event dinners show up here.`}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2.5">When</th>
                  <th className="px-3 py-2.5">Restaurant</th>
                  <th className="px-3 py-2.5">Guest</th>
                  <th className="px-3 py-2.5">Confirmation</th>
                  <th className="px-3 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map((r) => (
                  <tr key={r.id} className={cn('align-top', r.status === 'cancelled' && 'opacity-60')}>
                    <td className="whitespace-nowrap px-3 py-3">
                      <p className="font-medium text-slate-800">{shortDate(r.date)}</p>
                      <p className="text-xs text-slate-400">{time12h(r.time)}</p>
                      <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-500">
                        <Users className="h-3 w-3 text-slate-400" /> {r.party} {r.party === 1 ? 'guest' : 'guests'}
                      </p>
                    </td>
                    <td className="px-3 py-3">
                      <p className="min-w-[9rem] font-medium text-slate-800">{r.restaurant}</p>
                      <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                        {r.city && <span>{r.city}</span>}
                        {r.kind === 'event' ? (
                          <Badge color="brand">
                            <Calendar className="h-3 w-3" /> Event · {r.eventName}
                          </Badge>
                        ) : (
                          <Badge color="slate">Individual</Badge>
                        )}
                      </p>
                      {r.specialRequest && (
                        <p className="mt-1 text-xs italic text-slate-500">“{r.specialRequest}”</p>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <p className="text-slate-800">{r.guest}</p>
                      {r.guestEmail && <p className="text-xs text-slate-400">{r.guestEmail}</p>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <p className="font-mono text-xs text-slate-600">{r.confirmation || '—'}</p>
                      {r.manageUrl && (
                        <a
                          href={r.manageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-semibold text-brand-dark hover:underline"
                        >
                          Manage ↗
                        </a>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <Badge color={r.status === 'confirmed' ? 'green' : 'slate'}>
                        {r.status === 'confirmed' ? 'Confirmed' : 'Cancelled'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {updatedAt && (
          <p className="border-t border-slate-100 px-3 py-2.5 text-[11px] text-slate-400">
            Updated {updatedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} ·
            Reservations sync from travelers&apos; devices when they book or open Dining.
          </p>
        )}
      </Card>
    </div>
  );
}
