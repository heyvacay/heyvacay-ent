import 'server-only';

import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { getSession, type SessionPayload } from './session.server';
import { getStaff, type StaffSession } from './staff.server';

/**
 * Access control for every route that acts on company data, money or email.
 *
 * Who is calling (the "actor"):
 *   • user      — a signed-in customer (httpOnly signed `hv_ent_session`,
 *                 re-checked against the identity store on every request).
 *   • staff     — HeyVacay internal (Nova) via NOVA_STAFF_TOKEN (header or the
 *                 signed `hv_staff_session` cookie; see staff.server.ts).
 *   • anonymous — no credential (the local demo, and Nova until reps sign in).
 *
 * Rules:
 *   • A user may only act on THEIR OWN company (anything else → 403), and
 *     admin-only actions also need an admin role (→ 403).
 *   • `staffOnly` routes (Nova internals) refuse customer sessions (→ 403).
 *   • Staff may act on any company.
 *   • Anonymous requests are allowed for ordinary company routes unless
 *     ENT_REQUIRE_AUTH=true (Nova has no per-rep login yet), but NEVER for
 *     `strict` routes (charges, refunds, card setup, KYC secrets, user access)
 *     — those always need a signed-in user or staff (→ 401).
 */
const REQUIRE_AUTH = (process.env.ENT_REQUIRE_AUTH || '').trim().toLowerCase() === 'true';

export function requireAuthEnabled(): boolean {
  return REQUIRE_AUTH;
}

/** Header the browser sends with the active company id on routes whose body
 *  is forwarded verbatim to a supplier (booking proxy, rides, dining, email). */
export const COMPANY_HEADER = 'x-hv-company-id';

export type Actor =
  | { kind: 'user'; session: SessionPayload; admin: boolean }
  | { kind: 'staff'; staff: StaffSession }
  | { kind: 'anonymous' };

const ADMIN_ROLES = new Set(['admin', 'super_admin', 'superadmin', 'owner']);

export function isAdminRole(role: string | undefined | null): boolean {
  return ADMIN_ROLES.has(String(role || '').toLowerCase());
}

/** True for callers allowed to see/change admin-level company data (customer
 *  admins, staff, and the anonymous demo/Nova fallback). */
export function actorIsPrivileged(actor: Actor): boolean {
  return actor.kind !== 'user' || actor.admin;
}

export async function getActor(): Promise<Actor> {
  const staff = await getStaff();
  if (staff) return { kind: 'staff', staff };
  const session = await getSession();
  if (session) return { kind: 'user', session, admin: isAdminRole(session.role) };
  return { kind: 'anonymous' };
}

export interface AccessOptions {
  /** Company (or companies) the request acts on. Falls back to the
   *  x-hv-company-id header, then to the signed-in user's company. */
  companyId?: string | string[] | null;
  /** Require a customer admin (staff always pass). */
  admin?: boolean;
  /** Never allow anonymous callers, whatever ENT_REQUIRE_AUTH says. */
  strict?: boolean;
  /** Internal (Nova) route: customer sessions are refused. */
  staffOnly?: boolean;
  /** 400 when no company id can be resolved. */
  requireCompany?: boolean;
}

export type AccessResult =
  | { ok: true; actor: Actor; companyId: string; companyIds: string[] }
  | { ok: false; response: NextResponse };

const deny = (status: 401 | 403 | 400, error: string): AccessResult => ({
  ok: false,
  response: NextResponse.json({ error }, { status }),
});

export async function requireAccess(opts: AccessOptions = {}): Promise<AccessResult> {
  let ids = (Array.isArray(opts.companyId) ? opts.companyId : [opts.companyId])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean);
  if (!ids.length) {
    const h = await headers();
    const fromHeader = (h.get(COMPANY_HEADER) || '').trim();
    if (fromHeader) ids = [fromHeader];
  }

  const actor = await getActor();

  if (actor.kind === 'user') {
    const { session } = actor;
    if (opts.staffOnly) return deny(403, 'Not allowed.');
    if (!ids.length) ids = [session.companyId];
    const foreign = ids.filter((id) => id !== session.companyId);
    if (foreign.length) {
      console.warn('[tenant] blocked cross-company access', {
        user: session.sub,
        company: session.companyId,
        requested: foreign.slice(0, 5),
      });
      return deny(403, 'You don’t have access to that company.');
    }
    if (opts.admin && !actor.admin) {
      return deny(403, 'Only a company admin can do that.');
    }
  } else if (actor.kind === 'anonymous') {
    if (REQUIRE_AUTH || opts.strict) {
      return deny(401, 'Sign in to continue.');
    }
  }

  if (opts.requireCompany && !ids.length) return deny(400, 'companyId is required.');
  return { ok: true, actor, companyId: ids[0] ?? '', companyIds: ids };
}

/**
 * Back-compat wrapper used by the per-company data routes: null when allowed,
 * otherwise the 401/403 response to return.
 */
export async function authorizeCompany(
  companyIds: string | string[],
  opts: Omit<AccessOptions, 'companyId'> = {},
): Promise<NextResponse | null> {
  const r = await requireAccess({ ...opts, companyId: companyIds });
  return r.ok ? null : r.response;
}
