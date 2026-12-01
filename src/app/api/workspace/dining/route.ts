import { NextResponse } from 'next/server';
import { loadCollection, saveCollection } from '@/lib/workspaceStore.server';
import type { DiningReservation } from '@/lib/diningReservations';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PREFIX = 'dining';

/**
 * Per-company OpenTable reservations, stored in the company's workspace
 * partition under `dining#<id>` so the account team (Nova) and every device the
 * traveler uses see the same list.
 *   GET    /api/workspace/dining?companyId=...           → { reservations }
 *   POST   /api/workspace/dining { companyId, reservation } → upsert one
 *   DELETE /api/workspace/dining?companyId=...&id=...    → remove one
 * Writes are per-item merges (not a whole-list replace), so two travelers
 * booking from different browsers never overwrite each other.
 */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId') || '';
  if (!companyId) {
    return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  }
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;
  try {
    const reservations = await loadCollection<DiningReservation>(companyId, PREFIX);
    return NextResponse.json({ reservations });
  } catch {
    return NextResponse.json({ reservations: [] });
  }
}

export async function POST(req: Request) {
  let body: { companyId?: string; reservation?: DiningReservation };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '');
  const r = body.reservation;
  if (!companyId || !r || typeof r.id !== 'string' || !r.id) {
    return NextResponse.json({ error: 'companyId and reservation are required.' }, { status: 400 });
  }
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;
  try {
    const existing = await loadCollection<DiningReservation>(companyId, PREFIX);
    const next = [r, ...existing.filter((x) => x.id !== r.id)];
    await saveCollection(companyId, PREFIX, next);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error)?.message || 'Save failed.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const companyId = url.searchParams.get('companyId') || '';
  const id = url.searchParams.get('id') || '';
  if (!companyId || !id) {
    return NextResponse.json({ error: 'companyId and id are required.' }, { status: 400 });
  }
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;
  try {
    const existing = await loadCollection<DiningReservation>(companyId, PREFIX);
    await saveCollection(
      companyId,
      PREFIX,
      existing.filter((x) => x.id !== id)
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error)?.message || 'Delete failed.' }, { status: 500 });
  }
}
