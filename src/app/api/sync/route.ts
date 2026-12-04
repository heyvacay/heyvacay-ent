import { NextResponse } from 'next/server';
import type { AppState } from '@/lib/types';
import { requireAccess, actorIsPrivileged, type Actor } from '@/lib/auth/tenant.server';
import { redactWorkspace, sanitizeIncomingWorkspace } from '@/lib/workspaceSecrets.server';
import { isDemoCompany, isDemoRecord } from '@/lib/tenantGuard';
import { SCHEMAS, type DocSchema } from '@/lib/sync/schemas';
import { applyOps, currentRev, readSnapshot, type OpGuard } from '@/lib/sync/server';
import { applyOp, fieldKey, parseKey, type Op } from '@/lib/sync/units';
import { loadWorkspace } from '@/lib/workspaceStore.server';
import { syncDomainClaims } from '@/lib/auth/domainJoin.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Multi-device sync (see src/lib/sync).
 *   GET  ?doc=workspace|events|crm&id=<companyId>&rev=<n>
 *        → { rev, same: true } when nothing changed since rev n,
 *          else { rev, units, ord } (the whole document, redacted per caller)
 *   POST { doc, id, ops: Op[] } → { rev, results }
 *
 * workspace / events: the company's members (same rules as every company
 * route). crm: HeyVacay staff only.
 */

const MAX_OPS = 400;

type Ctx = { schema: DocSchema; pk: string; actor: Actor; companyId: string };

async function resolve(doc: string, id: string): Promise<Ctx | NextResponse> {
  const schema = SCHEMAS[doc];
  if (!schema) return NextResponse.json({ error: 'Unknown document.' }, { status: 400 });
  if (doc === 'crm') {
    const access = await requireAccess({ staffOnly: true });
    if (!access.ok) return access.response;
    return { schema, pk: 'crm', actor: access.actor, companyId: '' };
  }
  if (!id) return NextResponse.json({ error: 'id is required.' }, { status: 400 });
  const access = await requireAccess({ companyId: id });
  if (!access.ok) return access.response;
  return { schema, pk: id, actor: access.actor, companyId: id };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const ctx = await resolve(url.searchParams.get('doc') || '', url.searchParams.get('id') || '');
  if (ctx instanceof NextResponse) return ctx;
  const known = url.searchParams.get('rev');
  const headers = { 'Cache-Control': 'no-store' };
  try {
    if (known !== null && known !== '') {
      const rev = await currentRev(ctx.pk);
      if (String(rev) === known) return NextResponse.json({ rev, same: true }, { headers });
    }
    const snap = await readSnapshot(ctx.schema, ctx.pk);
    if (ctx.schema.name === 'workspace') {
      const billingKey = fieldKey('billing');
      if (snap.units[billingKey]) {
        const red = redactWorkspace({ billing: snap.units[billingKey] } as unknown as AppState, ctx.actor);
        snap.units[billingKey] = red.billing;
      }
    }
    return NextResponse.json(snap, { headers });
  } catch (err) {
    console.error('[sync] read failed:', (err as Error)?.message);
    return NextResponse.json({ error: 'Could not load.' }, { status: 503 });
  }
}

function workspaceGuard(ctx: Ctx): OpGuard {
  const { companyId, actor } = ctx;
  return async (op, current) => {
    const p = parseKey(op.k);
    if (!p) return null;
    // A real company can never hold the demo company's seeded records.
    if (p.kind === 'c' && !isDemoCompany(companyId) && isDemoRecord(p.collection, p.id)) return null;

    if (p.kind === 'f' && p.field === 'billing') {
      if (!actorIsPrivileged(actor)) return null;
      const merged = applyOp(current, op);
      if (merged === undefined) return null;
      // Secrets (full SSN, card ids) go to the server-only store; masked here.
      const st = await sanitizeIncomingWorkspace(
        companyId,
        { billing: merged } as unknown as AppState,
        { billing: current } as unknown as AppState,
        actor,
      );
      return { k: op.k, t: 'put', v: st.billing };
    }

    if (p.kind === 'c' && p.collection === 'users') {
      if (op.t === 'del') return actorIsPrivileged(actor) ? op : null;
      if (actor.kind === 'user' && !actor.admin) {
        const merged = applyOp(current, op);
        if (!merged) return null;
        // Non-admins can't grant roles / admin powers (to anyone, incl. themselves).
        const st = await sanitizeIncomingWorkspace(
          companyId,
          { users: [merged] } as unknown as AppState,
          { users: current ? [current] : [] } as unknown as AppState,
          actor,
        );
        return { k: op.k, t: 'put', v: st.users[0], ...(op.t === 'put' && op.o !== undefined ? { o: op.o } : {}) };
      }
    }
    return op;
  };
}

export async function POST(req: Request) {
  let body: { doc?: string; id?: string; ops?: Op[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const ctx = await resolve(String(body.doc || ''), String(body.id || ''));
  if (ctx instanceof NextResponse) return ctx;
  const ops = Array.isArray(body.ops) ? body.ops.slice(0, MAX_OPS) : [];
  try {
    const guard = ctx.schema.name === 'crm' ? undefined : workspaceGuard(ctx);
    const out = await applyOps(ctx.schema, ctx.pk, ops, guard);
    // Company settings changed → keep the domain self-join claims in line.
    if (ctx.schema.name === 'workspace' && ops.some((o) => o?.k === fieldKey('company'))) {
      const ws = await loadWorkspace(ctx.companyId).catch(() => null);
      if (ws?.state) {
        await syncDomainClaims(ctx.companyId, ws.state, ctx.actor).catch((err) =>
          console.warn('[domain-join] sync failed', (err as Error)?.message),
        );
      }
    }
    return NextResponse.json(out);
  } catch (err) {
    console.error('[sync] write failed:', (err as Error)?.message);
    return NextResponse.json({ error: 'Could not save.' }, { status: 503 });
  }
}
