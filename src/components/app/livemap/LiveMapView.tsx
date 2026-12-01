'use client';

/**
 * LiveMapView — the world map behind the admin "Live map".
 *
 * Like RideMap, it uses no map library: raster tiles are placed with our own
 * Web-Mercator math, and the overlays (pins, great-circle flight arcs, plane
 * icons, popups) are drawn on top in the same projection. The world wraps
 * horizontally, so it can be panned forever and shows side-by-side copies when
 * zoomed out.
 *
 * Base layers (override with env, e.g. a keyed MapTiler / Stadia URL):
 *   - Map: CARTO Dark Matter  NEXT_PUBLIC_LIVEMAP_TILE_URL / _ATTRIBUTION
 *   - Satellite: Esri World Imagery  NEXT_PUBLIC_LIVEMAP_SATELLITE_URL / _ATTRIBUTION
 * When tiles can't load (offline, blocked) it falls back to the built-in
 * dotted world (src/lib/worldDots.ts), projected the same way, so everything
 * still lines up.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { LocateFixed, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react';
import { cn } from '@/components/app/ui';
import { WORLD_DOTS } from '@/lib/worldDots';
import { greatCircleArc, greatCirclePoint, type GeoPoint } from '@/lib/airports';

/* ------------------------------ config ------------------------------ */

type MapStyle = 'map' | 'satellite';

const STYLES: Record<MapStyle, { url: string; attribution: string; maxZoom: number }> = {
  map: {
    url: process.env.NEXT_PUBLIC_LIVEMAP_TILE_URL || 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution: process.env.NEXT_PUBLIC_LIVEMAP_ATTRIBUTION || '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  satellite: {
    url:
      process.env.NEXT_PUBLIC_LIVEMAP_SATELLITE_URL ||
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: process.env.NEXT_PUBLIC_LIVEMAP_SATELLITE_ATTRIBUTION || 'Tiles © Esri',
    maxZoom: 19,
  },
};

const MAX_Z = 17;
const CLUSTER_PX = 30;

function tileUrl(style: MapStyle, z: number, x: number, y: number, retina: boolean): string {
  return STYLES[style].url
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y))
    .replace('{s}', 'abcd'[(x + y) % 4])
    .replace('{r}', retina ? '@2x' : '');
}

/* ------------------------------ projection ------------------------------ */

/** Normalized Web-Mercator coords (0..1 for one world; x may run past for unwrapped lngs). */
function project(lat: number, lng: number): { x: number; y: number } {
  const c = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const phi = (c * Math.PI) / 180;
  return { x: (lng + 180) / 360, y: (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 };
}

interface View {
  cx: number;
  cy: number;
  z: number;
}

/** Never zoom out past the point where the world no longer fills the height. */
const minZoomFor = (h: number) => Math.max(0.5, Math.log2(Math.max(h, 1) / 256));

function clampView(v: View, w: number, h: number): View {
  const z = Math.max(minZoomFor(h), Math.min(MAX_Z, v.z));
  const W = 256 * 2 ** z;
  const half = h / 2 / W;
  const cy = half >= 0.5 ? 0.5 : Math.max(half, Math.min(1 - half, v.cy));
  return { cx: v.cx - Math.floor(v.cx), cy, z };
}

/** Fit normalized points (wrap-aware: picks the narrowest span around the globe). */
function fitPoints(pts: { x: number; y: number }[], w: number, h: number, maxZ: number, padding = 56): View | null {
  if (!pts.length || !w || !h) return null;
  const pad = Math.min(padding, w * 0.07);
  const xs = pts.map((p) => p.x - Math.floor(p.x)).sort((a, b) => a - b);
  let gap = 1 - xs[xs.length - 1] + xs[0];
  let start = xs[0];
  let end = xs[xs.length - 1];
  for (let i = 1; i < xs.length; i++) {
    const g = xs[i] - xs[i - 1];
    if (g > gap) {
      gap = g;
      start = xs[i];
      end = xs[i - 1] + 1;
    }
  }
  const ys = pts.map((p) => p.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const dx = Math.max(end - start, 1e-6) * 256;
  const dy = Math.max(maxY - minY, 1e-6) * 256;
  const availW = Math.max(60, w - pad * 2);
  const availH = Math.max(60, h - pad * 2 - 24);
  const z = Math.min(maxZ, Math.log2(Math.min(availW / dx, availH / dy)));
  return clampView({ cx: (start + end) / 2, cy: (minY + maxY) / 2 - 10 / (256 * 2 ** z), z }, w, h);
}

/**
 * The dotted-world fallback, resampled onto an even grid in Mercator space
 * (100 dots per world width, 1000 units) so the dots stay evenly spaced on
 * screen. One path of zero-length segments; round caps draw the dots.
 */
const DOTS_PATH = (() => {
  const land = new Set<number>();
  for (const [x, y] of WORLD_DOTS) land.add(Math.floor(y) * 100 + Math.floor(x));
  let d = '';
  for (let j = 0; j < 100; j++) {
    const yn = (j + 0.5) / 100;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * yn))) * 180) / Math.PI;
    if (lat > 80 || lat < -58) continue;
    const row = Math.floor((90 - lat) / 3.6);
    for (let i = 0; i < 100; i++) if (land.has(row * 100 + i)) d += `M${i * 10 + 5} ${j * 10 + 5}h0`;
  }
  return d;
})();

/* ------------------------------ public API ------------------------------ */

export interface MapPerson {
  id: string;
  name: string;
  pos: GeoPoint;
  /** Set when the person is in the air. */
  flight?: { from: GeoPoint; to: GeoPoint; progress: number; label?: string };
}

export interface LiveMapHandle {
  /** Fly to a person (a whole flight arc when they're in the air). */
  focus: (id: string) => void;
  fitAll: () => void;
}

interface Props {
  people: MapPerson[];
  selectedId: string | null;
  hoveredId?: string | null;
  onSelect: (id: string | null) => void;
  /** Popup body for the selected person. */
  renderPopup: (id: string) => ReactNode;
  /** One-line status for a person (cluster lists, tooltips). */
  describe: (id: string) => string;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  className?: string;
}

/* ------------------------------ component ------------------------------ */

export const LiveMapView = forwardRef<LiveMapHandle, Props>(function LiveMapView(
  { people, selectedId, hoveredId, onSelect, renderPopup, describe, fullscreen, onToggleFullscreen, className },
  ref
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setViewRaw] = useState<View>({ cx: 0.5, cy: 0.42, z: 1.4 });
  const [style, setStyle] = useState<MapStyle>('map');
  const [clusterOpen, setClusterOpen] = useState<string[] | null>(null);
  const [tileState, setTileState] = useState<Record<MapStyle, 'unknown' | 'ok' | 'failed'>>({ map: 'unknown', satellite: 'unknown' });
  const tileErrors = useRef<Record<MapStyle, number>>({ map: 0, satellite: 0 });
  // How far to zoom in on one place: street level with tiles, regional on the offline dot map.
  const placeZoom = tileState[style] === 'ok' ? 6 : 3.4;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect;
      setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const setView = useCallback((v: View) => setViewRaw(clampView(v, size.w, size.h)), [size.w, size.h]);

  /* ---------- animation ---------- */

  const anim = useRef<number | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const stopAnim = () => {
    if (anim.current != null) cancelAnimationFrame(anim.current);
    anim.current = null;
  };
  const flyTo = useCallback(
    (target: View, ms = 650) => {
      stopAnim();
      const from = viewRef.current;
      // Go the short way around the globe.
      let tcx = target.cx;
      while (tcx - from.cx > 0.5) tcx -= 1;
      while (tcx - from.cx < -0.5) tcx += 1;
      const t0 = performance.now();
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / ms);
        const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
        setView({ cx: from.cx + (tcx - from.cx) * e, cy: from.cy + (target.cy - from.cy) * e, z: from.z + (target.z - from.z) * e });
        anim.current = k < 1 ? requestAnimationFrame(step) : null;
      };
      anim.current = requestAnimationFrame(step);
    },
    [setView]
  );
  useEffect(() => () => stopAnim(), []);

  /* ---------- geometry ---------- */

  const W = 256 * 2 ** view.z;
  const ox = view.cx * W - size.w / 2;
  const oy = view.cy * W - size.h / 2;

  /** Which world copies (k) put the normalized x-range [x0, x1] on screen. */
  const copiesFor = useCallback(
    (x0: number, x1: number, margin = 80): number[] => {
      const out: number[] = [];
      if (!size.w) return out;
      const kLo = Math.floor((ox - margin) / W - x1) - 1;
      const kHi = Math.ceil((ox + size.w + margin) / W - x0) + 1;
      for (let k = kLo; k <= kHi; k++) {
        const a = (x0 + k) * W - ox;
        const b = (x1 + k) * W - ox;
        if (b >= -margin && a <= size.w + margin) out.push(k);
      }
      return out;
    },
    [ox, W, size.w]
  );

  /** Screen point of a normalized x/y on the copy nearest the view center. */
  const nearestScreen = useCallback(
    (p: { x: number; y: number }) => {
      const k = Math.round(view.cx - p.x);
      return { x: (p.x + k) * W - ox, y: p.y * W - oy };
    },
    [view.cx, W, ox, oy]
  );

  const flights = useMemo(
    () =>
      people
        .filter((p) => p.flight)
        .map((p) => {
          const f = p.flight!;
          const arc = greatCircleArc(f.from, f.to, 72).map((g) => project(g.lat, g.lng));
          // Keep the plane on the same unwrapped branch as the arc.
          const ahead = greatCirclePoint(f.from, f.to, Math.min(1, f.progress + 0.004));
          const behind = greatCirclePoint(f.from, f.to, Math.max(0, f.progress - 0.004));
          const idx = Math.min(arc.length - 1, Math.round(f.progress * (arc.length - 1)));
          const pos0 = project(p.pos.lat, p.pos.lng);
          const shift = Math.round(arc[idx].x - pos0.x);
          const pos = { x: pos0.x + shift, y: pos0.y };
          const a = project(ahead.lat, ahead.lng);
          const b = project(behind.lat, behind.lng);
          let dx = a.x - b.x;
          if (dx > 0.5) dx -= 1;
          if (dx < -0.5) dx += 1;
          const angle = (Math.atan2(dx, -(a.y - b.y)) * 180) / Math.PI;
          const xs = arc.map((q) => q.x);
          return { id: p.id, name: p.name, arc, pos, angle, progress: f.progress, x0: Math.min(...xs), x1: Math.max(...xs), label: f.label };
        }),
    [people]
  );

  const grounded = useMemo(
    () => people.filter((p) => !p.flight).map((p) => ({ id: p.id, name: p.name, ...project(p.pos.lat, p.pos.lng) })),
    [people]
  );

  // Cluster ground pins that would overlap at this zoom (in world pixels).
  const clusters = useMemo(() => {
    const out: { ids: string[]; x: number; y: number }[] = [];
    for (const g of grounded) {
      if (g.id === selectedId) continue;
      const gx = g.x * W;
      const gy = g.y * W;
      const hit = out.find((c) => {
        let dx = Math.abs(c.x * W - gx);
        dx = Math.min(dx, W - dx);
        return dx < CLUSTER_PX && Math.abs(c.y * W - gy) < CLUSTER_PX;
      });
      if (hit) {
        hit.ids.push(g.id);
        // Keep the anchor on the first member; good enough and stable while zooming.
      } else out.push({ ids: [g.id], x: g.x, y: g.y });
    }
    return out;
  }, [grounded, selectedId, W]);

  const allPoints = useCallback(() => {
    const pts: { x: number; y: number }[] = [];
    for (const g of grounded) pts.push({ x: g.x, y: g.y });
    for (const f of flights) {
      pts.push(f.arc[0], f.arc[f.arc.length - 1], f.pos);
    }
    return pts;
  }, [grounded, flights]);

  const fitAll = useCallback(
    (animate = true) => {
      setClusterOpen(null);
      const v = fitPoints(allPoints(), size.w, size.h, placeZoom) ?? clampView({ cx: 0.5, cy: 0.42, z: 1.4 }, size.w, size.h);
      if (animate) flyTo(v);
      else setView(v);
    },
    [allPoints, size.w, size.h, flyTo, setView, placeZoom]
  );

  // Fit everyone the first time we have both a size and people to show.
  const [fitted, setFitted] = useState<string>('');
  const fitSig = size.w > 0 ? (people.length ? 'people' : 'empty') : '';
  if (fitSig && fitted !== fitSig && fitted !== 'people') {
    setFitted(fitSig);
    setViewRaw(fitPoints(allPoints(), size.w, size.h, placeZoom) ?? clampView({ cx: 0.5, cy: 0.42, z: 1.4 }, size.w, size.h));
  }

  const focus = useCallback(
    (id: string) => {
      setClusterOpen(null);
      const f = flights.find((x) => x.id === id);
      if (f) {
        const v = fitPoints([f.arc[0], f.arc[f.arc.length - 1], ...f.arc.filter((_, i) => i % 8 === 0)], size.w, size.h, placeZoom, 80);
        if (v) flyTo(v);
        return;
      }
      const g = grounded.find((x) => x.id === id);
      if (g) flyTo(clampView({ cx: g.x, cy: g.y, z: Math.max(viewRef.current.z, placeZoom) }, size.w, size.h));
    },
    [flights, grounded, size.w, size.h, flyTo, placeZoom]
  );

  useImperativeHandle(ref, () => ({ focus, fitAll: () => fitAll(true) }), [focus, fitAll]);

  const select = (id: string) => {
    onSelect(id);
    focus(id);
  };

  const openCluster = (ids: string[]) => {
    const members = grounded.filter((g) => ids.includes(g.id));
    const xs = members.map((m) => m.x);
    const ys = members.map((m) => m.y);
    const spread = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 256 * 2 ** MAX_Z;
    onSelect(null);
    // Same spot (one hotel / city) or already zoomed in: list them; otherwise zoom in to split them.
    if (spread < CLUSTER_PX * 2 || view.z >= MAX_Z - 1) {
      setClusterOpen(ids);
      return;
    }
    const v = fitPoints(members, size.w, size.h, MAX_Z, 90);
    if (v) flyTo({ ...v, z: Math.max(v.z, view.z + 1) });
  };

  /* ---------- tiles ---------- */

  const retina = typeof window !== 'undefined' && window.devicePixelRatio >= 1.5;
  const tz = Math.max(0, Math.min(STYLES[style].maxZoom, Math.round(view.z)));
  const tileSize = 256 * 2 ** (view.z - tz);
  const n = 2 ** tz;
  const tilesFailed = tileState[style] === 'failed';
  const tilesOk = tileState[style] === 'ok';

  const tiles = useMemo(() => {
    if (!size.w || !size.h || tilesFailed) return [];
    const out: { key: string; url: string; left: number; top: number }[] = [];
    const x0 = Math.floor(ox / tileSize);
    const x1 = Math.floor((ox + size.w) / tileSize);
    const y0 = Math.max(0, Math.floor(oy / tileSize));
    const y1 = Math.min(n - 1, Math.floor((oy + size.h) / tileSize));
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        out.push({ key: `${style}/${tz}/${tx}/${ty}`, url: tileUrl(style, tz, wx, ty, retina && style === 'map'), left: tx * tileSize - ox, top: ty * tileSize - oy });
      }
    }
    return out;
  }, [ox, oy, tileSize, n, tz, size.w, size.h, style, retina, tilesFailed]);

  const onTileLoad = (s: MapStyle) => {
    if (tileState[s] !== 'ok') setTileState((t) => ({ ...t, [s]: 'ok' }));
  };
  const onTileError = (s: MapStyle) => {
    tileErrors.current[s] += 1;
    if (tileState[s] === 'unknown' && tileErrors.current[s] >= 3) setTileState((t) => ({ ...t, [s]: 'failed' }));
  };

  /* ---------- gestures ---------- */

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    view: View;
    x: number;
    y: number;
    dist: number;
    moved: boolean;
    multi: boolean;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const localXY = (e: { clientX: number; clientY: number }) => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const centroid = () => {
    const ps = [...pointers.current.values()];
    const x = ps.reduce((s, p) => s + p.x, 0) / ps.length;
    const y = ps.reduce((s, p) => s + p.y, 0) / ps.length;
    const dist = ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0;
    return { x, y, dist };
  };
  const beginGesture = (moved: boolean, multi: boolean) => {
    const c = centroid();
    gesture.current = { view: viewRef.current, x: c.x, y: c.y, dist: c.dist, moved, multi };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-map-ui]')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stopAnim();
    pointers.current.set(e.pointerId, localXY(e));
    beginGesture(gesture.current?.moved ?? false, pointers.current.size > 1);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, localXY(e));
    const g = gesture.current;
    if (!g) return;
    const c = centroid();
    if (!g.moved && Math.hypot(c.x - g.x, c.y - g.y) < 3 && pointers.current.size < 2) return;
    if (!g.moved) {
      g.moved = true;
      setDragging(true);
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* pointer already released */
      }
    }
    const v0 = g.view;
    const W0 = 256 * 2 ** v0.z;
    const z = pointers.current.size > 1 && g.dist > 0 ? v0.z + Math.log2(c.dist / g.dist) : v0.z;
    const W1 = 256 * 2 ** z;
    // World point that was under the gesture start stays under the current centroid.
    const wx = v0.cx + (g.x - size.w / 2) / W0;
    const wy = v0.cy + (g.y - size.h / 2) / W0;
    setView({ cx: wx - (c.x - size.w / 2) / W1, cy: wy - (c.y - size.h / 2) / W1, z });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 0) {
      if (g && !g.moved && e.type === 'pointerup') {
        // A plain tap on the map closes popups.
        onSelect(null);
        setClusterOpen(null);
      }
      gesture.current = null;
      setDragging(false);
    } else {
      // One finger lifted mid-pinch: keep panning from here.
      beginGesture(true, true);
    }
  };

  const zoomAt = useCallback(
    (nextZ: number, px: number, py: number, animate = false) => {
      const v = viewRef.current;
      const z = Math.max(minZoomFor(size.h), Math.min(MAX_Z, nextZ));
      const W0 = 256 * 2 ** v.z;
      const W1 = 256 * 2 ** z;
      const wx = v.cx + (px - size.w / 2) / W0;
      const wy = v.cy + (py - size.h / 2) / W0;
      const target = { cx: wx - (px - size.w / 2) / W1, cy: wy - (py - size.h / 2) / W1, z };
      if (animate) flyTo(target, 280);
      else setView(target);
    },
    [size.w, size.h, flyTo, setView]
  );

  const zoomAtRef = useRef(zoomAt);
  useEffect(() => {
    zoomAtRef.current = zoomAt;
  });
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-map-scroll]')) return;
      e.preventDefault();
      stopAnim();
      const r = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dz = Math.max(-0.75, Math.min(0.75, (-e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.0028))));
      zoomAtRef.current(viewRef.current.z + dz, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement) !== rootRef.current) return;
    const v = viewRef.current;
    const step = 80 / (256 * 2 ** v.z);
    const k = e.key;
    if (k === '+' || k === '=') zoomAt(v.z + 1, size.w / 2, size.h / 2, true);
    else if (k === '-' || k === '_') zoomAt(v.z - 1, size.w / 2, size.h / 2, true);
    else if (k === 'ArrowLeft') setView({ ...v, cx: v.cx - step });
    else if (k === 'ArrowRight') setView({ ...v, cx: v.cx + step });
    else if (k === 'ArrowUp') setView({ ...v, cy: v.cy - step });
    else if (k === 'ArrowDown') setView({ ...v, cy: v.cy + step });
    else if (k === 'Escape') {
      onSelect(null);
      setClusterOpen(null);
    } else return;
    e.preventDefault();
  };

  /* ---------- render helpers ---------- */

  const dotWidth = Math.max(1.6, Math.min(10, (W / 100) * 0.56));
  const worldCopies = copiesFor(0, 1, 0);
  const satellite = style === 'satellite';

  const selected = selectedId ? people.find((p) => p.id === selectedId) : undefined;
  const selFlight = selected?.flight ? flights.find((f) => f.id === selectedId) : undefined;
  const selGround = selected && !selected.flight ? grounded.find((g) => g.id === selectedId) : undefined;
  const popupAnchor = selFlight
    ? { ...nearestScreen(selFlight.pos), offset: 22 }
    : selGround
      ? { ...nearestScreen(selGround), offset: 40 }
      : null;
  const clusterAnchor = clusterOpen
    ? (() => {
        const c = grounded.find((g) => g.id === clusterOpen[0]);
        return c ? { ...nearestScreen(c), offset: 40 } : null;
      })()
    : null;

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        'hv-livemap relative isolate touch-none select-none overflow-clip outline-none focus-visible:ring-2 focus-visible:ring-brand/60',
        dragging ? 'cursor-grabbing' : 'cursor-grab',
        className
      )}
      style={{ background: satellite ? '#06141f' : '#0b1322' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('[data-map-ui]')) return;
        const p = localXY(e);
        zoomAt(view.z + 1, p.x, p.y, true);
      }}
      role="application"
      aria-label="Live traveler map. Drag to pan, scroll or use plus and minus to zoom."
    >
      {/* fallback world (also shows while the first tiles load) */}
      {!tilesOk && size.w > 0 && (
        <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" width={size.w} height={size.h}>
          <defs>
            <radialGradient id="hvLmGlow" cx="50%" cy="45%" r="75%">
              <stop offset="0%" stopColor={satellite ? '#0c2a3d' : '#13203a'} />
              <stop offset="100%" stopColor={satellite ? '#06141f' : '#0b1322'} />
            </radialGradient>
          </defs>
          <rect width={size.w} height={size.h} fill="url(#hvLmGlow)" />
          {worldCopies.map((k) => (
            <g key={k} transform={`translate(${k * W - ox} ${-oy}) scale(${W / 1000})`}>
              <path
                d={DOTS_PATH}
                fill="none"
                stroke={satellite ? '#4d8a63' : '#3a4a66'}
                strokeOpacity={satellite ? 0.85 : 0.9}
                strokeWidth={dotWidth}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
      )}

      {/* raster tiles */}
      {!tilesFailed && (
        <div aria-hidden className="pointer-events-none absolute inset-0">
          {tiles.map((t) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={t.key}
              src={t.url}
              alt=""
              draggable={false}
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => onTileLoad(style)}
              onError={() => onTileError(style)}
              className="absolute max-w-none"
              style={{ left: t.left, top: t.top, width: tileSize + 0.5, height: tileSize + 0.5 }}
            />
          ))}
        </div>
      )}

      {/* flight arcs */}
      {size.w > 0 && (
        <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" width={size.w} height={size.h}>
          {flights.map((f) => {
            const sel = f.id === selectedId || f.id === hoveredId;
            const split = Math.max(1, Math.round(f.progress * (f.arc.length - 1)));
            return copiesFor(f.x0, f.x1).map((k) => {
              const pt = (q: { x: number; y: number }) => `${((q.x + k) * W - ox).toFixed(1)} ${(q.y * W - oy).toFixed(1)}`;
              const full = 'M' + f.arc.map(pt).join('L');
              const done = 'M' + [...f.arc.slice(0, split), f.pos].map(pt).join('L');
              const a = f.arc[0];
              const b = f.arc[f.arc.length - 1];
              return (
                <g key={`${f.id}:${k}`} opacity={selectedId && !sel ? 0.6 : 1}>
                  <path d={full} fill="none" stroke="#ff4d4f" strokeOpacity={0.55} strokeWidth={sel ? 2.25 : 1.75} strokeDasharray="5 5" strokeLinecap="round" />
                  <path d={done} fill="none" stroke="#ff4d4f" strokeWidth={sel ? 3 : 2.25} strokeLinecap="round" />
                  <circle cx={(a.x + k) * W - ox} cy={a.y * W - oy} r={4} fill="#ff4d4f" stroke="#0b1322" strokeWidth={1.5} />
                  <circle cx={(b.x + k) * W - ox} cy={b.y * W - oy} r={4} fill="#0b1322" stroke="#ff4d4f" strokeWidth={2} />
                </g>
              );
            });
          })}
        </svg>
      )}

      {/* ground pins */}
      {size.w > 0 &&
        clusters.map((c) =>
          copiesFor(c.x, c.x).map((k) => {
            const x = (c.x + k) * W - ox;
            const y = c.y * W - oy;
            const count = c.ids.length;
            const hot = !!hoveredId && c.ids.includes(hoveredId);
            const label = count > 1 ? `${count} travelers: ${c.ids.map((id) => people.find((p) => p.id === id)?.name).join(', ')}` : `${people.find((p) => p.id === c.ids[0])?.name} · ${describe(c.ids[0])}`;
            return (
              <button
                key={`${c.ids[0]}:${k}`}
                type="button"
                data-map-ui
                title={label}
                aria-label={label}
                onClick={() => (count > 1 ? openCluster(c.ids) : select(c.ids[0]))}
                className={cn(
                  'absolute z-[2] -translate-x-1/2 -translate-y-full transition-[transform,opacity] duration-150 hover:z-[4] hover:scale-110 focus-visible:outline-none',
                  hot && 'z-[4] scale-110'
                )}
                style={{ left: x, top: y, transformOrigin: '50% 100%' }}
              >
                <Pin count={count} />
              </button>
            );
          })
        )}

      {/* selected ground pin (drawn alone, on top) */}
      {selGround &&
        copiesFor(selGround.x, selGround.x).map((k) => (
          <button
            key={`sel:${k}`}
            type="button"
            data-map-ui
            aria-label={`${selected?.name} (selected)`}
            onClick={() => focus(selGround.id)}
            className="absolute z-[5] -translate-x-1/2 -translate-y-full"
            style={{ left: (selGround.x + k) * W - ox, top: selGround.y * W - oy, transformOrigin: '50% 100%' }}
          >
            <span className="pointer-events-none absolute bottom-0 left-1/2 h-5 w-5 -translate-x-1/2 translate-y-1/2 animate-ping rounded-full border-2 border-orange-400" />
            <Pin selected />
          </button>
        ))}

      {/* planes */}
      {size.w > 0 &&
        flights.map((f) =>
          copiesFor(f.pos.x, f.pos.x).map((k) => {
            const sel = f.id === selectedId;
            const hot = f.id === hoveredId;
            return (
              <button
                key={`plane:${f.id}:${k}`}
                type="button"
                data-map-ui
                title={`${f.name} · ${describe(f.id)}`}
                aria-label={`${f.name} · ${describe(f.id)}`}
                onClick={() => select(f.id)}
                className={cn(
                  'absolute z-[3] grid h-9 w-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full transition-transform duration-150 hover:scale-110 focus-visible:outline-none',
                  (sel || hot) && 'z-[5] scale-110'
                )}
                style={{ left: (f.pos.x + k) * W - ox, top: f.pos.y * W - oy }}
              >
                {sel && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/30" />}
                <span
                  className={cn(
                    'absolute inset-1 rounded-full ring-2 transition-colors',
                    sel ? 'bg-[#ff4d4f] ring-white' : 'bg-[#0b1322]/85 ring-[#ff4d4f]'
                  )}
                />
                <PlaneGlyph angle={f.angle} />
              </button>
            );
          })
        )}

      {/* popups */}
      {popupAnchor && selectedId && (
        <Popup anchor={popupAnchor} w={size.w} h={size.h} onClose={() => onSelect(null)}>
          {renderPopup(selectedId)}
        </Popup>
      )}
      {clusterAnchor && clusterOpen && (
        <Popup anchor={clusterAnchor} w={size.w} h={size.h} onClose={() => setClusterOpen(null)}>
          <p className="pr-6 text-xs font-semibold uppercase tracking-wide text-slate-400">{clusterOpen.length} travelers here</p>
          <ul className="mt-2 space-y-1">
            {clusterOpen.map((id) => {
              const p = people.find((x) => x.id === id);
              if (!p) return null;
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => select(id)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50"
                  >
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-orange-500 text-[11px] font-bold text-white">
                      {p.name
                        .split(' ')
                        .map((s) => s[0])
                        .slice(0, 2)
                        .join('')}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-slate-800">{p.name}</span>
                      <span className="block truncate text-xs text-slate-500">{describe(id)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Popup>
      )}

      {/* controls */}
      <div data-map-ui className="absolute left-3 top-3 z-10 flex rounded-xl bg-white p-1 shadow-md ring-1 ring-black/5 dark:ring-white/10">
        {(['map', 'satellite'] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStyle(s)}
            aria-pressed={style === s}
            className={cn(
              'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors',
              style === s ? 'bg-navy text-white dark:bg-brand dark:text-navy-deep' : 'text-slate-600 hover:bg-slate-100'
            )}
          >
            {s === 'map' ? 'Map' : 'Satellite'}
          </button>
        ))}
      </div>

      {onToggleFullscreen && (
        <button
          data-map-ui
          type="button"
          onClick={onToggleFullscreen}
          className="absolute right-3 top-3 z-10 grid h-9 w-9 place-items-center rounded-xl bg-white text-slate-700 shadow-md ring-1 ring-black/5 hover:bg-slate-50 dark:ring-white/10"
          aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
          title={fullscreen ? 'Exit full screen' : 'Full screen'}
        >
          {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
      )}

      <div data-map-ui className="absolute bottom-8 right-3 z-10 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => fitAll(true)}
          className="grid h-9 w-9 place-items-center rounded-xl bg-white text-slate-700 shadow-md ring-1 ring-black/5 hover:bg-slate-50 dark:ring-white/10"
          aria-label="Show everyone"
          title="Show everyone"
        >
          <LocateFixed className="h-4 w-4" />
        </button>
        <div className="flex flex-col overflow-hidden rounded-xl bg-white shadow-md ring-1 ring-black/5 dark:ring-white/10">
          <button type="button" onClick={() => zoomAt(view.z + 1, size.w / 2, size.h / 2, true)} className="grid h-9 w-9 place-items-center text-slate-700 hover:bg-slate-50" aria-label="Zoom in">
            <Plus className="h-4 w-4" />
          </button>
          <span className="h-px bg-slate-200" />
          <button type="button" onClick={() => zoomAt(view.z - 1, size.w / 2, size.h / 2, true)} className="grid h-9 w-9 place-items-center text-slate-700 hover:bg-slate-50" aria-label="Zoom out">
            <Minus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* attribution */}
      <div data-map-ui className="absolute bottom-0 right-0 z-10 rounded-tl-md bg-black/55 px-1.5 py-0.5 text-[10px] text-white/70 backdrop-blur">
        {tilesFailed ? 'Offline map preview · map tiles unavailable' : STYLES[style].attribution}
      </div>
    </div>
  );
});

/* ------------------------------ pieces ------------------------------ */

function Pin({ count = 1, selected = false }: { count?: number; selected?: boolean }) {
  const big = selected || count > 1;
  const w = big ? 30 : 24;
  const h = big ? 38 : 31;
  return (
    <svg width={w} height={h} viewBox="0 0 24 31" className="block drop-shadow-[0_2px_3px_rgba(0,0,0,0.45)]" aria-hidden>
      <path
        d="M12 30.2c-.5 0-.9-.3-1.2-.7C7.1 24.4 1.2 17.6 1.2 11.6 1.2 5.6 6 .9 12 .9s10.8 4.7 10.8 10.7c0 6-5.9 12.8-9.6 17.9-.3.4-.7.7-1.2.7Z"
        fill={selected ? '#ff7a1a' : '#f97316'}
        stroke="#fff"
        strokeWidth={selected ? 1.8 : 1.4}
      />
      {count > 1 ? (
        <text x="12" y="15.4" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#fff" fontFamily="inherit">
          {count > 99 ? '99+' : count}
        </text>
      ) : (
        <circle cx="12" cy="11.6" r={selected ? 4.4 : 3.8} fill="#fff" />
      )}
    </svg>
  );
}

function PlaneGlyph({ angle }: { angle: number }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" className="relative" style={{ transform: `rotate(${angle}deg)` }} aria-hidden>
      <path
        d="M12 1.6c.9 0 1.5 1 1.5 2.2v5.4l8 4.9v2.2l-8-2.5v4.9l2.4 1.8v1.7L12 21.1l-3.9 1.1v-1.7l2.4-1.8v-4.9l-8 2.5v-2.2l8-4.9V3.8c0-1.2.6-2.2 1.5-2.2Z"
        fill="#fff"
      />
    </svg>
  );
}

function Popup({
  anchor,
  w,
  h,
  onClose,
  children,
}: {
  anchor: { x: number; y: number; offset: number };
  w: number;
  h: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const width = Math.min(288, w - 24);
  const left = Math.max(12, Math.min(w - width - 12, anchor.x - width / 2));
  const below = anchor.y < h * 0.48;
  const off = anchor.y < -40 || anchor.y > h + 40 || anchor.x < -40 || anchor.x > w + 40;
  if (off) return null;
  return (
    <div
      data-map-ui
      data-map-scroll
      className="absolute z-20 cursor-auto rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xl"
      style={{
        left,
        width,
        top: below ? anchor.y + (anchor.offset === 40 ? 10 : 24) : undefined,
        bottom: below ? undefined : h - anchor.y + anchor.offset + 4,
        maxHeight: below ? h - anchor.y - 30 : anchor.y - anchor.offset - 16,
        overflowY: 'auto',
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        aria-label="Close"
      >
        <X className="h-4 w-4" />
      </button>
      {children}
    </div>
  );
}
