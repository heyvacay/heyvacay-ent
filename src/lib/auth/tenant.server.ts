import 'server-only';

import { NextResponse } from 'next/server';
import { getSession } from './session.server';

/**
 * Tenant authorization for per-company data routes (workspace, invoices,
 * dining, events).
 *
 * A signed-in customer (httpOnly signed session cookie) may only read or write
 * THEIR OWN company — any other companyId is refused with 403, no matter what
 * the browser asks for.
 *
 * Requests with no customer session (Nova staff consoles and the local demo,
 * which have no login yet) are allowed unless ENT_REQUIRE_AUTH=true. Once Nova
 * has staff sign-in, turn that on so every request must carry a session.
 */
const REQUIRE_AUTH = (process.env.ENT_REQUIRE_AUTH || '').trim().toLowerCase() === 'true';

export async function authorizeCompany(companyIds: string | string[]): Promise<NextResponse | null> {
  const ids = (Array.isArray(companyIds) ? companyIds : [companyIds]).filter(Boolean);
  const session = await getSession();
  if (!session) {
    if (REQUIRE_AUTH) {
      return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
    }
    return null;
  }
  const foreign = ids.filter((id) => id !== session.companyId);
  if (foreign.length) {
    console.warn('[tenant] blocked cross-company access', {
      user: session.sub,
      company: session.companyId,
      requested: foreign.slice(0, 5),
    });
    return NextResponse.json({ error: 'You don’t have access to that company.' }, { status: 403 });
  }
  return null;
}
