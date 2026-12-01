import { NextResponse } from 'next/server';
import { getConnection } from '@/lib/integrations/tokenStore.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId')?.trim() || '';
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  const conn = await getConnection(companyId, 'teams');
  const url = conn?.config?.webhookUrl || '';
  // Never return the full webhook (it's a secret); just a masked tail.
  const masked = url ? `…${url.replace(/[?#].*$/, '').slice(-8)}` : null;
  return NextResponse.json({
    connected: conn?.status === 'connected',
    webhookHint: masked,
    connectedAt: conn?.connectedAt || null,
  });
}
