'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useStore } from '@/lib/store';
import {
  searchRestaurantsDetailed,
  streamAvailability,
  getAvailability,
  bookRestaurant,
  getRestaurantDetails,
  type Restaurant,
  type Availability,
  type ReservationResult,
  type RestaurantDetails,
} from '@/lib/restaurants';
import { saveReservation, type DiningReservation } from '@/lib/diningReservations';
import { FOOD_GENRES } from '@/lib/events';
import { Button, EmptyState, Field, Input, Select, cn } from '@/components/app/ui';
import { DiningSearchBox } from '@/components/app/DiningSearchBox';
import { shortDate, todayISO, time12h } from '@/lib/format';
import { Check, Shield, MapPin, Sparkles } from '@/components/icons';
import { HvLoader } from '@/components/HvLoader';
import {
  DiningDateInput,
  DiningTimeSelect,
  DiningWhenError,
  useDiningClock,
} from '@/components/app/DiningWhenFields';
import {
  clampDiningWhen,
  closestTime,
  defaultDiningWhen,
  diningWhenError,
  nearestTimes,
  offsetLabel,
} from '@/lib/diningTime';
import { ResultsSkeleton } from './ResultsSkeleton';

/** Result cards shown per page (more on "Show more"). */
const PAGE_SIZE = 24;
/** Extra cards beyond the visible page whose availability we fetch ahead. */
const PREFETCH_AHEAD = 12;

const to12h = time12h;

/**
 * Restaurant photo with a clean branded fallback. OpenTable's directory returns
 * some venues with no (or a dead) profile photo; rather than a broken-image
 * icon we show a gradient tile with the restaurant's initial.
 */
/**
 * Honest highlight chips derived only from the real directory fields we have
 * (rating, price band, cuisine) — not fabricated editorial. Keeps the card
 * informative within what the OpenTable partner Directory API provides.
 */
function highlightsFor(r: Restaurant): string[] {
  const out: string[] = [];
  if (r.rating >= 4.7) out.push('Top rated');
  else if (r.rating >= 4.4) out.push('Well reviewed');
  if (r.priceBand >= 4) out.push('Fine dining');
  else if (r.priceBand <= 1) out.push('Budget-friendly');
  if (r.genre && r.genre !== 'Restaurant') out.push(r.genre);
  return out.slice(0, 3);
}

function RestaurantImage({ src, name }: { src?: string; name: string }) {
  const [failed, setFailed] = useState(!src);
  const letter = name.trim()[0]?.toUpperCase() || '•';
  if (failed || !src) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-brand/35 via-brand/10 to-slate-200 dark:to-slate-800">
        <span className="font-display text-5xl font-bold text-brand-dark/60">{letter}</span>
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={name}
      onError={() => setFailed(true)}
      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
    />
  );
}

function ResultsInner() {
  const { activeUser, state, updateUser } = useStore();
  const scope = state.company.id;
  const router = useRouter();
  const params = useSearchParams();

  // Search parameters come from the URL (set on the landing page).
  const city = params.get('city') ?? '';
  const cityQuery = city.split(',')[0].trim();
  const lat = params.get('lat') ? Number(params.get('lat')) : undefined;
  const lng = params.get('lng') ? Number(params.get('lng')) : undefined;
  const genre = params.get('genre') ?? '';
  const date = params.get('date') ?? todayISO();
  const time = params.get('time') ?? '19:00';
  const party = Number(params.get('party')) || 2;
  const nameParam = params.get('name') ?? '';

  useEffect(() => {
    fetch('/api/restaurants/warm').catch(() => {});
  }, []);

  const now = useDiningClock();
  const whenErr = diningWhenError(date, time, now);

  const [results, setResults] = useState<Restaurant[] | null>(null);
  const [loading, setLoading] = useState(true);
  // The server's directory cache was still warming: more results are coming.
  const [partial, setPartial] = useState(false);
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [preselectTime, setPreselectTime] = useState<string | null>(null);
  const [detailOf, setDetailOf] = useState<Restaurant | null>(null);

  // Result-side filters.
  const [nameQuery, setNameQuery] = useState(nameParam);
  const [priceMax, setPriceMax] = useState(0); // 0 = any, else 1–4 ($–$$$$)
  const [sortBy, setSortBy] = useState<'rating' | 'price_low' | 'price_high'>('rating');

  // Run the search when the URL query changes — geo-aware so results include
  // restaurants IN and NEAR the city (suburbs / nearby towns), not just an exact
  // city-name match.
  useEffect(() => {
    if (cityQuery.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    setPartial(false);
    // Usually instant: the Dining page started this exact search when the city
    // was picked / "Find tables" was clicked. On a cold server cache we get a
    // first batch flagged partial — show it, then re-ask for the rest.
    const run = (attempt: number) => {
      searchRestaurantsDetailed(cityQuery, genre || undefined, nameParam || undefined, { lat, lng }, {
        fresh: attempt > 0,
      })
        .then((r) => {
          if (!live) return;
          setResults((prev) => (attempt > 0 && r.restaurants.length === 0 && prev ? prev : r.restaurants));
          const more = r.partial && attempt < 6;
          setPartial(more);
          if (more) timer = setTimeout(() => run(attempt + 1), 1500);
        })
        .catch(() => {
          if (live && attempt === 0) setResults([]);
        })
        .finally(() => live && setLoading(false));
    };
    run(0);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [cityQuery, genre, nameParam, lat, lng]);

  useEffect(() => {
    setNameQuery(nameParam);
  }, [nameParam]);

  // Refine: a change pushes a fresh results URL (re-runs the geo search).
  const pushSearch = useCallback(
    (extra: Record<string, string | undefined>) => {
      const base: Record<string, string | undefined> = {
        city,
        date,
        time,
        party: String(party),
        genre: genre || undefined,
        lat: lat != null ? String(lat) : undefined,
        lng: lng != null ? String(lng) : undefined,
        name: nameParam || undefined,
        ...extra,
      };
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(base)) if (v) p.set(k, v);
      router.push(`/app/restaurants/results?${p.toString()}`);
    },
    [city, date, time, party, genre, lat, lng, nameParam, router]
  );

  // ---- Availability: fetched for the visible cards (plus a few ahead) in one
  // streamed request, filled in card by card as each answer lands.
  const availQuery = `${date}|${time}|${party}`;
  const [availState, setAvailState] = useState<{ q: string; map: Record<string, Availability | null> }>(
    { q: availQuery, map: {} }
  );
  const availMap = availState.q === availQuery ? availState.map : {};
  const requestedRef = useRef<{ q: string; ids: Set<string>; aborts: (() => void)[] }>({
    q: availQuery,
    ids: new Set(),
    aborts: [],
  });
  const [limit, setLimit] = useState(PAGE_SIZE);
  useEffect(() => setLimit(PAGE_SIZE), [cityQuery, genre, nameParam]);

  // Abort in-flight availability when the search changes or we leave.
  useEffect(() => {
    const req = requestedRef.current;
    return () => {
      req.aborts.forEach((a) => a());
      req.aborts = [];
      req.ids = new Set();
    };
  }, [availQuery]);

  const shown = (() => {
    if (!results) return [];
    const q = nameQuery.trim().toLowerCase();
    const filtered = results.filter(
      (r) =>
        (!q || r.name.toLowerCase().includes(q) || (r.cuisine ?? '').toLowerCase().includes(q)) &&
        (priceMax === 0 || r.priceBand <= priceMax)
    );
    return filtered.sort((a, b) =>
      sortBy === 'rating'
        ? (b.rating ?? 0) - (a.rating ?? 0)
        : sortBy === 'price_low'
          ? a.priceBand - b.priceBand
          : b.priceBand - a.priceBand
    );
  })();

  // Browsing a city hides places known to have no tables near the time; a
  // specific-restaurant search always shows it (and says so).
  const hasTables = (r: Restaurant) =>
    nearestTimes(availMap[r.id], time, date, 1, now).length > 0;
  const bookable = nameParam ? shown : shown.filter((r) => !(r.id in availMap) || hasTables(r));
  const visible = bookable.slice(0, limit);
  const wantIds = useMemo(
    () => (whenErr ? [] : bookable.slice(0, limit + PREFETCH_AHEAD).map((r) => r.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [whenErr, limit, bookable.map((r) => r.id).join(',')]
  );
  // Visible cards still waiting on their availability answer.
  const pendingCount = visible.filter((r) => !(r.id in availMap)).length;

  useEffect(() => {
    const req = requestedRef.current;
    if (req.q !== availQuery) {
      req.q = availQuery;
      req.ids = new Set();
    }
    const need = wantIds.filter((id) => !req.ids.has(id));
    if (!need.length) return;
    need.forEach((id) => req.ids.add(id));
    const q = availQuery;
    // Visible cards first (the stream answers in completion order anyway).
    for (let i = 0; i < need.length; i += 48) {
      req.aborts.push(
        streamAvailability(need.slice(i, i + 48), { date, time, partySize: party }, (id, a) =>
          setAvailState((st) => {
            const base = st.q === q ? st.map : {};
            return { q, map: { ...base, [id]: a } };
          })
        )
      );
    }
  }, [wantIds, availQuery, date, time, party]);

  return (
    <div>
      {/* Back + context */}
      <div className="mb-4">
        <Link
          href="/app/restaurants"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-brand-dark"
        >
          ← Dining
        </Link>
        <h1 className="mt-1.5 font-display text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">
          {nameParam ? nameParam : 'Restaurants'}
          {city && <span className="font-normal text-slate-400"> · {city}</span>}
        </h1>
      </div>

      {/* Compact refine bar — change the search without leaving the results. */}
      <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-white/5 sm:p-4">
        <div className="grid gap-3 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <Field label="Where & what">
              <DiningSearchBox
                city={city}
                lat={lat}
                lng={lng}
                genre={genre}
                onCity={(label, la, ln) =>
                  pushSearch({
                    city: label,
                    lat: la != null ? String(la) : undefined,
                    lng: ln != null ? String(ln) : undefined,
                    name: undefined,
                  })
                }
                onClearCity={() => pushSearch({ city: undefined, lat: undefined, lng: undefined, name: undefined })}
                onSearchAll={() => pushSearch({ name: undefined })}
                onPickRestaurant={(r) => pushSearch({ name: r.name })}
              />
            </Field>
          </div>
          <Field label="Cuisine">
            <Select value={genre} onChange={(e) => pushSearch({ genre: e.target.value || undefined })}>
              <option value="">Any cuisine</option>
              {FOOD_GENRES.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date">
            <DiningDateInput
              value={date}
              now={now}
              invalid={!!whenErr}
              onChange={(d) => {
                if (!d) return;
                pushSearch(clampDiningWhen(d, time, now));
              }}
            />
          </Field>
          <Field label="Time">
            <DiningTimeSelect
              date={date}
              value={time}
              now={now}
              invalid={!!whenErr}
              onChange={(t) => pushSearch({ time: t })}
            />
          </Field>
          <Field label="Guests">
            <Input
              type="number"
              value={party}
              onChange={(e) => pushSearch({ party: String(Number(e.target.value) || 1) })}
            />
          </Field>
        </div>
      </div>

      {whenErr && (
        <DiningWhenError
          className="mb-5"
          message={whenErr}
          fixLabel={(() => {
            const next = defaultDiningWhen(now, time);
            return `Search ${next.date === date ? '' : shortDate(next.date) + ' at '}${to12h(next.time)} instead`;
          })()}
          onFix={() => pushSearch(defaultDiningWhen(now, time))}
        />
      )}

      {!whenErr && loading && !results?.length && <ResultsSkeleton />}

      {!whenErr && !loading && results && results.length === 0 && (
        <EmptyState title="No restaurants found" sub="Try a different city or cuisine." />
      )}

      {!whenErr && results && results.length > 0 && (
        <>
        {/* filter / sort / search bar */}
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-white/5">
          <div className="relative min-w-[12rem] flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">⌕</span>
            <input
              value={nameQuery}
              onChange={(e) => setNameQuery(e.target.value)}
              placeholder="Search by name or cuisine…"
              className="w-full rounded-lg border border-transparent bg-slate-50 py-2 pl-8 pr-3 text-sm text-slate-800 outline-none focus:border-brand focus:bg-white dark:bg-white/5 dark:text-slate-100"
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-white/10">
            {[
              { v: 0, label: 'Any $' },
              { v: 1, label: '$' },
              { v: 2, label: '$$' },
              { v: 3, label: '$$$' },
              { v: 4, label: '$$$$' },
            ].map((o) => (
              <button
                key={o.v}
                onClick={() => setPriceMax(o.v)}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-xs font-semibold transition',
                  priceMax === o.v ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-500 hover:text-slate-700'
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-medium text-slate-700 outline-none focus:border-brand dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
          >
            <option value="rating">Top rated</option>
            <option value="price_low">Price: low → high</option>
            <option value="price_high">Price: high → low</option>
          </select>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            {bookable.length} restaurant{bookable.length === 1 ? '' : 's'}{' '}
            <span className="font-normal text-slate-400">in {city}</span>
          </h3>
          {(partial || pendingCount > 0) && (
            <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-400">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-brand" />
              {partial ? 'Finding more restaurants…' : `Checking tables near ${to12h(time)}…`}
            </span>
          )}
        </div>
        {bookable.length === 0 ? (
          shown.length > 0 && pendingCount === 0 ? (
            <EmptyState
              title={`No tables near ${to12h(time)}`}
              sub="Every restaurant here is booked around that time — try another time or date."
            />
          ) : (
            <EmptyState title="No matches" sub="Loosen the filters or search a different name." />
          )
        ) : (
        <>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((r) => (
            <ResultCard
              key={r.id}
              r={r}
              date={date}
              time={time}
              now={now}
              avail={availMap[r.id]}
              loading={!(r.id in availMap)}
              onDetails={() => setDetailOf(r)}
              onReserve={(t) => {
                setPreselectTime(t ?? null);
                setSelected(r);
              }}
            />
          ))}
        </div>
        {bookable.length > visible.length && (
          <div className="mt-6 flex justify-center">
            <Button variant="outline" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
              Show more restaurants ({bookable.length - visible.length} more)
            </Button>
          </div>
        )}
        </>
        )}
        </>
      )}

      {detailOf && (
        <DetailsModal
          restaurant={detailOf}
          onReserve={() => {
            const r = detailOf;
            setDetailOf(null);
            setSelected(r);
          }}
          onClose={() => setDetailOf(null)}
        />
      )}

      {selected && (
        <BookingModal
          restaurant={selected}
          date={date}
          time={preselectTime ?? time}
          requestedTime={time}
          party={party}
          city={city}
          userId={activeUser.id}
          guestName={activeUser.name}
          guestEmail={activeUser.email}
          guestPhone={activeUser.travelProfile?.phone}
          onSaveContact={(phone) => {
            // Remember the booker's mobile the first time they enter one, so it
            // prefills next time here and anywhere else we need a contact number.
            if (phone && phone !== activeUser.travelProfile?.phone) {
              updateUser(activeUser.id, {
                travelProfile: { ...(activeUser.travelProfile ?? {}), phone },
              });
            }
          }}
          onBooked={(r) => saveReservation(scope, r)}
          onClose={() => {
            setSelected(null);
            setPreselectTime(null);
          }}
        />
      )}
    </div>
  );
}

export default function ResultsPage() {
  return (
    <Suspense fallback={<ResultsSkeleton withBar />}>
      <ResultsInner />
    </Suspense>
  );
}

function money2(n?: number): string {
  if (n == null) return '';
  return `$${n.toFixed(2).replace(/\.00$/, '')}`;
}

/**
 * A single restaurant result. Availability is fetched by the parent (one
 * streamed request for the whole visible grid) and passed in, so the card
 * renders instantly and its time chips fill in as soon as its answer lands.
 * Chips are the bookable times NEAREST the requested time (never past times),
 * with the closest one highlighted.
 */
function ResultCard({
  r,
  date,
  time,
  now,
  avail,
  loading,
  onDetails,
  onReserve,
}: {
  r: Restaurant;
  date: string;
  time: string;
  now: Date;
  avail: Availability | null | undefined;
  loading: boolean;
  onDetails: () => void;
  onReserve: (time?: string) => void;
}) {
  // Four chips fit one row on every card width.
  const slots = nearestTimes(avail, time, date, 4, now);
  const best = closestTime(slots, time);

  return (
    <div className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
      <div className="relative h-44 w-full overflow-hidden">
        <RestaurantImage src={r.image} name={r.name} />
        <span className="absolute left-3 top-3 rounded-full bg-white/95 px-2 py-0.5 text-xs font-bold text-slate-800 shadow-sm">
          ★ {r.rating}
        </span>
        <span className="absolute right-3 top-3 rounded-full bg-slate-900/70 px-2 py-0.5 text-xs font-semibold text-white">
          {'$'.repeat(r.priceBand)}
        </span>
      </div>
      <div className="flex flex-1 flex-col p-4">
        <p className="font-display text-base font-bold text-slate-900">{r.name}</p>
        <p className="text-sm text-slate-500">{r.cuisine}</p>
        <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-400">
          <MapPin className="h-3 w-3" /> {r.neighborhood}, {r.city}
        </p>
        {highlightsFor(r).length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {highlightsFor(r).map((h) => (
              <span key={h} className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                {h}
              </span>
            ))}
          </div>
        )}

        {/* availability */}
        {loading ? (
          <div className="mt-3" aria-label={`Checking tables near ${to12h(time)}`}>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-300">
              Checking tables…
            </p>
            <div className="flex gap-1.5">
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className="h-6 w-16 animate-pulse rounded-lg bg-slate-100 dark:bg-white/10" />
              ))}
            </div>
          </div>
        ) : slots.length > 0 ? (
          <div className="mt-3">
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              {best === time ? `${to12h(time)} is open` : `Nearest to ${to12h(time)}`}
              {date === todayISO() ? ' · today' : ''}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {slots.map((t) => (
                <button
                  key={t}
                  onClick={() => onReserve(t)}
                  title={offsetLabel(t, time)}
                  className={cn(
                    'rounded-lg border px-2.5 py-1 text-xs font-semibold transition',
                    t === best
                      ? 'border-brand bg-brand text-navy-deep shadow-sm hover:brightness-95'
                      : 'border-brand/40 bg-brand/5 text-brand-dark hover:bg-brand hover:text-navy'
                  )}
                >
                  {to12h(t)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="mt-3 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-600">
            No availability for {shortDate(date)} near {to12h(time)}.
          </p>
        )}

        <div className="mt-auto flex gap-2 pt-4">
          <Button size="sm" variant="outline" className="flex-1" onClick={onDetails}>
            Details &amp; menu
          </Button>
          <Button size="sm" className="flex-1" onClick={() => onReserve(best ?? undefined)} disabled={!loading && slots.length === 0}>
            Reserve
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Rich restaurant detail — pulled live from OpenTable's Consumer/Online Booking
 * API: the rating breakdown (highlights), recent diner reviews, the full menu,
 * and bookable Experiences (shown at the bottom). Everything degrades
 * gracefully: whatever doesn't load is simply hidden.
 */
function DetailsModal({
  restaurant,
  onReserve,
  onClose,
}: {
  restaurant: Restaurant;
  onReserve: () => void;
  onClose: () => void;
}) {
  const [details, setDetails] = useState<RestaurantDetails | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    getRestaurantDetails(restaurant.id)
      .then((d) => live && setDetails(d))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [restaurant.id]);

  const sum = details?.reviewSummary;
  const highlights: { label: string; value: string }[] = [];
  if (sum) {
    if (sum.food != null) highlights.push({ label: 'Food', value: sum.food.toFixed(1) });
    if (sum.service != null) highlights.push({ label: 'Service', value: sum.service.toFixed(1) });
    if (sum.ambience != null) highlights.push({ label: 'Ambience', value: sum.ambience.toFixed(1) });
    if (sum.value != null) highlights.push({ label: 'Value', value: sum.value.toFixed(1) });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        className="my-4 w-full max-w-2xl rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative h-48 w-full overflow-hidden rounded-t-2xl">
          <RestaurantImage src={restaurant.image} name={restaurant.name} />
          <button
            type="button"
            onClick={onClose}
            className="absolute right-3 top-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white hover:bg-black/80"
          >
            Close
          </button>
        </div>

        <div className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">{restaurant.name}</h2>
              <p className="text-sm text-slate-500">{restaurant.cuisine}</p>
              <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-400">
                <MapPin className="h-3 w-3" /> {restaurant.neighborhood}, {restaurant.city}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-display text-2xl font-bold text-slate-900">
                {sum?.overall?.toFixed(1) ?? restaurant.rating}
                <span className="text-amber-400">★</span>
              </p>
              {sum?.count != null && (
                <p className="text-xs text-slate-400">{sum.count} reviews</p>
              )}
            </div>
          </div>

          {sum?.recommendPct != null && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              <Check className="h-3.5 w-3.5" /> {sum.recommendPct}% of diners recommend this restaurant
            </p>
          )}

          {highlights.length > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {highlights.map((h) => (
                <div key={h.label} className="rounded-xl bg-slate-50 px-3 py-2 text-center">
                  <p className="font-display text-lg font-bold text-slate-800">{h.value}</p>
                  <p className="text-[11px] uppercase tracking-wide text-slate-400">{h.label}</p>
                </div>
              ))}
            </div>
          )}

          {loading && (
            <div className="mt-5 flex items-center gap-2 text-sm text-slate-400">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-slate-600" />
              Loading menu, reviews &amp; experiences…
            </div>
          )}

          {/* Reviews */}
          {details && details.reviews.length > 0 && (
            <section className="mt-6">
              <h3 className="mb-2 font-display text-base font-bold text-slate-900">What diners say</h3>
              <div className="space-y-3">
                {details.reviews.slice(0, 4).map((rv, i) => (
                  <div key={i} className="rounded-xl border border-slate-100 p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-slate-600">
                        {rv.nickname || 'Verified diner'}
                      </p>
                      {rv.rating != null && (
                        <p className="text-xs font-semibold text-amber-500">{rv.rating}★</p>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{rv.text}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Menu */}
          {details && details.menus.length > 0 && (
            <section className="mt-6">
              <h3 className="mb-2 font-display text-base font-bold text-slate-900">Menu</h3>
              <div className="space-y-5">
                {details.menus.map((menu, mi) => (
                  <div key={mi}>
                    <p className="text-sm font-semibold text-slate-800">{menu.name}</p>
                    {menu.description && (
                      <p className="text-xs text-slate-400">{menu.description}</p>
                    )}
                    <div className="mt-2 space-y-4">
                      {menu.groups.map((g, gi) => (
                        <div key={gi}>
                          {g.name && (
                            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
                              {g.name}
                            </p>
                          )}
                          <div className="space-y-1.5">
                            {g.items.map((it) => (
                              <div key={it.id} className="flex items-baseline justify-between gap-3">
                                <div>
                                  <span className="text-sm font-medium text-slate-700">{it.name}</span>
                                  {it.description && (
                                    <span className="block text-xs text-slate-400">{it.description}</span>
                                  )}
                                </div>
                                {it.price != null && (
                                  <span className="shrink-0 text-sm font-semibold text-slate-600">
                                    {money2(it.price)}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Experiences — at the bottom, as requested */}
          {details && details.experiences.length > 0 && (
            <section className="mt-6">
              <h3 className="mb-2 flex items-center gap-1.5 font-display text-base font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-brand-dark" /> Experiences
              </h3>
              <div className="space-y-2">
                {details.experiences.map((ex) => (
                  <div key={ex.id} className="rounded-xl border border-brand/30 bg-brand/5 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-semibold text-slate-800">{ex.name}</p>
                      {ex.price != null && (
                        <p className="shrink-0 text-sm font-semibold text-brand-dark">
                          {money2(ex.price)}
                        </p>
                      )}
                    </div>
                    {ex.description && (
                      <p className="mt-0.5 text-xs text-slate-500">{ex.description}</p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button onClick={onReserve}>Reserve a table</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function BookingModal({
  restaurant,
  date,
  time,
  requestedTime,
  party,
  city,
  userId,
  guestName,
  guestEmail,
  guestPhone,
  onSaveContact,
  onBooked,
  onClose,
}: {
  restaurant: Restaurant;
  date: string;
  /** Time to preselect (a chip the traveler clicked, else the search time). */
  time: string;
  /** The search's requested time, when it differs from `time`. */
  requestedTime?: string;
  party: number;
  city: string;
  userId: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  onSaveContact?: (phone: string) => void;
  onBooked: (r: DiningReservation) => void;
  onClose: () => void;
}) {
  const now = useDiningClock();
  const [avail, setAvail] = useState<Availability | null>(null);
  const [loading, setLoading] = useState(true);
  const [chosenTime, setChosenTime] = useState(time);
  // The search's requested time (the card chip the traveler clicked may differ).
  const searchTime = requestedTime ?? time;
  const [booking, setBooking] = useState(false);
  const [done, setDone] = useState<ReservationResult | null>(null);
  const [email, setEmail] = useState(guestEmail ?? '');
  const [phone, setPhone] = useState(guestPhone ?? '');
  const [resName, setResName] = useState(guestName);
  const [special, setSpecial] = useState('');
  const contactOk =
    resName.trim().length > 1 &&
    /\S+@\S+\.\S+/.test(email) &&
    phone.replace(/\D/g, '').length >= 10;

  // Load availability on open — normally instant, reusing what the result card
  // already fetched for the same search.
  useEffect(() => {
    let live = true;
    const args = { restaurantId: restaurant.id, date, time: searchTime, partySize: party };
    getAvailability(args)
      .then((a) => a ?? getAvailability(args))
      .then((a) => {
        if (!live) return;
        setAvail(a);
        const open = nearestTimes(a, searchTime, date, 8);
        if (!open.includes(time)) setChosenTime(closestTime(open, searchTime) ?? time);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [restaurant.id, date, time, searchTime, party]);

  const book = async () => {
    setBooking(true);
    try {
      const finalName = resName.trim() || guestName;
      const specialReq = special.trim() || undefined;
      const r = await bookRestaurant({
        restaurantId: restaurant.id,
        date,
        time: chosenTime,
        partySize: party,
        name: finalName,
        email: email.trim(),
        phone: phone.trim(),
        specialRequest: specialReq,
      });
      if (r) {
        setDone(r);
        onSaveContact?.(phone.trim());
        onBooked({
          id: `dr_${Math.random().toString(36).slice(2, 10)}`,
          userId,
          confirmation: r.confirmation,
          manageUrl: r.manageUrl,
          restaurantId: restaurant.id,
          restaurantName: restaurant.name,
          city,
          date,
          time: chosenTime,
          partySize: party,
          name: finalName,
          email: email.trim(),
          phone: phone.trim(),
          specialRequest: specialReq,
          source: r.source,
          status: 'confirmed',
          createdAt: new Date().toISOString(),
        });
      }
    } finally {
      setBooking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">{restaurant.name}</h2>
            <p className="text-xs text-slate-400">
              {shortDate(date)} · party of {party}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100">
            ✕
          </button>
        </div>

        <div className="px-5 py-4">
          {done ? (
            <div className="text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-emerald-50 text-emerald-600">
                <Check className="h-6 w-6" />
              </span>
              <p className="mt-3 font-display text-lg font-bold text-slate-900">Table booked</p>
              <p className="mt-1 text-sm text-slate-500">
                {restaurant.name} · {date} at {done.time} · party of {party}
              </p>
              <p className="mt-1 text-xs text-slate-400">Confirmation {done.confirmation}</p>
              {done.depositRequired && (
                <p className="mx-auto mt-2 max-w-xs rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-700">
                  This venue required a card on file / deposit to hold the table.
                  OpenTable manages the hold — review the cancellation policy on your
                  reservation to avoid a charge.
                </p>
              )}
              {done.source === 'opentable' ? (
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-700">
                  <Check className="h-3 w-3" /> Confirmed on OpenTable
                </p>
              ) : (
                <p className="mt-2 text-[11px] text-amber-600">
                  Held locally — not confirmed with the restaurant (OpenTable didn&apos;t accept it).
                </p>
              )}
              {done.manageUrl && (
                <a
                  href={done.manageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 block text-xs font-semibold text-brand-dark hover:underline"
                >
                  Manage reservation →
                </a>
              )}
              <Button className="mt-4" onClick={onClose}>
                Done
              </Button>
            </div>
          ) : loading ? (
            <HvLoader className="py-8" />
          ) : (
            <>
              <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-100">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" />
                <span>
                  <strong>HeyVacay is an OpenTable Premier Booking Partner.</strong> We&apos;ll make
                  sure the restaurant takes great care of you — book with confidence.
                </span>
              </div>
              {(() => {
                const times = nearestTimes(avail, searchTime, date, 8, now);
                const reqOpen = times.includes(searchTime);
                const best = closestTime(times, searchTime);
                const none = times.length === 0;
                return (
                  <>
                    {reqOpen ? (
                      <p className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-700">
                        <Check className="h-4 w-4" /> {to12h(searchTime)} is available
                      </p>
                    ) : !none ? (
                      <p className="mb-3 text-sm text-slate-500">
                        <span className="font-semibold text-slate-700">{to12h(searchTime)}</span> is booked — the
                        closest open table is <span className="font-semibold text-slate-700">{to12h(best!)}</span>{' '}
                        ({offsetLabel(best!, searchTime)}).
                      </p>
                    ) : null}

                    <div className="mb-2 flex items-center justify-between">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                        {reqOpen ? 'Pick a time' : 'Nearest available'}
                      </p>
                      <p className="text-xs text-slate-400">
                        {shortDate(date)} · {party} {party === 1 ? 'guest' : 'guests'}
                      </p>
                    </div>
                    {none ? (
                      <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-sm text-slate-400">
                        No tables near {to12h(searchTime)}. Try another time or date.
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                        {times.map((t) => {
                          const isReq = t === searchTime;
                          const isBest = !reqOpen && t === best;
                          const isSel = chosenTime === t;
                          return (
                            <button
                              key={t}
                              title={offsetLabel(t, searchTime)}
                              onClick={() => setChosenTime(t)}
                              className={cn(
                                'relative rounded-xl border px-2 py-2.5 text-sm font-semibold transition',
                                isSel
                                  ? 'border-brand bg-brand text-navy shadow-sm'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-brand/50 hover:bg-brand/5 dark:border-white/10 dark:bg-white/5 dark:text-slate-200'
                              )}
                            >
                              {to12h(t)}
                              {(isReq || isBest) && !isSel && (
                                <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-emerald-500 px-1.5 text-[10px] font-bold text-white">
                                  {isReq ? 'yours' : 'closest'}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                );
              })()}

              <div className="mt-4 space-y-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500">
                    Name on the reservation
                  </label>
                  <Input
                    value={resName}
                    onChange={(e) => setResName(e.target.value)}
                    placeholder="Full name"
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">Email</label>
                    <Input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@company.com"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">Mobile</label>
                    <Input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="(512) 555-0142"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-500">
                    Special request <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <textarea
                    value={special}
                    onChange={(e) => setSpecial(e.target.value)}
                    rows={2}
                    placeholder="Dietary needs, occasion, seating preference…"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <p className="mt-1.5 text-[11px] text-slate-400">
                The restaurant uses your email &amp; mobile to confirm the table.
              </p>

              <Button
                className="mt-4 w-full"
                onClick={book}
                disabled={
                  booking ||
                  !chosenTime ||
                  !contactOk ||
                  !nearestTimes(avail, searchTime, date, 8, now).includes(chosenTime)
                }
              >
                {booking ? 'Booking…' : `Book ${to12h(chosenTime)}`}
              </Button>
              {!contactOk && (
                <p className="mt-1 text-center text-[11px] text-slate-400">
                  Add a valid email and mobile to confirm the reservation.
                </p>
              )}
              {avail?.source && avail.source.includes('mock') && (
                <p className="mt-2 text-center text-[11px] text-slate-400">
                  Demo availability · live OpenTable data when keys are set.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
