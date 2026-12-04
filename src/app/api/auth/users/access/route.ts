import { NextResponse } from 'next/server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { getIdentity, patchIdentity, emailKey } from '@/lib/auth/identityStore.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Keep a member's LOGIN in step with what an admin does on the People page.
 *   POST { companyId, email, status?: 'active' | 'deactivated', role?, superAdmin?, revoke? }
 *
 *   • status 'deactivated' → the login is disabled and every session it holds
 *     is revoked at once (getSession re-checks the identity on each request);
 *   • status 'active'      → a disabled login is re-enabled (old sessions stay
 *     revoked);
 *   • role / superAdmin    → the login's role follows the workspace role, so a
 *     demotion takes effect on the next request;
 *   • revoke: true         → sign this member out of every device.
 *
 * Company admins (for their own company) or HeyVacay staff only. Members with
 * no login yet are a no-op ({ ok: true, identity: false }).
 */
export async function POST(req: Request) {
  let body: {
    companyId?: string;
    email?: string;
    status?: string;
    role?: string;
    superAdmin?: boolean;
    revoke?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const access = await requireAccess({
    companyId: body.companyId,
    strict: true,
    admin: true,
    requireCompany: true,
  });
  if (!access.ok) return access.response;

  const email = emailKey(String(body.email ?? ''));
  if (!email) return NextResponse.json({ error: 'email is required.' }, { status: 400 });

  const identity = await getIdentity(email);
  // Only this company's logins can be touched (no cross-tenant probing either:
  // a foreign or missing login reads the same).
  if (!identity || identity.companyId !== access.companyId) {
    return NextResponse.json({ ok: true, identity: false });
  }
  const self = access.actor.kind === 'user' && access.actor.session.email === email;

  const patch: Parameters<typeof patchIdentity>[1] = {};
  if (body.status === 'deactivated') {
    if (self) {
      return NextResponse.json({ error: 'You can’t deactivate your own login.' }, { status: 400 });
    }
    patch.status = 'disabled';
    patch.sessionsValidAfter = Date.now();
  } else if (body.status === 'active' && identity.status === 'disabled') {
    patch.status = 'active';
  }
  if (typeof body.role === 'string' && ['admin', 'booker', 'employee'].includes(body.role)) {
    if (self && body.role !== 'admin') {
      return NextResponse.json({ error: 'You can’t remove your own admin role.' }, { status: 400 });
    }
    patch.role = body.role;
  }
  if (body.revoke === true) patch.sessionsValidAfter = Date.now();

  if (Object.keys(patch).length) await patchIdentity(email, patch);
  console.info('[auth] member access changed', {
    company: access.companyId,
    by: access.actor.kind === 'user' ? access.actor.session.sub : access.actor.kind,
    target: identity.userId,
    changes: Object.keys(patch),
  });
  return NextResponse.json({ ok: true, identity: true });
}
