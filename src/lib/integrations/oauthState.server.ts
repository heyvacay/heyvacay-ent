import 'server-only';

/**
 * HMAC-signed OAuth `state` shared by the OAuth integrations (QuickBooks, Xero,
 * …) so a callback can trust the company id it carries without a server-side
 * session. Signed with OAUTH_STATE_SECRET; 1-hour TTL.
 *
 * Binding: the state always carries the HeyVacay companyId + provider. When a
 * `nonce` is passed to signState (Xero does this), the state also carries a
 * hash of it and the same nonce is set as an httpOnly cookie on the admin's
 * browser by the connect route; the callback must present the matching cookie.
 * That ties the consent to the browser (and company) that started it, so a
 * crafted callback link can't attach someone else's books to a company — the
 * classic OAuth login-CSRF / "wrong company's books" mix-up.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { OAUTH_STATE_SECRET } from '@/lib/config.server';

/** Cookie holding the per-flow nonce (one per provider so flows don't clobber). */
export const oauthNonceCookie = (provider: string) => `hv_oauth_${provider.replace(/[^a-z0-9]/gi, '')}`;

export function newOAuthNonce(): string {
  return randomBytes(18).toString('base64url');
}

const nonceHash = (nonce: string) => createHash('sha256').update(nonce).digest('base64url').slice(0, 22);

export function signState(companyId: string, provider: string, nonce?: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      c: companyId,
      p: provider,
      t: Date.now(),
      n: randomBytes(9).toString('base64url'),
      ...(nonce ? { b: nonceHash(nonce) } : {}),
    })
  ).toString('base64url');
  const sig = createHmac('sha256', OAUTH_STATE_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Returns the companyId if the state is valid, matches the provider, is < 1h
 * old and — when it was signed with a nonce — the caller presents that nonce.
 */
export function verifyState(state: string, provider: string, nonce?: string | null): string | null {
  try {
    const [payload, sig] = String(state).split('.');
    if (!payload || !sig) return null;
    const expected = createHmac('sha256', OAUTH_STATE_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.c || typeof data.t !== 'number') return null;
    if (data.p && data.p !== provider) return null;
    if (Date.now() - data.t > 60 * 60 * 1000) return null;
    if (data.b) {
      if (!nonce) return null;
      const x = Buffer.from(nonceHash(nonce));
      const y = Buffer.from(String(data.b));
      if (x.length !== y.length || !timingSafeEqual(x, y)) return null;
    }
    return String(data.c);
  } catch {
    return null;
  }
}

/** Read one cookie from a request's Cookie header. */
export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
