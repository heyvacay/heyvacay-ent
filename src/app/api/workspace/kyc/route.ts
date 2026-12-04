import { NextResponse } from 'next/server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { maskSsn, saveKycSecret } from '@/lib/workspaceSecrets.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Store the Net-30 KYC secrets (owner SSN, Tax ID) server-side only.
 *   POST { companyId, ssn, taxId } → { ok, ssnMasked }
 * The billing page calls this first and then saves the KYC into the workspace
 * with the MASKED SSN, so the full number never sits in any browser's
 * workspace copy. Admins of the company or HeyVacay staff only.
 */
export async function POST(req: Request) {
  let body: { companyId?: string; ssn?: string; taxId?: string };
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

  const ssn = String(body.ssn ?? '').replace(/\D/g, '');
  const taxId = String(body.taxId ?? '').trim().slice(0, 40);
  if (ssn.length !== 9) {
    return NextResponse.json({ error: 'Enter the full 9-digit SSN.' }, { status: 400 });
  }
  await saveKycSecret(access.companyId, { ssn, ...(taxId ? { taxId } : {}) });
  return NextResponse.json({ ok: true, ssnMasked: maskSsn(ssn) });
}
