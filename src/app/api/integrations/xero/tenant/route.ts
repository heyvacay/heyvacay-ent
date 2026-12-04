import { NextResponse } from 'next/server';
import { selectTenant } from '@/lib/integrations/xero.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The admin's explicit choice of Xero organisation after a consent that granted
 * several. Verified server-side against the live connection before it's stored.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '').trim();
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  const tenantId = String(body.tenantId || '').trim();
  if (!companyId || !tenantId) {
    return NextResponse.json({ error: 'companyId and tenantId are required.' }, { status: 400 });
  }
  try {
    const conn = await selectTenant(companyId, tenantId);
    return NextResponse.json({ ok: true, orgId: conn.tenantId, companyName: conn.companyName || null });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 });
  }
}
