import { NextResponse } from 'next/server';
import {
  loadCollection,
  loadRecord,
  putCollectionItem,
  saveCollection,
  saveRecord,
} from '@/lib/workspaceStore.server';
import type { Rep, SalesCompany } from '@/lib/crm';
import { requireAccess } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Shared CRM / Nova sales book — one tenant-wide partition ("crm") so every rep
 * and device sees the same accounts, reps and commission settings. The signed-in
 * rep identity stays per-device (localStorage), not here.
 *   sk layout: salescompany#<id>, rep#<name>, settings#root (commission + approvals)
 *
 * Access: this is HeyVacay-internal. Customer sessions can't read it. The only
 * outside write is the self-signup push, which may INSERT its own company
 * record (never update one, never touch reps / commission). Anonymous callers
 * (Nova until reps sign in, and the public /sign contract page) keep full
 * access only while ENT_REQUIRE_AUTH is off.
 */
const CRM_PK = 'crm';

interface CrmSettings {
  commission?: unknown;
  commissionApprovals?: unknown[];
}

export async function GET() {
  const access = await requireAccess({ staffOnly: true });
  if (!access.ok) return access.response;
  try {
    const [companies, reps, settings] = await Promise.all([
      loadCollection<SalesCompany>(CRM_PK, 'salescompany'),
      loadCollection<Rep>(CRM_PK, 'rep'),
      loadRecord<CrmSettings>(CRM_PK, 'settings'),
    ]);
    // null settings + empty collections = nothing stored yet.
    const empty = companies.length === 0 && reps.length === 0 && !settings;
    return NextResponse.json({
      data: empty
        ? null
        : {
            companies,
            reps,
            commission: settings?.commission ?? null,
            commissionApprovals: settings?.commissionApprovals ?? [],
          },
    });
  } catch {
    return NextResponse.json({ data: null });
  }
}

export async function POST(req: Request) {
  let body: {
    companies?: SalesCompany[];
    reps?: Rep[];
    commission?: unknown;
    commissionApprovals?: unknown[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const access = await requireAccess();
  if (!access.ok) return access.response;
  const actor = access.actor;
  if (actor.kind === 'user') {
    const own = actor.session.companyId;
    const list = Array.isArray(body.companies) ? body.companies : [];
    if (
      'reps' in body ||
      'commission' in body ||
      'commissionApprovals' in body ||
      list.length !== 1 ||
      !list[0] ||
      typeof list[0].id !== 'string' ||
      list[0].id !== own
    ) {
      return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
    }
    const existing = await loadCollection<SalesCompany>(CRM_PK, 'salescompany').catch(() => []);
    if (existing.some((c) => c.id === list[0].id)) {
      return NextResponse.json({ ok: true, existed: true });
    }
    await putCollectionItem(CRM_PK, 'salescompany', list[0].id, list[0]);
    return NextResponse.json({ ok: true });
  }
  try {
    // UPSERT only: each device sends the companies/reps it has, and the server
    // adds or updates them — it never deletes ones a device doesn't know about.
    // (A whole-list replace let a browser that hadn't seen a new company — e.g.
    // a self-signup from another computer — wipe it from the shared book.)
    const companies = Array.isArray(body.companies) ? body.companies.filter((c) => c && typeof c.id === 'string' && c.id) : [];
    const reps = Array.isArray(body.reps) ? body.reps.filter((r) => r && typeof r.name === 'string' && r.name) : [];
    await Promise.all([
      ...companies.map((c) => putCollectionItem(CRM_PK, 'salescompany', c.id, c)),
      ...reps.map((r) => putCollectionItem(CRM_PK, 'rep', r.name, r)),
    ]);
    // Settings only when this request actually carries them (a signup push
    // must not reset commission settings).
    if ('commission' in body || 'commissionApprovals' in body) {
      const prev = (await loadRecord<CrmSettings>(CRM_PK, 'settings')) ?? {};
      await saveRecord(CRM_PK, 'settings', {
        commission: 'commission' in body ? body.commission ?? null : prev.commission ?? null,
        commissionApprovals:
          'commissionApprovals' in body ? body.commissionApprovals ?? [] : prev.commissionApprovals ?? [],
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error)?.message || 'Save failed.' }, { status: 500 });
  }
}

/** Explicit removal (POST is upsert-only): DELETE /api/crm?rep=<name>. */
export async function DELETE(req: Request) {
  const access = await requireAccess({ staffOnly: true });
  if (!access.ok) return access.response;
  const rep = new URL(req.url).searchParams.get('rep') || '';
  if (!rep) return NextResponse.json({ error: 'rep is required.' }, { status: 400 });
  try {
    const reps = await loadCollection<Rep>(CRM_PK, 'rep');
    await saveCollection<Rep>(CRM_PK, 'rep', reps.filter((r) => r.name !== rep), (r) => r.name);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error)?.message || 'Delete failed.' }, { status: 500 });
  }
}
