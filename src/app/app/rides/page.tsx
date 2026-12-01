'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { cn } from '@/components/app/ui';
import { GroundSavings } from '@/components/app/GroundSavings';
import { AddressInput } from '@/components/app/rides/AddressInput';
import { RideMap } from '@/components/app/rides/RideMap';
import { money } from '@/lib/format';
import { fetchRideOptions, bookRideApi, type RidePaymentInfo } from '@/lib/rideshareBooking';
import { fetchRoute, placeLabel, reversePlace, type GeoPlace, type GeoRoute } from '@/lib/geo';
import {
  evaluateRidePolicy,
  normalizeRideAction,
  DEFAULT_RIDE_POLICY,
  RIDE_TIER_LABEL,
  RIDE_PROVIDER_LABEL,
  RIDE_TIERS,
  type RideOption,
  type RideProvider,
  type LatLng,
} from '@/lib/rideshare';
import {
  ArrowUpDown,
  Car,
  CarTaxiFront,
  Check,
  Clock,
  CreditCard,
  ExternalLink,
  Info,
  Loader2,
  Phone,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';

type ProviderFilter = 'all' | RideProvider;
type Done = {
  label: string;
  provider: RideProvider;
  pending: boolean;
  /** Booked outside policy — the traveler's manager was notified. */
  notified?: boolean;
  dispatched: boolean;
  deepLink?: string;
  fare: string;
  from: string;
  to: string;
};

const toLatLng = (p: GeoPlace | null): LatLng | null => (p ? { lat: p.lat, lng: p.lng, label: placeLabel(p) } : null);
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fareText = (o: RideOption) =>
  o.fareLow != null
    ? o.fareLow === o.fareHigh || o.fareHigh == null
      ? money(o.fareLow)
      : `${money(o.fareLow)}–${money(o.fareHigh)}`
    : '—';

export default function RidesPage() {
  const { state, activeUser, bookRide } = useStore();
  const ridePolicy = state.company.setup?.ridePolicy ?? DEFAULT_RIDE_POLICY;
  const company = state.company.name;
  const firstName = (activeUser.name ?? '').trim().split(' ')[0] || 'there';

  /* ------------------------------ route inputs ------------------------------ */
  const [pick, setPick] = useState<GeoPlace | null>(null);
  const [drop, setDrop] = useState<GeoPlace | null>(null);
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const dropRef = useRef<HTMLInputElement>(null);
  const [phone, setPhone] = useState(activeUser.travelProfile?.phone ?? '');

  const pickup = useMemo(() => toLatLng(pick), [pick]);
  const dropoff = useMemo(() => toLatLng(drop), [drop]);

  // If the browser already granted location, quietly center the map on the rider
  // (no permission prompt — that only happens when they tap "current location").
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.permissions || !navigator.geolocation) return;
    let live = true;
    navigator.permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((s) => {
        if (s.state !== 'granted') return;
        navigator.geolocation.getCurrentPosition(
          (pos) => live && setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => undefined,
          { maximumAge: 300_000, timeout: 8000 }
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const useCurrentLocation = useCallback(() => {
    setLocError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocError('Location isn’t available in this browser — type your pickup address instead.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setMe({ lat, lng });
        const place = await reversePlace(lat, lng);
        setPick({
          id: `cur:${lat.toFixed(5)},${lng.toFixed(5)}`,
          name: place?.name ?? 'Current location',
          detail: place?.detail ?? `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          lat,
          lng,
          kind: 'current',
        });
        setLocating(false);
        if (!drop) setTimeout(() => dropRef.current?.focus(), 50);
      },
      (err) => {
        setLocating(false);
        setLocError(
          err.code === err.PERMISSION_DENIED
            ? 'Location access is off for this site. Allow it in your browser settings, or type your pickup address.'
            : err.code === err.TIMEOUT
              ? 'Finding your location took too long — try again or type your pickup address.'
              : 'We couldn’t find your location — type your pickup address instead.'
        );
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 }
    );
  }, [drop]);

  const swap = () => {
    setPick(drop);
    setDrop(pick);
  };

  /* ------------------------- route + options (auto) ------------------------- */
  const [route, setRoute] = useState<GeoRoute | null>(null);
  const [routing, setRouting] = useState(false);
  const [options, setOptions] = useState<RideOption[] | null>(null);
  const [payment, setPayment] = useState<Partial<Record<RideProvider, RidePaymentInfo>>>({});
  const [pricing, setPricing] = useState(false);
  const [quotedAt, setQuotedAt] = useState<Date | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<ProviderFilter>('all');
  const [booking, setBooking] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    setRoute(null);
    setOptions(null);
    setSelected(null);
    if (!pickup || !dropoff) return;
    if (pickup.lat === dropoff.lat && pickup.lng === dropoff.lng) return;
    const ctrl = new AbortController();
    setDone(null);
    setRouting(true);
    setPricing(true);
    (async () => {
      const r = await fetchRoute(pickup, dropoff, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setRoute(r);
      setRouting(false);
      const res = await fetchRideOptions(pickup, dropoff, { route: { miles: r.miles, minutes: r.minutes } });
      if (ctrl.signal.aborted) return;
      setOptions(res.options);
      setPayment(res.payment ?? {});
      setQuotedAt(new Date());
      setPricing(false);
    })();
    return () => ctrl.abort();
  }, [pickup, dropoff]);

  const rows = useMemo(() => {
    if (!options) return [];
    return options
      .map((o) => ({ o, key: `${o.provider}:${o.classKey}`, ...evaluateRidePolicy(ridePolicy, o.tier, o.fareHigh, o.provider) }))
      .sort((a, b) => {
        const blk = Number(a.action === 'block') - Number(b.action === 'block');
        return blk || (a.o.fareLow ?? 0) - (b.o.fareLow ?? 0);
      });
  }, [options, ridePolicy]);
  const visible = rows.filter((r) => filter === 'all' || r.o.provider === filter);
  const bestKey = rows.find((r) => r.action !== 'block')?.key ?? null;
  const fastestKey = useMemo(() => {
    const ok = rows.filter((r) => r.action !== 'block' && r.o.etaMinutes != null);
    ok.sort((a, b) => (a.o.etaMinutes ?? 99) - (b.o.etaMinutes ?? 99));
    return ok[0] && ok[0].key !== bestKey ? ok[0].key : null;
  }, [rows, bestKey]);

  // Default the selection to the best allowed price, like the apps do.
  const effectiveSelected = selected && rows.some((r) => r.key === selected && r.action !== 'block') ? selected : bestKey;
  const sel = rows.find((r) => r.key === effectiveSelected) ?? null;
  const live = !!options?.some((o) => o.live);

  const arrival = (o: RideOption) => {
    if (!quotedAt || !route) return null;
    const mins = (o.etaMinutes ?? 0) + (o.tripMinutes ?? route.minutes);
    return clock(new Date(quotedAt.getTime() + mins * 60_000));
  };

  /* --------------------------------- book --------------------------------- */
  const doBook = async () => {
    if (!sel || !pickup || !dropoff || sel.action === 'block') return;
    const { o, action, reason } = sel;
    setBooking(true);
    try {
      let deepLink: string | undefined;
      let providerRef: string | undefined;
      let providerStatus: string | undefined;
      {
        // Allowed and out-of-policy rides both dispatch right away — the
        // manager is notified about out-of-policy ones, never asked to approve.
        const res = await bookRideApi({
          provider: o.provider,
          classKey: o.classKey,
          productId: o.productId,
          fareId: o.fareId,
          pickup,
          dropoff,
          passenger: { firstName, phone: phone.trim() },
        });
        if (res.booked) providerRef = res.id;
        else deepLink = res.deepLink;
        providerStatus = res.status;
      }
      bookRide({
        provider: o.provider,
        classKey: o.classKey,
        label: o.label,
        action,
        pickupLabel: pickup.label ?? 'Pickup',
        dropoffLabel: dropoff.label ?? 'Destination',
        fareLow: o.fareLow,
        fareHigh: o.fareHigh,
        policyNote: reason,
        providerRef,
        providerStatus,
        deepLink,
      });
      setDone({
        label: o.label,
        provider: o.provider,
        pending: false,
        notified: action === 'notify',
        dispatched: !!providerRef,
        deepLink,
        fare: fareText(o),
        from: pick?.name ?? 'Pickup',
        to: drop?.name ?? 'Destination',
      });
      if (deepLink) window.open(deepLink, '_blank', 'noopener');
    } finally {
      setBooking(false);
    }
  };

  const resetTrip = () => {
    setDone(null);
    setDrop(null);
    setTimeout(() => dropRef.current?.focus(), 50);
  };

  const needsPhone = !!sel && sel.action !== 'block' && !phone.trim();
  const pay = sel ? payment[sel.o.provider] : undefined;

  /* -------------------------------- render -------------------------------- */
  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">{company} · ground transport</p>
          <h1 className="mt-1 font-display text-2xl font-extrabold leading-tight text-slate-900 sm:text-3xl">
            Book a ride
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Uber &amp; Lyft side by side, on your company&apos;s policy — every ride lands on the books.
          </p>
        </div>
        <PolicyChips policy={ridePolicy} />
      </header>

      <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm lg:grid lg:h-[min(calc(100vh-13rem),820px)] lg:min-h-[620px] lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)]">
        {/* ------------------------------- map ------------------------------- */}
        <div className="relative h-[42vh] min-h-[280px] lg:order-2 lg:h-full">
          <RideMap
            className="absolute inset-0"
            pickup={pickup}
            dropoff={dropoff}
            route={route}
            fallbackCenter={me}
            pickupTitle={pick ? (pick.kind === 'current' ? 'You' : pick.name) : undefined}
            pickupBadge={sel?.o.etaMinutes != null ? `${sel.o.etaMinutes} MIN` : undefined}
            dropoffTitle={drop?.name}
            dropoffBadge={sel ? arrival(sel.o) ?? undefined : undefined}
          >
            {(routing || route) && (
              <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-md ring-1 ring-black/5 dark:ring-white/10">
                {routing || !route ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-dark" /> Finding the best route…
                  </>
                ) : (
                  <>
                    <Car className="h-3.5 w-3.5 text-brand-dark" />
                    <span className="tabular-nums">
                      {route.miles.toFixed(route.miles < 10 ? 1 : 0)} mi · {route.minutes} min
                    </span>
                    {route.source === 'estimate' && <span className="font-medium text-slate-400">· approx.</span>}
                  </>
                )}
              </div>
            )}
          </RideMap>
        </div>

        {/* ------------------------------ sheet ------------------------------ */}
        <div className="relative z-10 -mt-5 flex flex-col rounded-t-3xl bg-white border-slate-200 lg:order-1 lg:mt-0 lg:min-h-0 lg:rounded-none lg:border-r">
          <span className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-slate-200 lg:hidden" aria-hidden />

          {/* pickup → dropoff */}
          <div className="p-4 pb-3 sm:p-5 sm:pb-3">
            <p className="mb-2.5 font-display text-lg font-bold text-slate-900">
              {done ? 'Your ride' : `Where to, ${firstName}?`}
            </p>
            <div className="relative rounded-2xl bg-slate-50 p-1.5 pl-9 ring-1 ring-slate-200 dark:ring-white/10">
              {/* the little dot ─ square markers */}
              <span aria-hidden className="pointer-events-none absolute left-[15px] top-[23px] h-2.5 w-2.5 rounded-full bg-[#0b1220] ring-[3px] ring-slate-300 dark:bg-brand dark:ring-brand/25" />
              <span aria-hidden className="pointer-events-none absolute bottom-[38px] left-[19px] top-[38px] border-l-2 border-dotted border-slate-300 dark:border-white/20" />
              <span aria-hidden className="pointer-events-none absolute bottom-[23px] left-[15px] h-2.5 w-2.5 rounded-[2px] bg-[#0b1220] ring-[3px] ring-slate-300 dark:bg-brand dark:ring-brand/25" />

              <div className="pr-9">
                <AddressInput
                  label="Pickup"
                  placeholder="Pickup location"
                  value={pick}
                  onChange={(p) => {
                    setPick(p);
                    if (p) setLocError(null);
                    if (p && !drop) setTimeout(() => dropRef.current?.focus(), 50);
                  }}
                  near={me ?? (drop ? { lat: drop.lat, lng: drop.lng } : null)}
                  onUseCurrentLocation={useCurrentLocation}
                  locating={locating}
                />
              </div>
              <div className="ml-3 mr-10 h-px bg-slate-200 dark:bg-white/10" />
              <div className="pr-9">
                <AddressInput
                  label="Destination"
                  placeholder="Where to?"
                  value={drop}
                  onChange={setDrop}
                  near={pick ? { lat: pick.lat, lng: pick.lng } : me}
                  inputRef={dropRef}
                />
              </div>

              <button
                type="button"
                onClick={swap}
                disabled={!pick && !drop}
                className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-500 shadow-sm ring-1 ring-slate-200 transition hover:text-slate-900 disabled:opacity-40 dark:ring-white/10"
                aria-label="Swap pickup and destination"
                title="Swap"
              >
                <ArrowUpDown className="h-4 w-4" />
              </button>
            </div>
            {locError && (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-600">
                <Info className="mt-px h-3.5 w-3.5 shrink-0" /> {locError}
              </p>
            )}
          </div>

          {/* body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-5">
            {done ? (
              <Confirmation done={done} company={company} pay={payment[done.provider]} onAnother={resetTrip} />
            ) : !pickup || !dropoff ? (
              <EmptyHints hasPickup={!!pickup} />
            ) : pricing ? (
              <div className="space-y-2.5 pt-1" aria-busy>
                <p className="text-xs font-medium text-slate-400">Pricing Uber &amp; Lyft for your route…</p>
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex animate-pulse items-center gap-3 rounded-2xl border border-slate-100 p-3">
                    <span className="h-12 w-12 rounded-xl bg-slate-100" />
                    <span className="flex-1 space-y-2">
                      <span className="block h-3 w-1/3 rounded bg-slate-100" />
                      <span className="block h-2.5 w-1/2 rounded bg-slate-100" />
                    </span>
                    <span className="h-4 w-14 rounded bg-slate-100" />
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-400">No rides are available for this route right now.</p>
            ) : (
              <>
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-full bg-slate-100 p-0.5 text-xs font-semibold" role="tablist" aria-label="Provider">
                    {(['all', 'uber', 'lyft'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        role="tab"
                        aria-selected={filter === f}
                        onClick={() => setFilter(f)}
                        className={cn(
                          'rounded-full px-3 py-1 transition',
                          filter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                        )}
                      >
                        {f === 'all' ? 'All' : RIDE_PROVIDER_LABEL[f]}
                      </button>
                    ))}
                  </div>
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-1 text-[11px] font-semibold',
                      live ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                    )}
                    title={live ? 'Upfront fares from the provider' : 'Modeled on your route’s distance and drive time — the app shows the exact fare'}
                  >
                    {live ? 'Live fares' : 'Estimated fares'}
                  </span>
                </div>

                <ul className="space-y-2" role="radiogroup" aria-label="Ride options">
                  {visible.map(({ o, key, action, reason }) => {
                    const blocked = action === 'block';
                    const isSel = key === effectiveSelected;
                    const Icon = o.provider === 'uber' ? Car : CarTaxiFront;
                    const arrive = arrival(o);
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={isSel}
                          disabled={blocked}
                          onClick={() => setSelected(key)}
                          className={cn(
                            'flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition',
                            blocked
                              ? 'cursor-not-allowed border-slate-100 opacity-55'
                              : isSel
                                ? 'border-transparent bg-slate-50 ring-2 ring-[#0b1220] dark:ring-brand'
                                : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                          )}
                        >
                          <span
                            className={cn(
                              'grid h-12 w-12 shrink-0 place-items-center rounded-xl text-white shadow-sm',
                              o.provider === 'uber' ? 'bg-black ring-1 ring-white/10' : 'bg-[#FF00BF]'
                            )}
                          >
                            <Icon className="h-6 w-6" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="text-[15px] font-bold text-slate-900">{o.label}</span>
                              <span className="inline-flex items-center gap-0.5 text-xs font-medium text-slate-400">
                                <User className="h-3 w-3" />
                                {o.seats}
                              </span>
                              {key === bestKey && (
                                <span className="inline-flex items-center gap-0.5 rounded-md bg-brand/15 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-brand-dark">
                                  <Sparkles className="h-2.5 w-2.5" /> Best price
                                </span>
                              )}
                              {key === fastestKey && (
                                <span className="rounded-md bg-sky-50 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-sky-600">
                                  Fastest
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-slate-500">
                              {[
                                !o.label.toLowerCase().includes(o.provider) ? RIDE_PROVIDER_LABEL[o.provider] : null,
                                arrive ?? RIDE_TIER_LABEL[o.tier],
                                o.etaMinutes != null ? `${o.etaMinutes} min away` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                            {action !== 'allow' && reason && (
                              <span className={cn('mt-1 block text-[11px] font-semibold', blocked ? 'text-red-600' : 'text-amber-600')}>
                                {blocked ? reason : `Outside policy · ${reason.replace(/\s*—\s*your manager will be notified\.?$/i, '')} · manager notified`}
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block font-display text-base font-extrabold tabular-nums text-slate-900">
                              {fareText(o)}
                            </span>
                            {blocked && <span className="text-[11px] font-semibold text-red-600">Not allowed</span>}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {route && (
                  <div className="pt-5">
                    <GroundSavings days={1} ridesPerDay={2} />
                  </div>
                )}
              </>
            )}
          </div>

          {/* request bar */}
          {!done && sel && !pricing && (
            <div className="sticky bottom-0 border-t border-slate-200 bg-white p-4 sm:p-5 lg:static">
              <div className="mb-3 grid grid-cols-[1fr_auto] items-center gap-2">
                <label className="flex min-w-0 items-center gap-2 rounded-xl bg-slate-50 px-3 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-brand/40 dark:ring-white/10">
                  <Phone className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="sr-only">Passenger mobile for the driver</span>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Mobile for the driver"
                    inputMode="tel"
                    autoComplete="tel"
                    className="h-10 w-full min-w-0 border-0 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!bg-transparent"
                  />
                </label>
                <span
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 dark:ring-white/10"
                  title={pay ? `${pay.method} · ${pay.account}` : undefined}
                >
                  <CreditCard className="h-4 w-4 text-slate-400" />
                  {sel.o.provider === 'uber' ? 'Uber Pay' : 'Lyft Business'}
                </span>
              </div>

              <button
                type="button"
                onClick={doBook}
                disabled={booking || needsPhone}
                className={cn(
                  'flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[15px] font-bold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50',
                  'bg-[#0b1220] text-white hover:bg-black dark:bg-brand dark:text-navy-deep dark:hover:brightness-95'
                )}
              >
                {booking ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Requesting…
                  </>
                ) : (
                  `Request ${sel.o.label} · ${fareText(sel.o)}`
                )}
              </button>
              {sel.action === 'notify' && !needsPhone && (
                <p className="mt-2 flex items-start justify-center gap-1.5 text-center text-[11px] font-semibold leading-snug text-amber-700">
                  <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" />
                  This ride is outside your company’s ride policy. It books right away — your manager will be notified.
                </p>
              )}
              <p className="mt-2 text-center text-[11px] leading-snug text-slate-400">
                {needsPhone ? 'Add a mobile number so the driver can reach you.' : paymentNote(sel.o.provider, company, pay)}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ================================ pieces ================================ */

function paymentNote(provider: RideProvider, company: string, pay?: RidePaymentInfo): string {
  if (provider === 'uber') {
    return pay?.connected
      ? `Charged to ${company}’s Uber for Business account via Uber Pay — no card needed.`
      : `Rides bill through Uber Pay on ${company}’s Uber for Business account once it’s connected. Until then we open the Uber app to finish.`;
  }
  return pay?.connected
    ? `Charged to ${company}’s Lyft Business account — no card needed.`
    : `Lyft rides bill to ${company}’s Lyft Business account once it’s connected. Until then we open the Lyft app to finish.`;
}

function PolicyChips({ policy }: { policy: typeof DEFAULT_RIDE_POLICY }) {
  const tone = { allow: 'text-emerald-600', notify: 'text-amber-600', block: 'text-red-600' } as const;
  const word = { allow: 'OK', notify: 'Manager notified', block: 'Off' } as const;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
      <span className="inline-flex items-center gap-1 text-slate-400">
        <ShieldCheck className="h-3.5 w-3.5" /> Your policy
      </span>
      {RIDE_TIERS.map((t) => {
        const a = normalizeRideAction(policy.tierActions?.[t]);
        return (
          <span key={t} className="rounded-full bg-white px-2 py-0.5 text-slate-600 ring-1 ring-slate-200 dark:ring-white/10">
            {RIDE_TIER_LABEL[t]} <span className={tone[a]}>{word[a]}</span>
          </span>
        );
      })}
      {policy.maxFare != null && (
        <span className="rounded-full bg-white px-2 py-0.5 text-slate-600 ring-1 ring-slate-200 dark:ring-white/10">
          Cap {money(policy.maxFare)}
        </span>
      )}
    </div>
  );
}

function EmptyHints({ hasPickup }: { hasPickup: boolean }) {
  const items = [
    { Icon: Clock, t: hasPickup ? 'Now, where to?' : 'Start with your pickup', d: hasPickup ? 'Type an address, venue or airport code.' : 'Use your current location or type any street address.' },
    { Icon: ShieldCheck, t: 'On policy, automatically', d: 'No waiting on approvals. Rides outside your company’s policy still book — your manager is just notified.' },
    { Icon: CreditCard, t: 'No card at checkout', d: 'Rides bill to your company’s Uber for Business (Uber Pay) or Lyft Business account.' },
  ];
  return (
    <ul className="space-y-1 pt-1">
      {items.map(({ Icon, t, d }) => (
        <li key={t} className="flex items-start gap-3 rounded-xl p-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand/10 text-brand-dark">
            <Icon className="h-4 w-4" />
          </span>
          <span>
            <span className="block text-sm font-semibold text-slate-800">{t}</span>
            <span className="block text-xs text-slate-400">{d}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Confirmation({
  done,
  company,
  pay,
  onAnother,
}: {
  done: Done;
  company: string;
  pay?: RidePaymentInfo;
  onAnother: () => void;
}) {
  const app = RIDE_PROVIDER_LABEL[done.provider];
  const title = done.pending
    ? 'Sent for approval'
    : done.dispatched
      ? `${done.label} requested`
      : `Finish in the ${app} app`;
  const body = done.pending
    ? 'Your manager needs to approve this ride before it’s dispatched. You’ll find it under My trips.'
    : done.dispatched
      ? `We’re matching you with a driver — track it in the ${app} app. The trip is on your company’s books.`
      : `${app} booking isn’t connected for ${company} yet, so we logged the trip and opened the ${app} app with your route filled in.`;
  return (
    <div className="pt-1">
      <div className="flex items-start gap-3 rounded-2xl bg-emerald-50 p-4">
        <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full text-white', done.pending ? 'bg-amber-500' : 'bg-emerald-600')}>
          {done.pending ? <Clock className="h-5 w-5" /> : <Check className="h-5 w-5" />}
        </span>
        <div className="min-w-0">
          <p className="font-display text-base font-bold text-slate-900">{title}</p>
          <p className="mt-0.5 text-sm text-slate-600">{body}</p>
        </div>
      </div>
      {done.notified && (
        <p className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800">
          <ShieldCheck className="mt-px h-4 w-4 shrink-0" />
          This ride was outside your company’s ride policy, so your manager has been notified.
        </p>
      )}

      <dl className="mt-3 rounded-2xl border border-slate-200 text-sm">
        <div className="flex justify-between gap-3 px-4 py-2.5">
          <dt className="text-slate-400">Ride</dt>
          <dd className="font-semibold text-slate-900">
            {done.label} · {app}
          </dd>
        </div>
        <div className="flex justify-between gap-3 border-t border-slate-100 px-4 py-2.5">
          <dt className="shrink-0 text-slate-400">Route</dt>
          <dd className="truncate text-right font-medium text-slate-800">
            {done.from} → {done.to}
          </dd>
        </div>
        <div className="flex justify-between gap-3 border-t border-slate-100 px-4 py-2.5">
          <dt className="text-slate-400">Fare</dt>
          <dd className="font-semibold tabular-nums text-slate-900">{done.fare}</dd>
        </div>
        <div className="flex items-start justify-between gap-3 border-t border-slate-100 px-4 py-2.5">
          <dt className="shrink-0 text-slate-400">Payment</dt>
          <dd className="text-right text-slate-700">
            <span className="font-semibold">{done.provider === 'uber' ? 'Uber Pay · Uber for Business' : 'Lyft Business'}</span>
            <span className="block text-xs text-slate-400">
              {pay?.connected
                ? `Billed to ${company} — nothing charged to you.`
                : done.pending
                  ? 'Nothing is charged until the ride is approved and dispatched.'
                  : `Account not connected yet — paid in the ${app} app.`}
            </span>
          </dd>
        </div>
      </dl>

      <div className="mt-4 grid grid-cols-2 gap-2">
        {done.deepLink && (
          <a
            href={done.deepLink}
            target="_blank"
            rel="noopener noreferrer"
            className="col-span-2 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0b1220] text-sm font-bold text-white hover:bg-black dark:bg-brand dark:text-navy-deep"
          >
            Open {app} <ExternalLink className="h-4 w-4" />
          </a>
        )}
        <button
          type="button"
          onClick={onAnother}
          className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          Book another ride
        </button>
        <Link
          href="/app/trips"
          className="inline-flex h-11 items-center justify-center rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50"
        >
          My trips
        </Link>
      </div>
    </div>
  );
}
