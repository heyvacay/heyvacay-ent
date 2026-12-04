import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { hashPassword, passwordProblem } from '@/lib/auth/password.server';
import { getIdentity, putIdentity, emailKey, type Identity } from '@/lib/auth/identityStore.server';
import { newCode, hashToken } from '@/lib/auth/session.server';
import { sendTemplateEmail } from '@/lib/email.server';
import { loadWorkspace } from '@/lib/workspaceStore.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIFY_TTL_MS = 10 * 60 * 1000;

/**
 * Register a new enterprise account owner (the admin who created a company in
 * the signup flow). Creates the credential record UNVERIFIED and emails a
 * 6-digit code; a session is only issued once /api/auth/verify confirms the
 * code. Joining an existing company happens through an invite, not here.
 *
 * The role and user id are NOT taken from the request: if the company's
 * workspace already exists, the email must belong to an active member of it
 * and the login gets that member's id and role; otherwise this is a brand-new
 * company and the registrant is its owner (admin). (Previously anyone could
 * register into any existing company id as an admin.)
 *
 * Body: { email, password, firstName, lastName, companyId, accountKey? }
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  const email = emailKey(String(body.email ?? ''));
  const password = String(body.password ?? '');
  const firstName = String(body.firstName ?? '').trim();
  const lastName = String(body.lastName ?? '').trim();
  const companyId = String(body.companyId ?? '').trim();
  const accountKey = body.accountKey ? String(body.accountKey) : undefined;

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
  }
  const pwErr = passwordProblem(password);
  if (pwErr) return NextResponse.json({ error: pwErr }, { status: 400 });
  if (!firstName || !lastName) {
    return NextResponse.json({ error: 'First and last name are required.' }, { status: 400 });
  }
  if (!companyId) {
    return NextResponse.json({ error: 'Missing company.' }, { status: 400 });
  }

  // Who is this person in the company they're registering into?
  let role = 'admin';
  let memberId = '';
  const ws = await loadWorkspace(companyId).catch(() => null);
  if (ws?.state) {
    const member = (ws.state.users ?? []).find(
      (u) => (u.email || '').trim().toLowerCase() === email && u.status !== 'deactivated',
    );
    if (!member) {
      return NextResponse.json(
        { error: 'This company already exists. Ask its admin to invite you.' },
        { status: 403 },
      );
    }
    role = member.role === 'admin' || member.superAdmin ? 'admin' : member.role || 'employee';
    memberId = member.id;
  }

  const existing = await getIdentity(email);
  if (existing && existing.status === 'disabled') {
    return NextResponse.json(
      { error: 'This account has been deactivated. Contact your administrator.' },
      { status: 403 },
    );
  }
  if (existing && existing.passwordHash && existing.status !== 'invited') {
    // Already a real account — don't let a second signup silently overwrite it.
    return NextResponse.json(
      { error: 'An account with this email already exists. Sign in instead.', exists: true },
      { status: 409 },
    );
  }

  const code = newCode();
  // New company: the owner is the workspace's seeded admin ('u_admin').
  const userId =
    memberId || (ws?.state ? '' : 'u_admin') || existing?.userId || `u_${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();

  const identity: Identity = {
    email,
    userId,
    companyId,
    accountKey,
    firstName,
    lastName,
    role,
    passwordHash: await hashPassword(password),
    emailVerified: false,
    status: 'active',
    verifyTokenHash: hashToken(code),
    verifyExpiresAt: Date.now() + VERIFY_TTL_MS,
    failedLogins: 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await putIdentity(identity);

  await sendTemplateEmail('verifyCode', email, { code });

  // Never leak whether the code "sent" vs previewed; the client just prompts for it.
  return NextResponse.json({ ok: true, needsVerify: true, email });
}
