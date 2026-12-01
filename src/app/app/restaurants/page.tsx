'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useStore } from '@/lib/store';
import { prefetchRestaurantSearch, type Restaurant } from '@/lib/restaurants';
import { DiningCancelModal } from '@/components/app/DiningCancelModal';
import {
  listReservations,
  setReservationStatus,
  syncReservations,
  type DiningReservation,
} from '@/lib/diningReservations';
import { FOOD_GENRES } from '@/lib/events';
import { Button, Field, Input, Select, PageHeader, cn } from '@/components/app/ui';
import { DiningSearchBox } from '@/components/app/DiningSearchBox';
import { shortDate, time12h } from '@/lib/format';
import {
  DiningDateInput,
  DiningTimeSelect,
  DiningWhenError,
  useDiningClock,
} from '@/components/app/DiningWhenFields';
import { clampDiningWhen, defaultDiningWhen, diningWhenError } from '@/lib/diningTime';
import { Sparkles, Calendar } from '@/components/icons';

/**
 * Dining landing — one smart search box (city → restaurant), plus the traveler's
 * reservations. Running a search navigates to the dedicated results page so the
 * grid + filters get the whole screen and this page stays clean.
 */
export default function RestaurantsPage() {
  const { activeUser, state } = useStore();
  const router = useRouter();
  const scope = state.company.id;

  // Warm the OpenTable directory cache so the first search is fast, and load
  // the results route's code now so "Find tables" switches screens instantly.
  useEffect(() => {
    fetch('/api/restaurants/warm').catch(() => {});
    router.prefetch('/app/restaurants/results');
  }, [router]);

  const [reservations, setReservations] = useState<DiningReservation[]>([]);
  const refreshReservations = () => setReservations(listReservations(scope, activeUser.id));
  useEffect(() => {
    refreshReservations();
    // Pull reservations made on other devices (and upload any made here offline).
    void syncReservations(scope);
    const on = () => refreshReservations();
    window.addEventListener('hv-dining-change', on);
    return () => window.removeEventListener('hv-dining-change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, activeUser.id]);

  // Cancelling opens a guided flow: OpenTable's API first, OpenTable's own
  // manage page if the API can't cancel it. Only marked cancelled once done.
  const [cancelling, setCancelling] = useState<DiningReservation | null>(null);
  const markCancelled = (r: DiningReservation) => {
    setReservationStatus(scope, r.id, 'cancelled');
    refreshReservations();
  };

  const [city, setCity] = useState('');
  const [lat, setLat] = useState<number | undefined>();
  const [lng, setLng] = useState<number | undefined>();
  const [genre, setGenre] = useState('');
  const now = useDiningClock();
  // Default to tonight at 7 — or the next open slot if that's passed, or
  // tomorrow once today is over.
  const [when, setWhen] = useState(() => defaultDiningWhen());
  const { date, time } = when;
  const whenErr = diningWhenError(date, time, now);
  const [party, setParty] = useState(2);
  const [navigating, startNav] = useTransition();
  const cityQuery = city.split(',')[0].trim();

  // Start the directory search as soon as there's a city — by the time the
  // traveler clicks "Find tables" the results page usually has it already.
  useEffect(() => {
    prefetchRestaurantSearch(cityQuery, genre || undefined, undefined, { lat, lng });
  }, [cityQuery, genre, lat, lng]);

  const buildUrl = (extra?: Record<string, string>) => {
    const p = new URLSearchParams({
      city,
      date,
      time,
      party: String(party),
    });
    if (lat != null) p.set('lat', String(lat));
    if (lng != null) p.set('lng', String(lng));
    if (genre) p.set('genre', genre);
    for (const [k, v] of Object.entries(extra || {})) p.set(k, v);
    return `/app/restaurants/results?${p.toString()}`;
  };

  const goSearch = () => {
    if (city.trim().length < 2 || whenErr) return;
    prefetchRestaurantSearch(cityQuery, genre || undefined, undefined, { lat, lng });
    startNav(() => router.push(buildUrl()));
  };
  const goRestaurant = (r: Restaurant) => {
    if (whenErr) return;
    prefetchRestaurantSearch(cityQuery, genre || undefined, r.name, { lat, lng });
    startNav(() => router.push(buildUrl({ name: r.name, rid: r.id })));
  };

  return (
    <div>
      <PageHeader
        title="Dining"
        subtitle="Book restaurants for your trip — in and around the city, all in one place."
      />

      <div className="mb-6 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/5">
        <div className="border-b border-slate-100 bg-gradient-to-r from-brand/15 via-brand/5 to-transparent px-5 py-5 dark:border-white/10 sm:px-7 sm:py-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-brand/15 px-3 py-1 text-xs font-bold uppercase tracking-wide text-brand-dark">
            <Sparkles className="h-3.5 w-3.5" /> Dining
          </span>
          <h2 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">
            Find a table
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Search a city, then a specific restaurant — we&apos;ll show tables in and near it.
          </p>
        </div>
        <div className="px-5 pb-5 pt-5 sm:px-7 sm:pb-6">
          <div className="grid gap-3 lg:grid-cols-6">
            <div className="lg:col-span-3">
              <Field label="Where & what">
                <DiningSearchBox
                  city={city}
                  lat={lat}
                  lng={lng}
                  genre={genre}
                  onCity={(label, la, ln) => {
                    setCity(label);
                    setLat(la);
                    setLng(ln);
                  }}
                  onClearCity={() => {
                    setCity('');
                    setLat(undefined);
                    setLng(undefined);
                  }}
                  onSearchAll={goSearch}
                  onPickRestaurant={goRestaurant}
                />
              </Field>
            </div>
            <Field label="Date">
              <DiningDateInput
                value={date}
                now={now}
                invalid={!!whenErr}
                onChange={(d) => d && setWhen(clampDiningWhen(d, time, now))}
              />
            </Field>
            <Field label="Time">
              <DiningTimeSelect
                date={date}
                value={time}
                now={now}
                invalid={!!whenErr}
                onChange={(t) => setWhen({ date, time: t })}
              />
            </Field>
            <Field label="Guests">
              <Input type="number" value={party} onChange={(e) => setParty(Number(e.target.value) || 1)} />
            </Field>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field label="Cuisine (optional)">
              <Select value={genre} onChange={(e) => setGenre(e.target.value)}>
                <option value="">Any cuisine</option>
                {FOOD_GENRES.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              className="min-w-[9.5rem] sm:mb-0.5"
              onClick={goSearch}
              disabled={city.trim().length < 2 || !!whenErr || navigating}
            >
              {navigating ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-navy-deep/30 border-t-navy-deep" />
                  Finding tables…
                </>
              ) : (
                'Find tables'
              )}
            </Button>
          </div>
          <DiningWhenError
            className="mt-3"
            message={whenErr}
            fixLabel={(() => {
              const next = defaultDiningWhen(now, time);
              return `Use ${next.date === date ? '' : shortDate(next.date) + ', '}${time12h(next.time)}`;
            })()}
            onFix={() => setWhen(defaultDiningWhen(now, time))}
          />
        </div>
      </div>

      {reservations.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-white/5 sm:p-5">
          <h3 className="mb-3 font-display text-lg font-bold text-slate-900 dark:text-white">
            My reservations
          </h3>
          <div className="space-y-2.5">
            {reservations.map((r) => (
              <div
                key={r.id}
                className={cn(
                  'flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between',
                  r.status === 'cancelled'
                    ? 'border-slate-200 bg-slate-50 opacity-70 dark:border-white/10 dark:bg-white/5'
                    : 'border-slate-200 dark:border-white/10'
                )}
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                    <span className="truncate">{r.restaurantName}</span>
                    {r.status === 'cancelled' ? (
                      <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                        Cancelled
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                        Confirmed
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5" /> {shortDate(r.date)} · {time12h(r.time)}
                    </span>
                    <span>Party of {r.partySize}</span>
                    {r.name && <span>Under {r.name}</span>}
                    <span className="text-slate-400">Conf. {r.confirmation}</span>
                  </p>
                  {r.specialRequest && (
                    <p className="mt-1 text-xs italic text-slate-500">“{r.specialRequest}”</p>
                  )}
                </div>
                {r.status !== 'cancelled' && (
                  <div className="flex shrink-0 items-center gap-2">
                    {r.manageUrl && (
                      <a
                        href={r.manageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-lg px-3 py-1.5 text-xs font-semibold text-brand-dark hover:underline"
                      >
                        Manage →
                      </a>
                    )}
                    <button
                      onClick={() => setCancelling(r)}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-red-600 ring-1 ring-red-200 hover:bg-red-50 dark:bg-transparent"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {cancelling && (
        <DiningCancelModal
          reservation={cancelling}
          onClose={() => setCancelling(null)}
          onCancelled={() => markCancelled(cancelling)}
        />
      )}
    </div>
  );
}
