import { NextResponse } from 'next/server';
import { loadWorkspace } from '@/lib/workspaceStore.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { syncDomainClaims } from '@/lib/auth/domainJoin.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET ?companyId=… → { domains: [{ domain, status }] } for the company's
 * self-join domains (admins / staff). Also (re)claims any domain the caller can
 * prove, so an admin who just switched self-join on sees it go live.
 *   active             — people with this email domain can join now
 *   needs_verification — an admin signed in with an email at this domain (or
 *                        HeyVacay support) has to confirm it
 *   taken              — another company on HeyVacay already uses it
 */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId') || '';
  const access = await requireAccess({ companyId, admin: true, requireCompany: true });
  if (!access.ok) return access.response;
  const ws = await loadWorkspace(access.companyId).catch(() => null);
  if (!ws?.state) return NextResponse.json({ domains: [] });
  const domains = await syncDomainClaims(access.companyId, ws.state, access.actor).catch(() => []);
  return NextResponse.json({ domains }, { headers: { 'Cache-Control': 'no-store' } });
}
