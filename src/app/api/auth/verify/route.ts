import { NextResponse } from 'next/server';
import { getIdentity, patchIdentity, emailKey } from '@/lib/auth/identityStore.server';
import { tokenMatches } from '@/lib/auth/session.server';
import { accountOf, issueSession } from '@/lib/auth/account.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_TRIES = 5;

/**
 * Confirm the email-verification code from /api/auth/register (or /resend),
 * mark the identity verified, and issue the session cookie. Body: { email, code }.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  const email = emailKey(String(body.email ?? ''));
  const code = String(body.code ?? '').trim();
  if (!email || !code) {
    return NextResponse.json({ error: 'Email and code are required.' }, { status: 400 });
  }

  const identity = await getIdentity(email);
  const INVALID = { error: 'That code is invalid or has expired.' };
  if (!identity || identity.status === 'disabled') {
    return NextResponse.json(INVALID, { status: 400 });
  }
  // An already-verified account signs in with its password — a verify call
  // must never mint a session without a valid code (this used to re-issue a
  // session for ANY verified email, i.e. account takeover by email address).
  if (identity.emailVerified && !identity.verifyTokenHash) {
    return NextResponse.json(
      { error: 'This email is already verified. Sign in with your password.', alreadyVerified: true },
      { status: 400 },
    );
  }
  if (!tokenMatches(code, identity.verifyTokenHash, identity.verifyExpiresAt)) {
    // Brute-force guard: a 6-digit code gets MAX_TRIES guesses, then it is
    // burned and a new one must be requested.
    const tries = (identity.failedLogins ?? 0) + 1;
    await patchIdentity(email, {
      failedLogins: tries,
      ...(tries >= MAX_TRIES ? { verifyTokenHash: undefined, verifyExpiresAt: undefined } : {}),
    });
    return NextResponse.json(
      tries >= MAX_TRIES ? { error: 'Too many attempts. Request a new code.' } : INVALID,
      { status: tries >= MAX_TRIES ? 429 : 400 },
    );
  }

  const updated = await patchIdentity(email, {
    emailVerified: true,
    verifyTokenHash: undefined,
    verifyExpiresAt: undefined,
    failedLogins: 0,
    lockedUntil: undefined,
  });
  if (!updated) {
    return NextResponse.json({ error: 'Could not verify. Try again.' }, { status: 500 });
  }

  await issueSession(updated);
  return NextResponse.json({ ok: true, account: accountOf(updated) });
}
