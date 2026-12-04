import { NextResponse, type NextRequest } from 'next/server';

/**
 * Edge middleware, in order:
 *
 * 1. Stage lock — when STAGE_BASIC_AUTH ("user:password") is set, every page
 *    and API route needs HTTP basic auth, except health checks and the
 *    machine-to-machine endpoints that can't send it (OAuth callbacks,
 *    webhooks). Unset → no lock (production / local).
 *
 * 2. Rate limits — a simple in-memory, per-instance, per-IP fixed window on
 *    the auth, email, payment/billing, booking and OCR endpoints. It blunts
 *    brute force and abuse on one task; it is not a distributed limiter.
 *
 * 3. Host-based split between the customer app and Nova (the internal sales
 *    console), so each has its own URL (pages only):
 *
 *   • nova.<env>.heyvacay.co  → Nova. The root path serves the sales console
 *     (/sales); /app stays reachable so a rep can "enter" a customer account
 *     and impersonate their workspace within this same origin.
 *   • ent.<env>.heyvacay.co   → the customer app. /sales is NOT served here —
 *     any hit is redirected to the Nova host — and the "Sales console (Nova)"
 *     sidebar link is hidden (see AppShell).
 *
 * Both hostnames point at the same deployment; this only decides what each
 * origin exposes. Local dev (localhost) keeps everything on one origin.
 *
 * Security headers (CSP, HSTS, frame, referrer, permissions) are set for every
 * response in next.config.ts.
 */

/* ------------------------------ stage lock ------------------------------ */

/** Paths that must work without the stage password. */
function lockExempt(pathname: string): boolean {
  return (
    pathname === '/api/health' ||
    /^\/api\/integrations\/.+\/callback\/?$/.test(pathname) || // OAuth redirects
    /^\/api\/(.+\/)?webhooks?(\/|$)/.test(pathname) // provider webhooks (verify signatures themselves)
  );
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function stageLocked(req: NextRequest): NextResponse | null {
  const expected = (process.env.STAGE_BASIC_AUTH || '').trim();
  if (!expected || !expected.includes(':')) return null;
  if (lockExempt(req.nextUrl.pathname)) return null;
  const header = req.headers.get('authorization') || '';
  if (header.startsWith('Basic ')) {
    try {
      if (safeEqual(atob(header.slice(6).trim()), expected)) return null;
    } catch {
      /* malformed → challenge */
    }
  }
  return new NextResponse('Authentication required.', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="HeyVacay stage", charset="UTF-8"', 'Cache-Control': 'no-store' },
  });
}

/* ------------------------------ rate limits ----------------------------- */

const LIMITS: { re: RegExp; bucket: string; max: number; windowMs: number }[] = [
  { re: /^\/api\/auth\/(login|register|join|verify|resend|forgot|reset|change-password|staff)(\/|$)/, bucket: 'auth', max: 20, windowMs: 60_000 },
  { re: /^\/api\/auth\/users\//, bucket: 'members', max: 30, windowMs: 60_000 },
  { re: /^\/api\/email\//, bucket: 'email', max: 30, windowMs: 60_000 },
  { re: /^\/api\/(payments|billing)\//, bucket: 'pay', max: 20, windowMs: 60_000 },
  { re: /^\/api\/workspace\/kyc(\/|$)/, bucket: 'kyc', max: 10, windowMs: 60_000 },
  {
    re: /^\/api\/(bookings\/(prebook|form|payment|confirm|cancel)|flights\/(order|payment-intent|cancel|cancel-quote)|restaurants\/(book|cancel)|rideshare\/(book|cancel))(\/|$)/,
    bucket: 'book',
    max: 40,
    windowMs: 60_000,
  },
  { re: /^\/api\/expenses\/scan(\/|$)/, bucket: 'ocr', max: 20, windowMs: 60_000 },
];

const hits = new Map<string, { start: number; count: number }>();

function clientIp(req: NextRequest): string {
  // Behind one proxy (ALB) the right-most X-Forwarded-For entry is the real
  // client; the left-most can be forged. Set ENT_TRUSTED_PROXY_HOPS when there
  // are more proxies in front (e.g. CloudFront + ALB = 2).
  const hops = Math.max(1, Number(process.env.ENT_TRUSTED_PROXY_HOPS) || 1);
  const parts = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parts[parts.length - hops] || parts[0] || req.headers.get('x-real-ip') || 'local';
}

function rateLimited(req: NextRequest): NextResponse | null {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return null;
  const rule = LIMITS.find((r) => r.re.test(req.nextUrl.pathname));
  if (!rule) return null;
  const key = `${rule.bucket}:${clientIp(req)}`;
  const now = Date.now();
  const cur = hits.get(key);
  if (!cur || now - cur.start >= rule.windowMs) {
    if (hits.size > 50_000) hits.clear();
    hits.set(key, { start: now, count: 1 });
    return null;
  }
  cur.count += 1;
  if (cur.count <= rule.max) return null;
  const retry = Math.ceil((cur.start + rule.windowMs - now) / 1000);
  return NextResponse.json(
    { error: 'Too many requests — please wait a moment and try again.' },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, retry)) } },
  );
}

/* ------------------------------- handler -------------------------------- */

export function middleware(req: NextRequest) {
  const locked = stageLocked(req);
  if (locked) return locked;

  const { pathname, search } = req.nextUrl;
  if (pathname.startsWith('/api/')) {
    return rateLimited(req) ?? NextResponse.next();
  }

  const host = (req.headers.get('host') || '').split(':')[0].toLowerCase();

  const isLocal = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
  if (isLocal) return NextResponse.next();

  // The split only activates once a Nova hostname is configured AND live (its
  // DNS exists). Until then this is a no-op, so /sales keeps serving on the
  // current host and nobody is redirected to a host that doesn't resolve yet.
  const novaHost = (process.env.ENT_NOVA_URL || '').trim().toLowerCase();
  if (!novaHost) return NextResponse.next();

  const isNova = host === novaHost || /^nova\./.test(host);

  // Nova host: land reps on the sales console instead of the marketing site.
  if (isNova) {
    if (pathname === '/') {
      return NextResponse.rewrite(new URL('/sales', req.url));
    }
    return NextResponse.next();
  }

  // Customer host: keep Nova off this URL. Send any /sales hit to the Nova host.
  if (pathname === '/sales' || pathname.startsWith('/sales/')) {
    return NextResponse.redirect(`https://${novaHost}${pathname}${search}`);
  }

  return NextResponse.next();
}

export const config = {
  // Everything except Next build assets and static files (API routes included,
  // for the stage lock and rate limits; the host split itself is pages-only).
  matcher: ['/((?!_next/static|_next/image|assets|favicon.ico|robots.txt|sitemap.xml).*)'],
};
