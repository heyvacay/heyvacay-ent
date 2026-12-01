'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { House, MapPin, Phone, Plane, PlaneLanding, PlaneTakeoff, Search, X } from 'lucide-react';
import { useStore } from '@/lib/store';
import { Card, PageHeader, cn } from '@/components/app/ui';
import { dateRange } from '@/lib/format';
import {
  buildTravelers,
  clockIn,
  currentBooking,
  liveMapSource,
  positionOf,
  stateAt,
  stateRank,
  statusText,
  timeText,
  type Traveler,
  type TravelerState,
} from '@/lib/liveMap';
import { LiveMapView, type LiveMapHandle, type MapPerson } from '@/components/app/livemap/LiveMapView';
import { TimeSlider } from '@/components/app/livemap/TimeSlider';

const H = 3_600_000;

/* A coarse wall clock (15 s) shared by the page; 0 during server render. */
const TICK = 15_000;
const subscribeClock = (cb: () => void) => {
  const id = setInterval(cb, TICK);
  return () => clearInterval(id);
};
const clockSnapshot = () => Math.floor(Date.now() / TICK) * TICK;
const serverClock = () => 0;

const AVATAR_TONES = [
  'bg-orange-500',
  'bg-sky-500',
  'bg-violet-500',
  'bg-emerald-500',
  'bg-rose-500',
  'bg-amber-500',
  'bg-teal-500',
  'bg-indigo-500',
];
function toneFor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

function StatusIcon({ s, className }: { s: TravelerState; className?: string }) {
  if (s.kind === 'air') return <Plane className={className} />;
  if (s.kind === 'ground') {
    if (s.mode === 'landed') return <PlaneLanding className={className} />;
    if (s.mode === 'before' && s.next?.kind === 'flight') return <PlaneTakeoff className={className} />;
    if (s.mode === 'home') return <House className={className} />;
  }
  return <MapPin className={className} />;
}

function telHref(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  return `tel:${digits.length === 10 && !digits.startsWith('+') ? `+1${digits}` : digits}`;
}

function CallButton({ tr, size = 'sm' }: { tr: Traveler; size?: 'sm' | 'md' }) {
  const cls = size === 'md' ? 'h-9 gap-1.5 px-3 text-xs font-semibold' : 'h-8 w-8 justify-center';
  if (!tr.phone) {
    return (
      <span
        aria-disabled
        title="No phone number on file"
        className={cn('inline-flex shrink-0 cursor-not-allowed items-center rounded-full bg-slate-100 text-slate-300', cls)}
      >
        <Phone className="h-3.5 w-3.5" />
        {size === 'md' && 'No phone on file'}
      </span>
    );
  }
  return (
    <a
      href={telHref(tr.phone)}
      onClick={(e) => e.stopPropagation()}
      title={`Call ${tr.name} · ${tr.phone}`}
      aria-label={`Call ${tr.name}`}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full bg-emerald-50 text-emerald-700 transition-colors hover:bg-emerald-100 dark:hover:bg-emerald-500/25',
        cls
      )}
    >
      <Phone className="h-3.5 w-3.5" />
      {size === 'md' && `Call ${tr.phone}`}
    </a>
  );
}

function fmtDur(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

export default function TravelerMapPage() {
  const { state } = useStore();
  const now = useSyncExternalStore(subscribeClock, clockSnapshot, serverClock);
  const [scrub, setScrub] = useState<number | null>(null);
  const t = scrub != null && now ? Math.max(now - 24 * H, Math.min(now + 24 * H, scrub)) : now;

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const mapRef = useRef<LiveMapHandle>(null);

  // The travel window is anchored to the hour so it doesn't rebuild every tick.
  const hour = Math.floor(now / H) * H;
  const { company, bookings, users } = state;
  const travelers = useMemo(() => {
    if (!hour) return [];
    const src = liveMapSource({ company, bookings, users });
    return buildTravelers(src.bookings, src.users, hour - 25 * H, hour + 26 * H);
  }, [company, bookings, users, hour]);

  const rows = useMemo(
    () =>
      travelers
        .map((tr) => ({ tr, s: stateAt(tr, t) }))
        .sort((a, b) => stateRank(a.s) - stateRank(b.s) || a.tr.name.localeCompare(b.tr.name)),
    [travelers, t]
  );
  const byId = useMemo(() => new Map(rows.map((r) => [r.tr.id, r])), [rows]);

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!q) return rows;
    return rows.filter(({ tr, s }) => {
      const hay = [
        tr.name,
        tr.department,
        tr.title,
        statusText(s, t),
        s.kind === 'ground' ? s.place.label : '',
        s.kind === 'air' ? `${s.leg.from.label} ${s.leg.to.label}` : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rows, q, t]);

  const people: MapPerson[] = useMemo(
    () =>
      visible.flatMap(({ tr, s }) => {
        const pos = positionOf(s);
        if (!pos) return [];
        return [
          {
            id: tr.id,
            name: tr.name,
            pos,
            flight: s.kind === 'air' ? { from: s.leg.from, to: s.leg.to, progress: s.progress } : undefined,
          },
        ];
      }),
    [visible]
  );

  const inAir = rows.filter((r) => r.s.kind === 'air').length;
  const cities = new Set(rows.flatMap((r) => (r.s.kind === 'ground' ? [r.s.place.label] : []))).size;

  const select = useCallback((id: string) => {
    setSelectedId(id);
    mapRef.current?.focus(id);
    // On phones the list sits under the map: bring the map back into view.
    const card = document.getElementById('live-map-card');
    if (card) {
      const r = card.getBoundingClientRect();
      if (r.bottom < 160 || r.top > window.innerHeight - 160) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  /* ---------- full screen ---------- */
  const blockRef = useRef<HTMLDivElement>(null);
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const onChange = () => setFs(!!blockRef.current && document.fullscreenElement === blockRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  useEffect(() => {
    if (!fs || document.fullscreenElement) return;
    // CSS full-screen fallback (no Fullscreen API, e.g. iPhone): Esc closes it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFs(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fs]);
  const toggleFullscreen = () => {
    const el = blockRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    if (fs) {
      setFs(false);
      return;
    }
    if (document.fullscreenEnabled && el.requestFullscreen) {
      el.requestFullscreen().catch(() => setFs(true));
    } else setFs(true);
  };

  const renderPopup = (id: string) => {
    const r = byId.get(id);
    if (!r) return null;
    const { tr, s } = r;
    const b = currentBooking(s);
    const time = timeText(s, t);
    return (
      <div>
        <div className="flex items-center gap-3 pr-6">
          <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-bold text-white', toneFor(tr.id))}>
            {tr.initials}
          </span>
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-900">{tr.name}</p>
            <p className="truncate text-xs text-slate-500">
              {[tr.title, tr.department].filter(Boolean).join(' · ') || 'Guest traveler'}
            </p>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
          <StatusIcon s={s} className="h-4 w-4 shrink-0 text-orange-500" />
          <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{statusText(s, t)}</span>
          <span className="shrink-0 text-xs tabular-nums text-slate-500" title={time.title}>
            {time.text}
          </span>
        </div>
        {s.kind === 'air' && (
          <div className="mt-3">
            <div className="flex items-end justify-between text-xs">
              <div>
                <p className="font-display text-base font-bold text-slate-900">{s.leg.from.code}</p>
                <p className="text-slate-500">{clockIn(s.leg.dep, s.leg.from.tz)}</p>
              </div>
              <p className="pb-0.5 text-[11px] text-slate-400">
                {Math.round(s.progress * 100)}% · {fmtDur(s.leg.arr - t)} left
              </p>
              <div className="text-right">
                <p className="font-display text-base font-bold text-slate-900">{s.leg.to.code}</p>
                <p className="text-slate-500">{clockIn(s.leg.arr, s.leg.to.tz)}</p>
              </div>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-[#ff4d4f]" style={{ width: `${Math.round(s.progress * 100)}%` }} />
            </div>
            {s.leg.estimated && (
              <p className="mt-1.5 text-[11px] text-slate-400">Times estimated from the route — no schedule on the booking.</p>
            )}
          </div>
        )}
        {b && (
          <div className="mt-3 border-t border-slate-100 pt-3 text-xs">
            <p className="font-semibold text-slate-800">{b.title}</p>
            <p className="mt-0.5 text-slate-500">
              {dateRange(b.startDate, b.endDate)}
              {b.detail ? ` · ${b.detail}` : ''}
            </p>
          </div>
        )}
        <div className="mt-3">
          <CallButton tr={tr} size="md" />
        </div>
      </div>
    );
  };

  const describe = (id: string) => {
    const r = byId.get(id);
    return r ? statusText(r.s, t) : '';
  };

  const unplaced = visible.filter((r) => !positionOf(r.s)).length;
  const mapH = 'h-[440px] sm:h-[520px] lg:h-[560px]';

  return (
    <div>
      <PageHeader title="Live map" subtitle="See where your employees are traveling to and from at all times." />

      <div
        ref={blockRef}
        className={cn(
          'grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]',
          fs &&
            'fixed inset-0 z-[60] grid-rows-[minmax(0,1fr)_minmax(0,38%)] overflow-hidden bg-slate-100 p-3 dark:bg-navy-deep sm:p-4 lg:grid-rows-1'
        )}
      >
        {/* time slider + map */}
        <Card id="live-map-card" pad={false} className={cn('flex min-w-0 scroll-mt-20 flex-col overflow-hidden', fs && 'min-h-0')}>
          <div className="border-b border-slate-100 px-4 sm:px-5">
            {now ? <TimeSlider now={now} value={t} onChange={setScrub} /> : <div className="h-[72px]" />}
          </div>
          {now ? (
            <LiveMapView
              ref={mapRef}
              people={people}
              selectedId={selectedId && byId.has(selectedId) ? selectedId : null}
              hoveredId={hoveredId}
              onSelect={setSelectedId}
              renderPopup={renderPopup}
              describe={describe}
              fullscreen={fs}
              onToggleFullscreen={toggleFullscreen}
              className={fs ? 'min-h-0 flex-1' : mapH}
            />
          ) : (
            <div className={cn('bg-[#0b1322]', fs ? 'flex-1' : mapH)} />
          )}
        </Card>

        {/* travelers */}
        <Card pad={false} className={cn('flex min-w-0 flex-col overflow-hidden', fs ? 'min-h-0' : 'lg:h-0 lg:min-h-full')}>
          <div className="border-b border-slate-100 p-4">
            <h2 className="font-display text-lg font-bold text-slate-900">
              {travelers.length} {travelers.length === 1 ? 'person' : 'people'} traveling today
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {travelers.length
                ? `${inAir} in the air · ${cities} ${cities === 1 ? 'city' : 'cities'}${scrub != null ? ` · as of ${clockIn(t)}` : ''}`
                : 'Confirmed flights and hotel stays show up here.'}
            </p>
            <div className="relative mt-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find travelers"
                aria-label="Find travelers"
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-8 text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/20"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {!now ? null : travelers.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-slate-100 text-slate-400">
                  <Plane className="h-5 w-5" />
                </span>
                <p className="mt-3 text-sm font-semibold text-slate-700">No one is traveling right now</p>
                <p className="mt-1 text-xs text-slate-500">
                  People show up here around their confirmed flights and hotel stays, from yesterday through tomorrow.
                </p>
                <Link href="/app/book" className="mt-4 inline-block text-xs font-semibold text-brand-dark hover:underline">
                  Book travel
                </Link>
              </div>
            ) : visible.length === 0 ? (
              <p className="px-6 py-10 text-center text-sm text-slate-500">No travelers match “{query.trim()}”.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {visible.map(({ tr, s }) => {
                  const active = tr.id === selectedId;
                  const time = timeText(s, t);
                  const placed = !!positionOf(s);
                  return (
                    <li key={tr.id}>
                      <div
                        role="button"
                        tabIndex={0}
                        aria-pressed={active}
                        onClick={() => placed && select(tr.id)}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && placed) {
                            e.preventDefault();
                            select(tr.id);
                          }
                        }}
                        onMouseEnter={() => setHoveredId(tr.id)}
                        onMouseLeave={() => setHoveredId((h) => (h === tr.id ? null : h))}
                        className={cn(
                          'relative flex cursor-pointer items-center gap-3 px-4 py-3 outline-none transition-colors hover:bg-slate-50 focus-visible:bg-slate-50',
                          active && 'bg-slate-50',
                          !placed && 'cursor-default'
                        )}
                      >
                        {active && <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-orange-500" />}
                        <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold text-white', toneFor(tr.id))}>
                          {tr.initials}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-slate-900">{tr.name}</p>
                          <p className="flex items-center gap-1 text-xs text-slate-500">
                            <StatusIcon
                              s={s}
                              className={cn('h-3.5 w-3.5 shrink-0', s.kind === 'air' ? 'text-[#ff4d4f]' : 'text-orange-500')}
                            />
                            <span className="truncate">{statusText(s, t)}</span>
                          </p>
                        </div>
                        <span className="shrink-0 text-right text-[11px] tabular-nums text-slate-500" title={time.title}>
                          {time.text}
                        </span>
                        <CallButton tr={tr} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {unplaced > 0 && (
              <p className="border-t border-slate-100 px-4 py-3 text-[11px] text-slate-400">
                {unplaced} {unplaced === 1 ? 'traveler has' : 'travelers have'} a destination we can't place on the map yet.
              </p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
