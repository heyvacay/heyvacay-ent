import { NextResponse } from 'next/server';
import { getDirectoryResult } from '@/lib/integrations/bamboohr.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Live BambooHR directory, normalized for roster import: people (with
 * supervisor linked as managerEmail/managerId) and departments with their head.
 */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId')?.trim() || '';
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  try {
    const { people, departments, truncated } = await getDirectoryResult(companyId);
    return NextResponse.json({ count: people.length, people, departments, truncated: !!truncated });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}
