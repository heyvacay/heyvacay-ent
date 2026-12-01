'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from './ui';
import { Check, MapPin } from '@/components/icons';
import { placesHotels } from '@/lib/search';
import { searchPlaces } from '@/lib/geo';
import { MAJOR_CITIES, matchCities, sameCity } from '@/lib/cities';

const regionOf = (c: string) => {
  const [name, ...rest] = c.split(',');
  if (rest.length) return rest.join(',').trim();
  return MAJOR_CITIES.find(([n]) => sameCity(n, name))?.[1] ?? '';
};

interface Option {
  city: string;
  region: string;
}

/**
 * Auto-select city dropdown for city-specific policies. Suggestions appear as
 * you type (built-in list of major cities instantly, merged with the live
 * region search), arrow keys / Enter pick one, and only a picked city is ever
 * saved — free text is discarded on blur, so policies can't end up with typos
 * like "Nwe York" that never match a booking.
 *
 * `value` is the saved city ('' = none). With `allowEmpty`, clearing the field
 * and leaving it saves '' (e.g. "any city"). With `resetOnSelect` the field
 * empties after a pick — for "add a city" inputs.
 */
export function CitySelect({
  value,
  onSelect,
  placeholder = 'Search a city…',
  allowEmpty = false,
  resetOnSelect = false,
  exclude = [],
  size = 'md',
  className,
  inputClassName,
  ariaLabel,
  suggestions = [],
}: {
  value: string;
  onSelect: (city: string) => void;
  placeholder?: string;
  allowEmpty?: boolean;
  resetOnSelect?: boolean;
  /** Cities already chosen elsewhere (hidden from suggestions). */
  exclude?: string[];
  size?: 'sm' | 'md';
  className?: string;
  inputClassName?: string;
  ariaLabel?: string;
  /** Cities to offer first (e.g. the traveler's recent trip cities) — shown on focus before typing. */
  suggestions?: string[];
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);
  const editing = useRef(false);

  // Follow the saved value when not mid-edit.
  useEffect(() => {
    if (!editing.current) setText(resetOnSelect ? '' : value);
  }, [value, resetOnSelect]);

  // Live region search (debounced) to cover cities beyond the built-in list.
  useEffect(() => {
    const term = text.trim();
    if (!open || term.length < 2 || (!resetOnSelect && sameCity(term, value))) {
      setRemote([]);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        // Two live sources: the hotel destination index, and the map geocoder
        // (knows towns + neighborhoods like Forest Hills, Queens, NY).
        const [hotel, geo] = await Promise.all([
          placesHotels(term).catch(() => []),
          searchPlaces(term).then((r) => r.places).catch(() => []),
        ]);
        if (!live) return;
        setRemote([
          ...hotel
            .filter((p) => p.type === 'region' && p.label)
            .slice(0, 6)
            .map((p) => ({ city: p.label.split(',')[0].trim(), region: p.sub })),
          ...geo
            .filter((p) => p.kind === 'city' && p.name)
            .slice(0, 6)
            .map((p) => ({ city: p.name, region: p.detail })),
        ]);
      } catch {
        if (live) setRemote([]);
      } finally {
        if (live) setLoading(false);
      }
    }, 220);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, open, value, resetOnSelect]);

  const options = useMemo(() => {
    const out: Option[] = [];
    // Same name in different places (Forest Hills, NY vs. Forest Hills, KY) are
    // different options — dedupe on name + region.
    const norm = (r: string) => r.toLowerCase().replace(/[^a-z]/g, '');
    const seen = (c: string, region = '') =>
      out.some((o) => sameCity(o.city, c) && (!region || !o.region || norm(o.region) === norm(region) || norm(o.region).includes(norm(region)) || norm(region).includes(norm(o.region)))) ||
      exclude.some((x) => sameCity(x, c));
    const q = text.trim().toLowerCase();
    for (const c of suggestions) {
      if (!c || seen(c)) continue;
      if (!q || c.toLowerCase().includes(q)) {
        out.push({ city: c.split(',')[0].trim(), region: regionOf(c) });
      }
    }
    for (const o of matchCities(text, 8)) if (!seen(o.city)) out.push(o);
    for (const o of remote) if (o.city && !seen(o.city, o.region)) out.push(o);
    return out.slice(0, 8);
  }, [text, remote, exclude, suggestions]);

  useEffect(() => setActive(0), [text]);

  const pick = (o: Option) => {
    editing.current = false;
    onSelect(o.city);
    setText(resetOnSelect ? '' : o.city);
    setOpen(false);
    setRemote([]);
    if (resetOnSelect) inputRef.current?.focus();
    else inputRef.current?.blur();
  };

  const leave = () => {
    editing.current = false;
    setOpen(false);
    const t = text.trim();
    if (!t && allowEmpty && value) {
      onSelect('');
      return;
    }
    // Typed the full name of a suggestion without clicking it → take it.
    const exact = t ? options.find((o) => sameCity(o.city, t)) : undefined;
    if (exact && !sameCity(exact.city, value)) {
      onSelect(exact.city);
      setText(resetOnSelect ? '' : exact.city);
      return;
    }
    setText(resetOnSelect ? '' : value);
  };

  const selected = !resetOnSelect && !!value && sameCity(text, value);
  const showList = open && !selected && (text.trim().length > 0 || options.length > 0);

  return (
    <div className={cn('relative', className)}>
      <div className="relative">
        <MapPin
          className={cn(
            'pointer-events-none absolute top-1/2 -translate-y-1/2 text-slate-400',
            size === 'sm' ? 'left-2.5 h-3.5 w-3.5' : 'left-3 h-4 w-4'
          )}
        />
        <input
          ref={inputRef}
          value={text}
          role="combobox"
          aria-label={ariaLabel ?? placeholder}
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder={placeholder}
          onChange={(e) => {
            editing.current = true;
            setText(e.target.value);
            setOpen(true);
          }}
          onFocus={(e) => {
            setOpen(true);
            e.currentTarget.select();
          }}
          onBlur={() => setTimeout(leave, 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((i) => Math.min(i + 1, Math.max(options.length - 1, 0)));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const o = options[active];
              if (showList && o) pick(o);
            } else if (e.key === 'Escape') {
              editing.current = false;
              setText(resetOnSelect ? '' : value);
              setOpen(false);
            }
          }}
          className={cn(
            'w-full rounded-lg border border-slate-300 bg-white text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/20',
            size === 'sm' ? 'py-1.5 pl-7 pr-7 text-sm' : 'py-2.5 pl-9 pr-9 text-sm',
            selected && 'border-emerald-300 bg-emerald-50/40 font-medium',
            inputClassName
          )}
        />
        {selected && (
          <Check
            className={cn(
              'pointer-events-none absolute top-1/2 -translate-y-1/2 text-emerald-600',
              size === 'sm' ? 'right-2 h-3.5 w-3.5' : 'right-3 h-4 w-4'
            )}
          />
        )}
      </div>

      {showList && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 z-30 mt-1 max-h-72 w-full min-w-[15rem] overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          {!text.trim() && options.length > 0 && (
            <li className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Suggested — or type any city
            </li>
          )}
          {options.map((o, i) => (
            <li key={`${o.city}-${o.region}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm',
                  i === active ? 'bg-brand/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                <MapPin className="h-3.5 w-3.5 shrink-0 text-brand-dark" />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-slate-800 dark:text-slate-100">{o.city}</span>
                  {o.region && <span className="ml-1.5 text-xs text-slate-400">{o.region}</span>}
                </span>
              </button>
            </li>
          ))}
          {options.length === 0 && (
            <li className="px-3 py-2.5 text-sm text-slate-400">
              {loading ? 'Searching cities…' : 'No matching city — try another spelling.'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
