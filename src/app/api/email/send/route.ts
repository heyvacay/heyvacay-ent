import { NextResponse } from 'next/server';
import type { TemplateName } from '@/lib/emailTemplates';
import { sendTemplateEmail } from '@/lib/email.server';
import { APP_BASE_URL } from '@/lib/config.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { loadWorkspace } from '@/lib/workspaceStore.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Render + send a transactional email from the app. NOT an open relay:
 *   • only the templates below (verify codes and password resets are sent by
 *     the auth routes themselves and can't be triggered here);
 *   • the server renders the template; every client-supplied value is
 *     HTML-escaped and length-capped, and links are built server-side;
 *   • the caller must be allowed to act for the company (signed-in member,
 *     HeyVacay staff, or the anonymous demo/Nova fallback while
 *     ENT_REQUIRE_AUTH is off);
 *   • recipients must belong to that company (a workspace member or an address
 *     on the company's domain). Invites may go to new people, but only from a
 *     signed-in company admin or staff (anonymous: company domain only);
 *   • per-company and per-recipient rate limits (plus the per-IP limit in
 *     middleware).
 * Delivers through the configured provider (EMAIL_API_KEY), otherwise returns a
 * preview so flows still work in the demo.
 */

type Policy = { recipients: 'member' | 'invite'; admin?: boolean };
const POLICY: Partial<Record<TemplateName, Policy>> = {
  confirmation: { recipients: 'member' },
  approvalPending: { recipients: 'member' },
  approvalDecided: { recipients: 'member' },
  changeProposed: { recipients: 'member' },
  ridePolicyNotice: { recipients: 'member' },
  budgetAlert: { recipients: 'member' },
  autoPolicyChange: { recipients: 'member' },
  eventAdded: { recipients: 'member' },
  eventCancelled: { recipients: 'member' },
  dinnerInvite: { recipients: 'member' },
  dinnerReminder: { recipients: 'member' },
  dinnerBooked: { recipients: 'member' },
  net30Kyc: { recipients: 'member', admin: true },
  invite: { recipients: 'invite', admin: true },
};
/** Templates that escape their own values (don't double-escape). */
const SELF_ESCAPING = new Set<TemplateName>(['budgetAlert', 'autoPolicyChange', 'ridePolicyNotice', 'changeProposed']);

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const domainOf = (email: string) => email.split('@')[1]?.toLowerCase() ?? '';

/* ---------------------------- rate limits ---------------------------- */
const COMPANY_PER_HOUR = Number(process.env.EMAIL_COMPANY_PER_HOUR) || 300;
const RECIPIENT_PER_HOUR = 20;
const hits = new Map<string, number[]>();
function overLimit(key: string, max: number, windowMs = 60 * 60 * 1000): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return true;
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 20_000) hits.clear();
  return false;
}

/** Cap string sizes so a template can't be stuffed with a novel. */
function clampData(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.slice(0, 600);
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean' || v == null) return v;
  if (depth > 3) return undefined;
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => clampData(x, depth + 1));
  if (typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).slice(0, 30).map(([k, x]) => [k, clampData(x, depth + 1)]),
    );
  }
  return undefined;
}

export async function POST(req: Request) {
  let body: { template?: string; to?: string; data?: Record<string, unknown>; companyId?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const name = String(body.template || '') as TemplateName;
  const policy = POLICY[name];
  const to = String(body.to || '').trim().toLowerCase();
  if (!policy) {
    return NextResponse.json({ error: 'Unknown or restricted template.' }, { status: 400 });
  }
  if (!EMAIL_RE.test(to) || to.length > 254) {
    return NextResponse.json({ error: 'A valid recipient is required.' }, { status: 400 });
  }

  // Admin-only templates: a signed-in non-admin is refused; staff pass; the
  // anonymous fallback is limited to the company's own domain below.
  const access = await requireAccess({ companyId: body.companyId, admin: policy.admin });
  if (!access.ok) return access.response;
  const { actor, companyId } = access;
  if (!companyId && actor.kind !== 'staff') {
    return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  }

  // Recipient restrictions.
  if (companyId && actor.kind !== 'staff') {
    const ws = await loadWorkspace(companyId).catch(() => null);
    const users = ws?.state.users ?? [];
    const domains = new Set(
      [ws?.state.company?.domain, ...(ws?.state.company?.setup?.domainSelfJoin?.domains ?? [])]
        .map((d) => String(d || '').toLowerCase().replace(/^@/, ''))
        .filter(Boolean),
    );
    const member = users.some((u) => u.email?.toLowerCase() === to && u.status !== 'deactivated');
    const onDomain = domains.has(domainOf(to));
    const allowed =
      (policy.recipients === 'member' && member) ||
      onDomain ||
      (policy.recipients === 'invite' && actor.kind === 'user') ||
      // A signed-in user can always email themselves (fresh signup, no stored
      // workspace yet).
      (actor.kind === 'user' && actor.session.email.toLowerCase() === to);
    if (!allowed) {
      return NextResponse.json({ error: 'That recipient is not part of this company.' }, { status: 403 });
    }
  }

  if (overLimit(`c:${companyId || 'staff'}`, COMPANY_PER_HOUR) || overLimit(`r:${to}`, RECIPIENT_PER_HOUR)) {
    return NextResponse.json({ error: 'Too many emails — try again later.' }, { status: 429 });
  }

  const data = (clampData(body.data ?? {}) ?? {}) as Record<string, unknown>;
  if (name === 'invite') {
    // Never trust a client-supplied link: always our own /join page.
    const q = new URLSearchParams({ email: to });
    if (companyId) q.set('company', companyId);
    data.joinUrl = `${APP_BASE_URL}/join?${q.toString()}`;
  }

  const result = await sendTemplateEmail(name, to, data, { escapeHtml: !SELF_ESCAPING.has(name) });
  console.info('[email] send', {
    template: name,
    company: companyId || null,
    actor: actor.kind === 'user' ? actor.session.sub : actor.kind,
    sent: result.sent,
  });
  return NextResponse.json(result);
}
