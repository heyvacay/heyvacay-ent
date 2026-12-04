import { NextResponse } from 'next/server';
import { STRIPE } from '@/lib/config.server';
import { stripeConfigured, ensureCustomer, createSetupIntent } from '@/lib/stripe.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { loadCardSecret, saveCardSecret } from '@/lib/workspaceSecrets.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Begin saving a company card: ensure a Stripe Customer for the company and
 * create a SetupIntent (usage=off_session). Returns the client secret for
 * Stripe Elements to confirm. When Stripe isn't configured (no secret key),
 * returns { configured: false } so the UI falls back to the demo card form.
 *
 * Company admins (or HeyVacay staff) only. The Stripe customer id is kept
 * server-side (secret#card) — any customerId in the body is ignored, so a
 * caller can't attach a card to another company's Stripe customer.
 *
 * Body: { companyId, companyName?, email? }
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    /* empty ok */
  }
  const access = await requireAccess({
    companyId: body.companyId ? String(body.companyId) : null,
    strict: true,
    admin: true,
    requireCompany: true,
  });
  if (!access.ok) return access.response;
  if (!stripeConfigured()) {
    return NextResponse.json({ configured: false });
  }
  const companyId = access.companyId;
  try {
    const secret = await loadCardSecret(companyId);
    const customerId = await ensureCustomer(companyId, {
      customerId: secret?.customerId,
      name: body.companyName ? String(body.companyName).slice(0, 200) : undefined,
      email: body.email ? String(body.email).slice(0, 200) : undefined,
    });
    if (customerId !== secret?.customerId) await saveCardSecret(companyId, { customerId });
    const si = await createSetupIntent(customerId);
    return NextResponse.json({
      configured: true,
      clientSecret: si.client_secret,
      publishableKey: STRIPE.publishableKey,
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
