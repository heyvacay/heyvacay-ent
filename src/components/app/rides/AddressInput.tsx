'use client';

/**
 * AddressInput — street-address autocomplete for the ride flow.
 *
 * Debounced search against /api/geo/search (biased toward the rider), two-line
 * suggestions (street / city), full keyboard support (↑ ↓ Enter Esc) and an
 * optional "Use current location" row + button for the pickup field.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { Building2, Loader2, LocateFixed, MapPin, Navigation, Plane, X, Landmark } from 'lucide-react';
import { cn } from '@/components/app/ui';
import { searchPlaces, type GeoPlace } from '@/lib/geo';

const KIND_ICON = {
  address: MapPin,
  poi: Building2,
  airport: Plane,
  city: Landmark,
  current: Navigation,
} as const;

export function AddressInput({
  value,
  onChange,
  placeholder,
  near,
  label,
  onUseCurrentLocation,
  locating,
  autoFocus,
  inputRef,
}: {
  value: GeoPlace | null;
  onChange: (p: GeoPlace | null) => void;
  placeholder: string;
  /** Bias suggestions toward this point (the rider / the other end of the trip). */
  near?: { lat: number; lng: number } | null;
  /** Accessible label for the field. */
  label: string;
  /** When set, shows a "Use current location" button + suggestion row. */
  onUseCurrentLocation?: () => void;
  locating?: boolean;
  autoFocus?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState(value?.name ?? '');
  const [syncedId, setSyncedId] = useState(value?.id ?? null);
  const [items, setItems] = useState<GeoPlace[]>([]);
  const [offline, setOffline] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;

  // Reflect an externally-set value (current location, swap) in the text box.
  if ((value?.id ?? null) !== syncedId) {
    setSyncedId(value?.id ?? null);
    setText(value?.name ?? '');
  }

  const term = text.trim();
  const typing = !!term && term !== value?.name;

  useEffect(() => {
    if (!typing || term.length < 2) {
      setItems([]);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await searchPlaces(term, near, ctrl.signal);
        setItems(res.places);
        setOffline(res.offline);
        setActive(0);
      } catch {
        /* aborted */
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 260);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
    // `near` is a bias only — don't refetch while the rider types because it moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, typing]);

  const showCurrent = !!onUseCurrentLocation && !typing;
  type Row = { kind: 'current' } | { kind: 'place'; place: GeoPlace };
  const rows: Row[] = [
    ...(showCurrent ? [{ kind: 'current' as const }] : []),
    ...(typing ? items.map((place) => ({ kind: 'place' as const, place })) : []),
  ];
  const listOpen = open && (rows.length > 0 || (typing && term.length >= 2 && !loading));

  const choose = (row: Row) => {
    if (row.kind === 'current') {
      onUseCurrentLocation?.();
    } else {
      onChange(row.place);
      setSyncedId(row.place.id);
      setText(row.place.name);
    }
    setItems([]);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (rows.length ? (a + 1) % rows.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (rows.length ? (a - 1 + rows.length) % rows.length : 0));
    } else if (e.key === 'Enter') {
      if (listOpen && rows[active]) {
        e.preventDefault();
        choose(rows[active]);
      }
    } else if (e.key === 'Escape') {
      if (listOpen) {
        e.preventDefault();
        setOpen(false);
      }
    }
  };

  // No `relative` here on purpose: the suggestion list anchors to the nearest
  // positioned ancestor, so a stacked pickup/dropoff block gets a full-width list.
  return (
    <div>
      <div className="flex items-center">
        <input
          ref={ref}
          id={id}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            if (value && e.target.value.trim() !== value.name) {
              setSyncedId(null);
              onChange(null);
            }
          }}
          onFocus={(e) => {
            setOpen(true);
            e.currentTarget.select();
            // On phones, lift the field to the top so suggestions clear the keyboard.
            if (window.matchMedia('(max-width: 1023px)').matches) {
              e.currentTarget.scrollIntoView({ block: 'start', behavior: 'smooth' });
            }
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          aria-label={label}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={listOpen && rows[active] ? `${id}-opt-${active}` : undefined}
          className="h-11 w-full min-w-0 scroll-mt-24 rounded-xl border-0 bg-transparent px-3 text-[15px] font-medium text-slate-900 outline-none ring-0 placeholder:font-normal placeholder:text-slate-400 focus:bg-white focus:shadow-sm focus:ring-2 focus:ring-brand/40 dark:!bg-transparent dark:focus:!bg-white/5"
        />
        {loading ? (
          <Loader2 className="mr-2 h-4 w-4 shrink-0 animate-spin text-slate-400" aria-hidden />
        ) : text ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setText('');
              setSyncedId(null);
              onChange(null);
              setItems([]);
              setOpen(true);
              ref.current?.focus();
            }}
            className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label={`Clear ${label.toLowerCase()}`}
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
        {onUseCurrentLocation && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onUseCurrentLocation}
            disabled={locating}
            title="Use my current location"
            aria-label="Use my current location"
            className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-brand-dark hover:bg-brand/10 disabled:opacity-60"
          >
            {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
          </button>
        )}
      </div>

      {listOpen && (
        <ul
          id={listId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute left-0 right-0 top-full z-30 mt-2 max-h-80 overflow-auto rounded-2xl border border-slate-200 bg-white py-1.5 shadow-xl dark:border-white/10"
        >
          {rows.map((row, i) => {
            const isActive = i === active;
            if (row.kind === 'current') {
              return (
                <li
                  key="current"
                  id={`${id}-opt-${i}`}
                  role="option"
                  aria-selected={isActive}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(row)}
                  onMouseEnter={() => setActive(i)}
                  className={cn('flex cursor-pointer items-center gap-3 px-3 py-2.5', isActive && 'bg-slate-50 dark:bg-white/5')}
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand/15 text-brand-dark">
                    {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Navigation className="h-4 w-4" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">Use current location</span>
                    <span className="block text-xs text-slate-400">Pick up where you are now</span>
                  </span>
                </li>
              );
            }
            const p = row.place;
            const Icon = KIND_ICON[p.kind] ?? MapPin;
            return (
              <li
                key={p.id}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={isActive}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row)}
                onMouseEnter={() => setActive(i)}
                className={cn('flex cursor-pointer items-center gap-3 px-3 py-2.5', isActive && 'bg-slate-50 dark:bg-white/5')}
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-300">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-slate-900">{p.name}</span>
                  {p.detail && <span className="block truncate text-xs text-slate-400">{p.detail}</span>}
                </span>
              </li>
            );
          })}
          {typing && !loading && items.length === 0 && term.length >= 2 && (
            <li className="px-4 py-3 text-sm text-slate-400" role="presentation">
              No matches for “{term}”. Try a street address, venue or airport code.
            </li>
          )}
          {typing && offline && items.length > 0 && (
            <li className="mx-3 mt-1 border-t border-slate-100 px-1 pt-2 text-[11px] leading-snug text-slate-400" role="presentation">
              Live address search is unreachable right now — showing major airports, venues and downtowns.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
