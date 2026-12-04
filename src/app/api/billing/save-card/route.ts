import { NextResponse } from 'next/server';
import {
  stripeConfigured,
  getSetupIntent,
  getPaymentMethod,
  setDefaultPaymentMethod,
} from '@/lib/stripe.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { loadCardSecret, saveCardSecret } from '@/lib/workspaceSecrets.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Finish saving a company card after Stripe Elements confirms the SetupIntent.
 * Reads the attached payment method, makes it the customer's default, stores
 * the Stripe ids server-side (secret#card) and returns ONLY the display details
 * (brand, last4, expiry) for the workspace — the ids never reach a browser.
 *
 * Company admins (or HeyVacay staff) only, and the SetupIntent must belong to
 * this company's own Stripe customer.
 *
 * Body: { companyId, setupIntentId }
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
  const setupIntentId = String(body.setupIntentId ?? '').trim();
  if (!setupIntentId) {
    return NextResponse.json({ error: 'setupIntentId is required.' }, { status: 400 });
  }
  try {
    const secret = await loadCardSecret(companyId);
    const si = await getSetupIntent(setupIntentId);
    const customerId = typeof si.customer === 'string' ? si.customer : '';
    if (!secret?.customerId || customerId !== secret.customerId) {
      return NextResponse.json({ error: 'That card setup does not belong to this company.' }, { status: 403 });
    }
    const pmId = typeof si.payment_method === 'string' ? si.payment_method : null;
    if (si.status !== 'succeeded' || !pmId) {
      return NextResponse.json({ error: 'The card was not saved. Please try again.' }, { status: 400 });
    }
    const pm = await getPaymentMethod(pmId);
    await setDefaultPaymentMethod(customerId, pmId);
    await saveCardSecret(companyId, { customerId, paymentMethodId: pmId });
    return NextResponse.json({
      card: {
        customerId: '',
        paymentMethodId: '',
        brand: pm.card?.brand || 'card',
        last4: pm.card?.last4 || '',
        expMonth: pm.card?.exp_month,
        expYear: pm.card?.exp_year,
        savedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
