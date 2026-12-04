import { NextResponse } from 'next/server';
import { loadCollection, saveCollection } from '@/lib/workspaceStore.server';
import type { TravelEvent } from '@/lib/events';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Per-company events sync. Events live in the same company partition as the
 * rest of the workspace, under the `event#` prefix (so they don't collide with
 * users/bookings/etc.).
 *   GET  /api/workspace/events?companyId=... → that company's events
 *   POST /api/workspace/events { companyId, events } → replace them
 */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId') || '';
  if (!companyId) {
    return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  }
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;
  try {
    const events = await loadCollection<TravelEvent>(companyId, 'event');
    return NextResponse.json({ events });
  } catch {
    return NextResponse.json({ events: [] });
  }
}

/** Whole-list saves are retired (events sync per record through /api/sync);
 *  an outdated tab is told to reload instead of overwriting newer changes. */
export async function POST() {
  return NextResponse.json(
    { error: 'This page is out of date — reload to keep saving.', reload: true },
    { status: 409 },
  );
}
