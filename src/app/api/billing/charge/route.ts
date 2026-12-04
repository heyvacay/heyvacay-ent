import { NextResponse } from 'next/server';
import { stripeConfigured, chargeOffSession } from '@/lib/stripe.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { loadWorkspace } from '@/lib/workspaceStore.server';
import { loadCardSecret } from '@/lib/workspaceSecrets.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hard ceiling for one off-session charge (cents). Override per env. */
const MAX_CHARGE_CENTS = Number(process.env.ENT_MAX_CHARGE_CENTS) || 5_000_000; // $50,000

/**
 * Charge the saved company card off-session — e.g. auto-pay a booking on the
 * company card without prompting the traveler. Amount is in cents.
 *
 * Body: { companyId, amount, currency?, description?, idempotencyKey? }
 *
 * Company admins or HeyVacay staff only (never anonymous). The card is the one
 * saved for THIS company server-side — the caller can no longer name an
 * arbitrary Stripe customer / payment method.
 *
 * A card that requires authentication (SCA) throws; the message is returned so
 * the caller can ask the admin to re-authenticate the card.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const access = await requireAccess({
    companyId: body.companyId ? String(body.companyId) : null,
    strict: true,
    admin: true,
    requireCompany: true,
  });
  if (!access.ok) return access.response;
  if (!stripeConfigured()) {
    return NextResponse.json({ error: 'Stripe is not configured.' }, { status: 400 });
  }
  const companyId = access.companyId;
  const amount = Math.round(Number(body.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'A positive amount (cents) is required.' }, { status: 400 });
  }
  if (amount > MAX_CHARGE_CENTS) {
    return NextResponse.json({ error: 'Amount exceeds the per-charge limit.' }, { status: 400 });
  }
  const currency = String(body.currency || 'usd').toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) {
    return NextResponse.json({ error: 'Invalid currency.' }, { status: 400 });
  }

  const [ws, secret] = await Promise.all([loadWorkspace(companyId).catch(() => null), loadCardSecret(companyId)]);
  if (!ws?.state?.billing?.companyCard || !secret?.customerId || !secret.paymentMethodId) {
    return NextResponse.json({ error: 'No company card is saved for this company.' }, { status: 409 });
  }
  const idem = body.idempotencyKey ? String(body.idempotencyKey).slice(0, 200) : undefined;
  try {
    const pi = await chargeOffSession({
      customerId: secret.customerId,
      paymentMethodId: secret.paymentMethodId,
      amountCents: amount,
      currency,
      description: body.description ? String(body.description).slice(0, 300) : undefined,
      metadata: {
        companyId,
        ...(access.actor.kind === 'user' ? { userId: access.actor.session.sub } : { actor: access.actor.kind }),
      },
      idempotencyKey: idem ? `charge_${companyId}_${idem}` : undefined,
    });
    console.info('[billing] off-session charge', { companyId, amount, currency, pi: pi.id, status: pi.status });
    return NextResponse.json({ ok: pi.status === 'succeeded', status: pi.status, id: pi.id });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 402 });
  }
}
