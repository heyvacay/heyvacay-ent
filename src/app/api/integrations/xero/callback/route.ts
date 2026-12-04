import { NextResponse } from 'next/server';
import { XERO } from '@/lib/config.server';
import { verifyState, exchangeCode } from '@/lib/integrations/xero.server';
import { oauthNonceCookie, readCookie } from '@/lib/integrations/oauthState.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public origin (behind the ALB req.url is the internal host — use forwarded host). */
function appOrigin(req: Request): string {
  const first = (n: string) => (req.headers.get(n) || '').split(',')[0].trim();
  const host = first('x-forwarded-host') || first('host');
  const proto = first('x-forwarded-proto') || 'https';
  if (host && !/^(0\.0\.0\.0|127\.0\.0\.1|localhost)(:|$)/.test(host)) return `${proto}://${host}`;
  try {
    return new URL(XERO.redirectUri).origin;
  } catch {
    return new URL(req.url).origin;
  }
}

/** Xero redirects here after consent with ?code & ?state. Exchange + persist, then return to the app. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const base = appOrigin(req);
  const dest = (status: string, extra?: Record<string, string>) => {
    const to = new URL('/app/integrations/xero', base || req.url);
    to.searchParams.set('conn', status);
    for (const [k, v] of Object.entries(extra || {})) to.searchParams.set(k, v);
    const res = NextResponse.redirect(to);
    // One-shot: the flow's nonce cookie is spent either way.
    res.cookies.set(oauthNonceCookie('xero'), '', { path: '/api/integrations/xero', maxAge: 0 });
    return res;
  };

  if (params.get('error')) {
    return dest('error', { reason: params.get('error_description') || params.get('error') || 'declined' });
  }
  const code = params.get('code') || '';
  // The state must be signed for Xero, fresh, AND match the nonce cookie set on
  // this browser by /connect — so the consent lands on the company that started it.
  const companyId = verifyState(params.get('state') || '', 'xero', readCookie(req, oauthNonceCookie('xero')));
  if (!companyId) return dest('error', { reason: 'invalid_state' });
  if (!code) return dest('error', { reason: 'missing_code' });
  // A signed-in admin can only complete a connection for their own company.
  if (await authorizeCompany(companyId)) return dest('error', { reason: 'wrong_company' });

  try {
    const conn = await exchangeCode(companyId, code);
    if (conn.status === 'pending_tenant') return dest('choose_org');
    if (!conn.tenantId) return dest('error', { reason: 'no_organisation' });
    return dest('connected', conn.companyName ? { company: conn.companyName } : undefined);
  } catch (err) {
    return dest('error', { reason: (err as Error).message.slice(0, 160) });
  }
}
