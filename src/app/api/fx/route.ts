import { NextResponse } from 'next/server';
import { fallbackRate, normCurrency } from '@/lib/fx';
import type { FxRate } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Exchange rate for converting a receipt to the company currency.
 *
 *   GET /api/fx?from=JPY&to=USD → { fx: FxRate } | { error }
 *
 * Tries live sources (open.er-api.com, then frankfurter.app) with a short
 * timeout each and caches a live answer for 6 hours. If none answers, returns
 * the built-in approximate rate with `estimated: true` — expenses converted at
 * an estimated rate always go to a manager instead of auto-approving.
 */

const TIMEOUT_MS = 3500;
const TTL_MS = 6 * 3600 * 1000;
const cache = new Map<string, { at: number; fx: FxRate }>();

async function getJson(url: string): Promise<Record<string, unknown> | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function erApi(from: string, to: string): Promise<FxRate | null> {
  const j = await getJson(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`);
  const rate = Number((j?.rates as Record<string, unknown> | undefined)?.[to]);
  if (!j || j.result !== 'success' || !(rate > 0)) return null;
  const at = Number(j.time_last_update_unix);
  return {
    from,
    to,
    rate,
    source: 'open.er-api.com',
    asOf: Number.isFinite(at) && at > 0 ? new Date(at * 1000).toISOString() : new Date().toISOString(),
    estimated: false,
  };
}

async function frankfurter(from: string, to: string): Promise<FxRate | null> {
  const j = await getJson(
    `https://api.frankfurter.app/latest?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  );
  const rate = Number((j?.rates as Record<string, unknown> | undefined)?.[to]);
  if (!j || !(rate > 0)) return null;
  return {
    from,
    to,
    rate,
    source: 'frankfurter.app (ECB)',
    asOf: typeof j.date === 'string' ? `${j.date}T00:00:00.000Z` : new Date().toISOString(),
    estimated: false,
  };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const from = normCurrency(url.searchParams.get('from'));
  const to = normCurrency(url.searchParams.get('to')) || 'USD';
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    return NextResponse.json({ error: 'Use 3-letter currency codes, e.g. from=JPY&to=USD.' }, { status: 400 });
  }
  if (from === to) {
    return NextResponse.json({
      fx: { from, to, rate: 1, source: 'same currency', asOf: new Date().toISOString(), estimated: false },
    });
  }
  const key = `${from}>${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json({ fx: hit.fx });

  const live = (await erApi(from, to)) ?? (await frankfurter(from, to));
  if (live) {
    cache.set(key, { at: Date.now(), fx: live });
    return NextResponse.json({ fx: live });
  }
  const est = fallbackRate(from, to);
  if (est) return NextResponse.json({ fx: est });
  return NextResponse.json(
    { error: `We can't convert ${from} right now. Enter the amount in ${to} instead.` },
    { status: 404 }
  );
}
