'use client';

import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { cn } from '@/components/app/ui';

/**
 * Number entry that formats as you type: 400000 → "400,000" (and 1234.5 →
 * "1,234.5" when decimals are allowed). The caret stays where the user is
 * typing even as commas are inserted.
 *
 * Value in / out is a plain number (or undefined when empty), so callers keep
 * storing numbers — only the display is formatted.
 */
type Base = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'prefix'>;

export interface NumberFieldProps extends Base {
  value: number | null | undefined | '';
  onValueChange: (value: number | undefined) => void;
  /** Allow cents (2 decimals). Default: whole numbers only. */
  decimals?: boolean;
  /** Text shown inside the field before the number, e.g. "$". */
  prefix?: string;
  /** Text shown inside the field after the number, e.g. "%" or "pts". */
  suffix?: string;
  /** Classes for the outer wrapper (width etc.). */
  wrapperClassName?: string;
}

const fmt = (raw: string, decimals: boolean): string => {
  if (!raw) return '';
  const [intPart, dec] = raw.split('.');
  const int = (intPart || '0').replace(/^0+(?=\d)/, '');
  const withCommas = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimals && dec !== undefined ? `${withCommas}.${dec.slice(0, 2)}` : withCommas;
};

const clean = (s: string, decimals: boolean): string => {
  let out = s.replace(decimals ? /[^\d.]/g : /[^\d]/g, '');
  if (decimals) {
    const i = out.indexOf('.');
    if (i !== -1) out = out.slice(0, i + 1) + out.slice(i + 1).replace(/\./g, '').slice(0, 2);
  }
  return out;
};

const toRaw = (v: NumberFieldProps['value'], decimals: boolean): string =>
  v === '' || v === null || v === undefined || Number.isNaN(Number(v))
    ? ''
    : decimals
      ? Number.isInteger(Number(v))
        ? String(Number(v))
        : (Math.round(Number(v) * 100) / 100).toFixed(2)
      : String(Math.round(Number(v)));

export function NumberField({
  value,
  onValueChange,
  decimals = false,
  prefix,
  suffix,
  className,
  wrapperClassName,
  onBlur,
  ...rest
}: NumberFieldProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() => fmt(toRaw(value, decimals), decimals));
  const focused = useRef(false);

  // Follow external value changes (e.g. "Use recommended") unless the user is mid-edit
  // on an equivalent number.
  useEffect(() => {
    const ext = toRaw(value, decimals);
    const cur = clean(text, decimals);
    if (Number(ext || 0) !== Number(cur || 0) || (!focused.current && fmt(ext, decimals) !== text)) {
      setText(fmt(ext, decimals));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, decimals]);

  const handle = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = e.target;
    const caret = el.selectionStart ?? el.value.length;
    // Count significant chars (digits / dot) left of the caret so we can restore it.
    const sigLeft = el.value.slice(0, caret).replace(decimals ? /[^\d.]/g : /[^\d]/g, '').length;
    const raw = clean(el.value, decimals);
    const next = fmt(raw, decimals);
    setText(next);
    onValueChange(raw === '' || raw === '.' ? undefined : Number(raw));
    requestAnimationFrame(() => {
      const input = ref.current;
      if (!input) return;
      let seen = 0;
      let pos = 0;
      while (pos < next.length && seen < sigLeft) {
        if (/[\d.]/.test(next[pos])) seen++;
        pos++;
      }
      input.setSelectionRange(pos, pos);
    });
  };

  return (
    <div className={cn('relative', wrapperClassName)}>
      {prefix && (
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-400">
          {prefix}
        </span>
      )}
      <input
        {...rest}
        ref={ref}
        type="text"
        inputMode={decimals ? 'decimal' : 'numeric'}
        autoComplete="off"
        value={text}
        onChange={handle}
        onFocus={(e) => {
          focused.current = true;
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          focused.current = false;
          // Tidy a trailing dot / leading zeros on blur.
          const raw = clean(text, decimals).replace(/\.$/, '');
          setText(fmt(raw, decimals));
          onBlur?.(e);
        }}
        className={cn(
          'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm tabular-nums text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/20',
          prefix && 'pl-7',
          suffix && 'pr-10',
          className
        )}
      />
      {suffix && (
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-400">
          {suffix}
        </span>
      )}
    </div>
  );
}

/** Dollar amount field: "$" prefix + thousands separators. */
export function MoneyInput(props: Omit<NumberFieldProps, 'prefix'>) {
  return <NumberField prefix="$" {...props} />;
}
