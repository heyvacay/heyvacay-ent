import { NextResponse } from 'next/server';
import { loadWorkspace, saveWorkspace } from '@/lib/workspaceStore.server';
import type { AppState } from '@/lib/types';
import { requireAccess } from '@/lib/auth/tenant.server';
import { redactWorkspace, sanitizeIncomingWorkspace } from '@/lib/workspaceSecrets.server';
import { syncDomainClaims } from '@/lib/auth/domainJoin.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Per-company workspace sync.
 *   GET  /api/workspace?companyId=... → the shared workspace (or null)
 *   POST /api/workspace { companyId, state, role } → persist it (normalized)
 * Powers multi-device sync: every device that signs into a company loads and
 * writes the same server-side workspace instead of per-browser localStorage.
 *
 * Secrets never travel in the workspace: GET returns a redacted copy (masked
 * SSN, no card ids, no Tax ID for non-admins) and POST moves secrets into the
 * server-only store and stops non-admins changing billing or privileges (see
 * workspaceSecrets.server.ts).
 */
export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId') || '';
  if (!companyId) {
    return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  }
  const access = await requireAccess({ companyId });
  if (!access.ok) return access.response;
  try {
    const data = await loadWorkspace(companyId);
    if (!data) return NextResponse.json({ data: null });
    return NextResponse.json(
      { data: { ...data, state: redactWorkspace(data.state, access.actor) } },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json({ data: null });
  }
}

export async function POST(req: Request) {
  let body: { companyId?: string; state?: AppState; role?: 'admin' | 'booker' | 'employee' };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '');
  if (!companyId || !body.state) {
    return NextResponse.json({ error: 'companyId and state are required.' }, { status: 400 });
  }
  const access = await requireAccess({ companyId });
  if (!access.ok) return access.response;
  try {
    const stored = await loadWorkspace(companyId).catch(() => null);
    const state = await sanitizeIncomingWorkspace(companyId, body.state, stored?.state ?? null, access.actor);
    // People are never deleted (only deactivated), so a member the server has
    // but this browser doesn't — someone who just joined or was added from
    // another device — is kept instead of being wiped by a stale full save.
    if (stored?.state?.users?.length) {
      const incoming = new Set((state.users ?? []).map((u) => u.id));
      const missing = stored.state.users.filter((u) => !incoming.has(u.id));
      if (missing.length) state.users = [...(state.users ?? []), ...missing];
    }
    await saveWorkspace(companyId, { state, role: body.role || 'admin' });
    // Domain self-join: claim / switch the company's join domains to match.
    await syncDomainClaims(companyId, state, access.actor).catch((err) =>
      console.warn('[domain-join] sync failed', (err as Error)?.message),
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = (err as Error)?.message || 'Save failed.';
    return NextResponse.json({ error: msg }, { status: /different company/i.test(msg) ? 409 : 500 });
  }
}
