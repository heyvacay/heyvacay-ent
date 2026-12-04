import { NextResponse } from 'next/server';
import { XERO } from '@/lib/config.server';
import { buildAuthorizeUrl } from '@/lib/integrations/xero.server';
import { newOAuthNonce, oauthNonceCookie } from '@/lib/integrations/oauthState.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Start the Xero OAuth flow (302 to Xero's consent screen with a signed state). */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId')?.trim() || '';
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  if (!XERO.configured) {
    return NextResponse.json(
      { error: 'Xero is not configured on the server yet (app client id/secret missing).' },
      { status: 503 }
    );
  }
  // Bind the consent to THIS browser + company: the nonce rides in the signed
  // state and in an httpOnly cookie that only the Xero callback path receives.
  const nonce = newOAuthNonce();
  const res = NextResponse.redirect(buildAuthorizeUrl(companyId, nonce));
  res.cookies.set(oauthNonceCookie('xero'), nonce, {
    httpOnly: true,
    secure: new URL(req.url).protocol === 'https:' || process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/integrations/xero',
    maxAge: 60 * 60,
  });
  return res;
}
