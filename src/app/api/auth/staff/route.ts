import { NextResponse } from 'next/server';
import {
  clearStaffCookie,
  getStaff,
  setStaffCookie,
  staffConfigured,
  staffTokenMatches,
} from '@/lib/auth/staff.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * HeyVacay staff (Nova) sign-in with the shared NOVA_STAFF_TOKEN.
 *   GET    → { configured, staff: { name } | null }
 *   POST   { token, name? } → sets the httpOnly `hv_staff_session` cookie (12 h)
 *   DELETE → clears it
 * Rate-limited in middleware. Interim until Nova has per-rep SSO.
 */
export async function GET() {
  const staff = await getStaff();
  return NextResponse.json({ configured: staffConfigured(), staff: staff ? { name: staff.name } : null });
}

export async function POST(req: Request) {
  if (!staffConfigured()) {
    return NextResponse.json({ error: 'Staff access is not configured.' }, { status: 501 });
  }
  let body: { token?: string; name?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  if (!staffTokenMatches(String(body.token ?? ''))) {
    console.warn('[auth] failed staff sign-in');
    return NextResponse.json({ error: 'Invalid staff token.' }, { status: 401 });
  }
  const name = String(body.name ?? '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 80) || 'HeyVacay staff';
  await setStaffCookie(name);
  return NextResponse.json({ ok: true, staff: { name } });
}

export async function DELETE() {
  await clearStaffCookie();
  return NextResponse.json({ ok: true });
}
