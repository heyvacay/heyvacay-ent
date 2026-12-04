import { NextResponse } from 'next/server';
import { clearSessionCookie, getSession, revokeAllSessions } from '@/lib/auth/session.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Sign out. Body (optional): { everywhere: true } also revokes every other
 * session of this account server-side ("sign out of all devices") — any cookie
 * issued before now stops working on its next request.
 */
export async function POST(req: Request) {
  let everywhere = false;
  try {
    const body = (await req.json()) as { everywhere?: unknown };
    everywhere = body?.everywhere === true;
  } catch {
    /* no body = this device only */
  }
  if (everywhere) {
    const session = await getSession();
    if (session) await revokeAllSessions(session.email);
  }
  await clearSessionCookie();
  return NextResponse.json({ ok: true, everywhere });
}
