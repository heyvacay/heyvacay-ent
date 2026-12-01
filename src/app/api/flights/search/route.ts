import { NextResponse } from 'next/server';
import { API_BASE_URL } from '@/lib/config.server';
import { serviceAuthHeaders } from '@/lib/backendAuth.server';

// Live search hits the provider every time — never cache the route.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Proxy for flight search. The browser posts the resolved IATA codes and dates;
 * we forward the exact body the HeyVacay backend's /flights/search expects
 * (same contract the consumer site uses — Duffel behind it). Server-side so the
 * enterprise origin needs no CORS allowance and no provider keys touch the client.
 */
export async function POST(req: Request) {
  let incoming: Record<string, unknown>;
  try {
    incoming = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  const origin = String(incoming.origin || '').trim().toUpperCase();
  const destination = String(incoming.destination || '').trim().toUpperCase();
  const departDate = String(incoming.departDate || '');
  if (!origin || !destination || !departDate) {
    return NextResponse.json(
      { error: 'origin, destination and departDate are required.' },
      { status: 400 }
    );
  }

  const returnDate = incoming.returnDate ? String(incoming.returnDate) : undefined;
  const tripType = returnDate ? 'return' : 'one-way';

  const payload = {
    origin,
    destination,
    departDate,
    returnDate: tripType === 'return' ? returnDate : undefined,
    tripType,
    cabinClass: String(incoming.cabinClass || 'economy'),
    adults: Number(incoming.adults) || 1,
    directOnly: incoming.directOnly ? true : undefined,
  };

  // The backend answers 502/503/504 when its flight supplier (Duffel) errors or
  // times out — usually momentary. Retry those a couple of times with a short
  // backoff before giving up, so one hiccup doesn't fail the traveler's search.
  const RETRY_DELAYS = [800, 2000];
  let lastStatus = 0;
  let lastData: unknown = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    try {
      const res = await fetch(`${API_BASE_URL}/flights/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...serviceAuthHeaders() },
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (res.ok) return NextResponse.json(data ?? { offers: [] });
      lastStatus = res.status;
      lastData = data;
      lastErr = null;
      if (![502, 503, 504].includes(res.status)) break;
    } catch (err) {
      lastErr = err;
    }
    if (attempt < RETRY_DELAYS.length) await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
  }

  if (lastErr) {
    console.error('[flights/search] backend unreachable', String(lastErr));
    return NextResponse.json(
      { error: 'Flight search is temporarily unavailable. Please try again in a minute.', detail: String(lastErr) },
      { status: 503 }
    );
  }
  console.error('[flights/search] backend error', lastStatus, JSON.stringify(lastData)?.slice(0, 500));
  return NextResponse.json(
    { error: friendlyFlightError(lastStatus, lastData), status: lastStatus, detail: lastData },
    { status: lastStatus >= 400 && lastStatus < 500 ? lastStatus : 503 }
  );
}

/** A traveler-readable message for a failed backend search. */
function friendlyFlightError(status: number, data: unknown): string {
  const raw = (data as { message?: unknown } | null)?.message;
  const msg = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '';
  if (status === 429) return 'Flight search is busy right now. Please try again in a minute.';
  if (status >= 400 && status < 500 && msg) return msg;
  if (/not configured/i.test(msg)) return 'Flight search isn’t switched on for this environment yet.';
  return 'Airlines aren’t responding right now. Please try again in a minute.';
}
