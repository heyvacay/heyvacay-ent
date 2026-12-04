import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { hashPassword, passwordProblem } from '@/lib/auth/password.server';
import { getIdentity, putIdentity, emailKey, type Identity } from '@/lib/auth/identityStore.server';
import { newCode, hashToken } from '@/lib/auth/session.server';
import { sendTemplateEmail } from '@/lib/email.server';
import { findJoinTarget } from '@/lib/auth/domainJoin.server';
import { emailDomain, isFreeMailDomain } from '@/lib/auth/domainJoin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIFY_TTL_MS = 10 * 60 * 1000;

const NO_COMPANY =
  'We couldn’t find a company on HeyVacay for this email. Ask your travel admin to invite you, or set up your company.';

/**
 * Employee sign-up: join an existing company with a work email.
 *
 *   GET  ?email=…[&company=…] → { company: { name, via } } | { company: null, freeMail? }
 *        (lets the page say "Acme is on HeyVacay" before the person types more)
 *   POST { email, password, firstName, lastName, title?, department?, company? }
 *        → { ok, needsVerify, email, companyName }
 *
 * The company is resolved on the server — an invite (the email is on the
 * company's member list; `company` is only a hint from the invite link) or a
 * proven self-join domain (see lib/auth/domainJoin*). Nothing is added to the
 * company until /api/auth/verify confirms the emailed code; the new member is
 * always a plain employee unless an admin invited them with another role.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const email = emailKey(url.searchParams.get('email') || '');
  const hint = (url.searchParams.get('company') || '').trim() || undefined;
  if (!EMAIL_RE.test(email)) return NextResponse.json({ company: null });
  if (isFreeMailDomain(emailDomain(email)) && !hint) {
    return NextResponse.json({ company: null, freeMail: true });
  }
  const target = await findJoinTarget(email, hint).catch(() => null);
  return NextResponse.json(
    { company: target ? { name: target.companyName, via: target.via } : null },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const email = emailKey(String(body.email ?? ''));
  const password = String(body.password ?? '');
  const firstName = String(body.firstName ?? '').trim().slice(0, 60);
  const lastName = String(body.lastName ?? '').trim().slice(0, 60);
  const title = String(body.title ?? '').trim().slice(0, 80);
  const department = String(body.department ?? '').trim().slice(0, 80);
  const hint = String(body.company ?? '').trim() || undefined;

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'Enter a valid work email address.' }, { status: 400 });
  }
  const pwErr = passwordProblem(password);
  if (pwErr) return NextResponse.json({ error: pwErr }, { status: 400 });
  if (!firstName || !lastName) {
    return NextResponse.json({ error: 'First and last name are required.' }, { status: 400 });
  }

  const target = await findJoinTarget(email, hint).catch(() => null);
  if (!target) {
    return NextResponse.json(
      {
        error: isFreeMailDomain(emailDomain(email))
          ? 'Use your work email — personal addresses can’t join a company.'
          : NO_COMPANY,
        noCompany: true,
      },
      { status: 404 },
    );
  }

  const existing = await getIdentity(email);
  if (existing?.status === 'disabled') {
    return NextResponse.json(
      { error: 'This account has been deactivated. Contact your administrator.' },
      { status: 403 },
    );
  }
  if (existing && existing.passwordHash && existing.emailVerified && existing.status !== 'invited') {
    return NextResponse.json(
      { error: 'An account with this email already exists. Sign in instead.', exists: true },
      { status: 409 },
    );
  }
  // An unverified login for ANOTHER company can't be silently moved here.
  if (existing && existing.emailVerified && existing.companyId && existing.companyId !== target.companyId) {
    return NextResponse.json(
      { error: 'This email already belongs to another HeyVacay account. Sign in instead.', exists: true },
      { status: 409 },
    );
  }

  const member = target.member;
  const role = member ? (member.role === 'admin' || member.superAdmin ? 'admin' : member.role || 'employee') : 'employee';
  const userId = member?.id || (existing?.companyId === target.companyId ? existing.userId : '') || `u_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const code = newCode();
  const now = new Date().toISOString();

  const identity: Identity = {
    email,
    userId,
    companyId: target.companyId,
    accountKey: `hv_ent_acct_${target.companyId}`,
    firstName,
    lastName,
    role,
    passwordHash: await hashPassword(password),
    emailVerified: false,
    status: 'active',
    verifyTokenHash: hashToken(code),
    verifyExpiresAt: Date.now() + VERIFY_TTL_MS,
    failedLogins: 0,
    pendingJoin: { name: `${firstName} ${lastName}`.trim(), title, department, via: target.via },
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await putIdentity(identity);
  await sendTemplateEmail('verifyCode', email, { code, company: target.companyName });

  return NextResponse.json({ ok: true, needsVerify: true, email, companyName: target.companyName });
}
