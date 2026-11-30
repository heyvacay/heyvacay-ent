'use client';

/**
 * RideMap — a lightweight Uber/Lyft-style trip map with no map library.
 *
 * Raster tiles (OpenStreetMap by default; override with NEXT_PUBLIC_MAP_TILE_URL,
 * e.g. a MapTiler / Stadia / Carto URL with your key) are laid out with our own
 * Web-Mercator math, and an SVG overlay draws the route line, a pickup dot and a
 * dropoff square. The view auto-fits the trip; riders can drag to pan, pinch /
 * ctrl-scroll / double-click / the +/- buttons to zoom, and recenter.
 *
 * If tiles can't load (offline, blocked, rate-limited) it falls back to a clean
 * vector-styled canvas so the pins and route still read clearly.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Minus, Plus, LocateFixed } from 'lucide-react';
import { cn } from '@/components/app/ui';
import type { LatLng } from '@/lib/rideshare';
import type { GeoRoute } from '@/lib/geo';

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION || '© OpenStreetMap contributors';
const ATTRIBUTION_URL = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION_URL || 'https://www.openstreetmap.org/copyright';
const MAX_TILE_Z = 19;
const MIN_Z = 2;
const MAX_Z = 18;

/** Normalized Web-Mercator world coords (0..1) for a lat/lng. */
function project(lat: number, lng: number): { x: number; y: number } {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const phi = (clamped * Math.PI) / 180;
  return {
    x: (lng + 180) / 360,
    y: (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2,
  };
}

function tileUrl(z: number, x: number, y: number): string {
  const sub = 'abc'[(x + y) % 3];
  return TILE_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)).replace('{s}', sub).replace('{r}', '');
}

interface View {
  cx: number;
  cy: number;
  z: number;
}

const PAD = { top: 84, bottom: 64, side: 72 };

function fitView(points: { x: number; y: number }[], w: number, h: number, fallback?: { lat: number; lng: number } | null): View {
  if (!points.length) {
    if (fallback) {
      const p = project(fallback.lat, fallback.lng);
      return { cx: p.x, cy: p.y, z: 12 };
    }
    const us = project(39.5, -98.35);
    return { cx: us.x, cy: us.y, z: w < 500 ? 2.6 : 3.6 };
  }
  if (points.length === 1) return { cx: points[0].x, cy: points[0].y, z: 15 };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const side = Math.min(PAD.side, w * 0.14);
  const availW = Math.max(40, w - side * 2);
  const availH = Math.max(40, h - PAD.top - PAD.bottom);
  const dx = Math.max(maxX - minX, 1e-9) * 256;
  const dy = Math.max(maxY - minY, 1e-9) * 256;
  const z = Math.max(MIN_Z, Math.min(16.5, Math.log2(Math.min(availW / dx, availH / dy))));
  const scale = 256 * 2 ** z;
  // shift so the bounds sit in the padded area (more room on top for the chips)
  const delta = (PAD.top - PAD.bottom) / 2;
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 - delta / scale, z };
}

export interface RideMapProps {
  pickup?: LatLng | null;
  dropoff?: LatLng | null;
  route?: GeoRoute | null;
  /** Where to center when no points are set yet (e.g. the rider's location). */
  fallbackCenter?: { lat: number; lng: number } | null;
  /** Small chip text beside the pickup dot (e.g. "4 min"). */
  pickupBadge?: string;
  pickupTitle?: string;
  /** Chip text beside the dropoff square (e.g. "Arrive 3:42 PM"). */
  dropoffBadge?: string;
  dropoffTitle?: string;
  /** Overlays (summary pills etc.) rendered above the map. */
  children?: ReactNode;
  className?: string;
}

export function RideMap({
  pickup,
  dropoff,
  route,
  fallbackCenter,
  pickupBadge,
  pickupTitle,
  dropoffBadge,
  dropoffTitle,
  children,
  className,
}: RideMapProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect;
      setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ------------------------------ geometry ------------------------------ */

  const pts = useMemo(() => {
    const out: { x: number; y: number }[] = [];
    if (route?.coords?.length) for (const [lng, lat] of route.coords) out.push(project(lat, lng));
    if (pickup) out.push(project(pickup.lat, pickup.lng));
    if (dropoff) out.push(project(dropoff.lat, dropoff.lng));
    return out;
  }, [route, pickup, dropoff]);

  // Identity of "what we're showing" — any change re-fits the view.
  const sig = `${pickup?.lat},${pickup?.lng}|${dropoff?.lat},${dropoff?.lng}|${route?.coords?.length ?? 0}:${route?.source ?? ''}|${fallbackCenter?.lat ?? ''}`;
  const fit = useMemo(() => fitView(pts, size.w, size.h, fallbackCenter), [pts, size.w, size.h, fallbackCenter]);
  const [manual, setManual] = useState<{ sig: string; view: View } | null>(null);
  const view = manual && manual.sig === sig ? manual.view : fit;
  const isManual = !!manual && manual.sig === sig;

  const W = 256 * 2 ** view.z;
  const ox = view.cx * W - size.w / 2;
  const oy = view.cy * W - size.h / 2;
  const toScreen = useCallback(
    (lat: number, lng: number) => {
      const p = project(lat, lng);
      return { x: p.x * W - ox, y: p.y * W - oy };
    },
    [W, ox, oy]
  );

  const setView = useCallback((v: View) => setManual({ sig, view: v }), [sig]);

  const zoomAt = useCallback(
    (nextZ: number, px = size.w / 2, py = size.h / 2) => {
      const z = Math.max(MIN_Z, Math.min(MAX_Z, nextZ));
      const wx = (ox + px) / W;
      const wy = (oy + py) / W;
      const W2 = 256 * 2 ** z;
      setView({ cx: wx - (px - size.w / 2) / W2, cy: wy - (py - size.h / 2) / W2, z });
    },
    [ox, oy, W, size.w, size.h, setView]
  );

  /* ------------------------------- tiles -------------------------------- */

  const tz = Math.max(0, Math.min(MAX_TILE_Z, Math.round(view.z)));
  const tileSize = 256 * 2 ** (view.z - tz);
  const n = 2 ** tz;
  const tiles = useMemo(() => {
    if (!size.w || !size.h) return [];
    const out: { key: string; url: string; left: number; top: number }[] = [];
    const x0 = Math.floor(ox / tileSize);
    const x1 = Math.floor((ox + size.w) / tileSize);
    const y0 = Math.max(0, Math.floor(oy / tileSize));
    const y1 = Math.min(n - 1, Math.floor((oy + size.h) / tileSize));
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        out.push({ key: `${tz}/${tx}/${ty}`, url: tileUrl(tz, wx, ty), left: tx * tileSize - ox, top: ty * tileSize - oy });
      }
    }
    return out;
  }, [ox, oy, tileSize, n, tz, size.w, size.h]);

  const [tileState, setTileState] = useState<'unknown' | 'ok' | 'failed'>('unknown');
  const tileErrors = useRef(0);
  const onTileLoad = () => {
    if (tileState !== 'ok') setTileState('ok');
  };
  const onTileError = () => {
    tileErrors.current += 1;
    if (tileState !== 'ok' && tileErrors.current >= 3) setTileState('failed');
  };
  const tilesFailed = tileState === 'failed';

  /* ------------------------------ gestures ------------------------------ */

  const drag = useRef<{ x: number; y: number; cx: number; cy: number; id: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-map-ui]')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, id: e.pointerId, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    setView({ cx: d.cx - dx / W, cy: Math.max(0, Math.min(1, d.cy - dy / W)), z: view.z });
  };
  const endDrag = (e: React.PointerEvent) => {
    if (drag.current?.id === e.pointerId) {
      drag.current = null;
      setDragging(false);
    }
  };

  // Pinch-zoom on trackpads arrives as ctrl+wheel; plain wheel scrolls the page.
  const zoomAtRef = useRef(zoomAt);
  const zRef = useRef(view.z);
  useEffect(() => {
    zoomAtRef.current = zoomAt;
    zRef.current = view.z;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAtRef.current(zRef.current - e.deltaY * 0.01, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /* ------------------------------- overlay ------------------------------ */

  const routePath = useMemo(() => {
    if (!route?.coords?.length || !size.w) return '';
    let d = '';
    let lastX = NaN;
    let lastY = NaN;
    route.coords.forEach(([lng, lat], i) => {
      const { x, y } = toScreen(lat, lng);
      // skip sub-pixel steps — keeps long routes light
      if (i > 0 && i < route.coords.length - 1 && Math.abs(x - lastX) < 0.8 && Math.abs(y - lastY) < 0.8) return;
      d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
      lastX = x;
      lastY = y;
    });
    return d;
  }, [route, toScreen, size.w]);

  const pk = pickup ? toScreen(pickup.lat, pickup.lng) : null;
  const dp = dropoff ? toScreen(dropoff.lat, dropoff.lng) : null;
  // Put each chip on the side facing away from the other pin.
  const pickupBelow = !!(pk && dp && pk.y > dp.y + 24);
  const dropoffBelow = !!(pk && dp && dp.y > pk.y + 24);
  const estimated = route?.source === 'estimate';

  // Grid offset for the vector fallback so it pans with the map.
  const grid = 64 * 2 ** (view.z - Math.floor(view.z));

  return (
    <div
      ref={ref}
      className={cn(
        'hv-ridemap relative isolate select-none overflow-hidden bg-[#e9edf2] touch-pan-y dark:bg-[#0c1526] lg:touch-none',
        dragging ? 'cursor-grabbing' : 'cursor-grab',
        className
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('[data-map-ui]')) return;
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        zoomAt(view.z + 1, e.clientX - r.left, e.clientY - r.top);
      }}
      role="application"
      aria-label="Trip map"
    >
      {/* vector fallback canvas (always underneath; visible while tiles load / if they fail) */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-70 dark:opacity-60"
        style={{
          backgroundImage:
            'linear-gradient(var(--map-grid) 1px, transparent 1px), linear-gradient(90deg, var(--map-grid) 1px, transparent 1px), linear-gradient(var(--map-grid-major) 2px, transparent 2px), linear-gradient(90deg, var(--map-grid-major) 2px, transparent 2px)',
          backgroundSize: `${grid}px ${grid}px, ${grid}px ${grid}px, ${grid * 4}px ${grid * 4}px, ${grid * 4}px ${grid * 4}px`,
          backgroundPosition: `${-ox % grid}px ${-oy % grid}px, ${-ox % grid}px ${-oy % grid}px, ${-ox % (grid * 4)}px ${-oy % (grid * 4)}px, ${-ox % (grid * 4)}px ${-oy % (grid * 4)}px`,
        }}
      />

      {/* raster tiles */}
      {!tilesFailed && (
        <div
          aria-hidden
          className="absolute inset-0 [filter:saturate(0.55)_contrast(1.02)] dark:[filter:invert(1)_hue-rotate(180deg)_brightness(0.92)_contrast(0.88)_saturate(0.45)]"
        >
          {tiles.map((t) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={t.key}
              src={t.url}
              alt=""
              draggable={false}
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={onTileLoad}
              onError={onTileError}
              className="absolute max-w-none"
              style={{ left: t.left, top: t.top, width: tileSize + 0.5, height: tileSize + 0.5 }}
            />
          ))}
        </div>
      )}

      {/* route + pins */}
      {size.w > 0 && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" width={size.w} height={size.h} aria-hidden>
          <style>{`@keyframes hvRouteDraw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}@keyframes hvPulse{0%{transform:scale(.6);opacity:.55}100%{transform:scale(2.2);opacity:0}}`}</style>
          {routePath && (
            <g key={sig}>
              <path d={routePath} fill="none" className="stroke-white dark:stroke-[#0c1526]" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" opacity={0.95} />
              {estimated ? (
                <path
                  d={routePath}
                  fill="none"
                  className="stroke-[#0b1220] dark:stroke-brand"
                  strokeWidth={4.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray="0.1 9"
                />
              ) : (
                <path
                  d={routePath}
                  fill="none"
                  className="stroke-[#0b1220] dark:stroke-brand"
                  strokeWidth={4.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pathLength={1}
                  strokeDasharray="1 1"
                  style={{ animation: 'hvRouteDraw .9s cubic-bezier(.4,0,.2,1) both' }}
                />
              )}
            </g>
          )}
          {pk && (
            <g transform={`translate(${pk.x} ${pk.y})`}>
              {!dp && (
                <circle r={14} className="fill-[#0b1220]/25 dark:fill-brand/30" style={{ animation: 'hvPulse 1.8s ease-out infinite', transformOrigin: 'center', transformBox: 'fill-box' }} />
              )}
              <circle r={9} className="fill-white dark:fill-[#0c1526]" />
              <circle r={6} className="fill-[#0b1220] dark:fill-brand" />
              <circle r={2.2} className="fill-white dark:fill-[#0c1526]" />
            </g>
          )}
          {dp && (
            <g transform={`translate(${dp.x} ${dp.y})`}>
              <rect x={-9} y={-9} width={18} height={18} rx={3} className="fill-white dark:fill-[#0c1526]" />
              <rect x={-6} y={-6} width={12} height={12} rx={1.5} className="fill-[#0b1220] dark:fill-brand" />
              <rect x={-2} y={-2} width={4} height={4} className="fill-white dark:fill-[#0c1526]" />
            </g>
          )}
        </svg>
      )}

      {/* pin chips */}
      {pk && (pickupTitle || pickupBadge) && (
        <MapChip x={pk.x} y={pk.y} w={size.w} below={pickupBelow} badge={pickupBadge} title={pickupTitle} />
      )}
      {dp && (dropoffTitle || dropoffBadge) && (
        <MapChip x={dp.x} y={dp.y} w={size.w} below={dropoffBelow} badge={dropoffBadge} title={dropoffTitle} />
      )}

      {children}

      {/* controls */}
      <div data-map-ui className="absolute right-3 top-3 z-10 flex flex-col overflow-hidden rounded-xl bg-white shadow-md ring-1 ring-black/5 dark:ring-white/10">
        <button type="button" onClick={() => zoomAt(view.z + 1)} className="grid h-9 w-9 place-items-center text-slate-700 hover:bg-slate-50" aria-label="Zoom in">
          <Plus className="h-4 w-4" />
        </button>
        <span className="h-px bg-slate-200 dark:bg-white/10" />
        <button type="button" onClick={() => zoomAt(view.z - 1)} className="grid h-9 w-9 place-items-center text-slate-700 hover:bg-slate-50" aria-label="Zoom out">
          <Minus className="h-4 w-4" />
        </button>
      </div>
      {isManual && (
        <button
          data-map-ui
          type="button"
          onClick={() => setManual(null)}
          className="absolute bottom-8 right-3 z-10 inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-2 text-xs font-semibold text-slate-800 shadow-md ring-1 ring-black/5 hover:bg-slate-50 dark:ring-white/10"
        >
          <LocateFixed className="h-3.5 w-3.5" /> Recenter
        </button>
      )}

      {/* attribution */}
      <div data-map-ui className="absolute bottom-0 right-0 z-10 rounded-tl-md bg-white/80 px-1.5 py-0.5 text-[10px] text-slate-500 backdrop-blur dark:bg-[#0c1526]/80">
        {tilesFailed ? (
          'Map preview · street tiles unavailable'
        ) : (
          <a href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer" className="hover:underline">
            {ATTRIBUTION}
          </a>
        )}
      </div>

      <style>{`.hv-ridemap{--map-grid:rgba(100,116,139,.13);--map-grid-major:rgba(100,116,139,.16)}.dark .hv-ridemap{--map-grid:rgba(148,163,184,.07);--map-grid-major:rgba(148,163,184,.1)}`}</style>
    </div>
  );
}

function MapChip({
  x,
  y,
  w,
  below,
  badge,
  title,
}: {
  x: number;
  y: number;
  w: number;
  below: boolean;
  badge?: string;
  title?: string;
}) {
  // Keep the chip inside the map: hug the pin from the left/right near the edges.
  const tx = x > w - 130 ? 'calc(-100% + 18px)' : x < 130 ? '-18px' : '-50%';
  const ty = below ? '16px' : 'calc(-100% - 16px)';
  return (
    <div
      className="pointer-events-none absolute z-[5] flex max-w-[220px] items-stretch overflow-hidden rounded-lg bg-white text-xs font-semibold text-slate-900 shadow-lg ring-1 ring-black/5 dark:ring-white/10"
      style={{
        left: x,
        top: y,
        transform: `translate(${tx}, ${ty})`,
      }}
    >
      {badge && (
        <span className="flex items-center whitespace-nowrap bg-[#0b1220] px-2 py-1.5 text-[11px] font-bold leading-none text-white dark:bg-brand dark:text-navy-deep">
          {badge}
        </span>
      )}
      {title && <span className="truncate px-2.5 py-1.5">{title}</span>}
    </div>
  );
}
