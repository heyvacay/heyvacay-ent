import { NextResponse } from 'next/server';
import { claimCollectionItem } from '@/lib/workspaceStore.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Budget Guard email idempotency. Every admin browser runs the guard, so the
 * same "over budget" alert can be computed on several devices at once. Before
 * emailing, the browser claims each alert key here; only the first claim for a
 * key wins (conditional write in the company's partition), so an alert is
 * emailed once per budget, per period, per threshold, per recipient.
 *
 *   POST { companyId, keys: string[] } → { claimed: string[] }
 */
const KEY_RE = /^[A-Za-z0-9_.@+-]{1,64}:\d{4}(?:-Q[1-4]|-\d{2})?:(?:pct80|pct100|pace):[^\s:]{3,200}$/;

export async function POST(req: Request) {
  let body: { companyId?: string; keys?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '');
  const keys = Array.isArray(body.keys)
    ? [...new Set(body.keys.map(String).filter((k) => KEY_RE.test(k)))].slice(0, 50)
    : [];
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;

  const at = new Date().toISOString();
  const claimed: string[] = [];
  for (const k of keys) {
    if (await claimCollectionItem(companyId, 'budgetalert', k, { key: k, at })) claimed.push(k);
  }
  return NextResponse.json({ claimed });
}
