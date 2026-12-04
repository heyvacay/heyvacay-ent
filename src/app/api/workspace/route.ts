import { NextResponse } from 'next/server';
import { loadWorkspace } from '@/lib/workspaceStore.server';
import { requireAccess } from '@/lib/auth/tenant.server';
import { redactWorkspace } from '@/lib/workspaceSecrets.server';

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

/**
 * Whole-workspace saves are retired: devices sync per record through /api/sync,
 * so one device's outdated copy can never overwrite another's changes. A tab
 * still running the old code gets told to reload.
 */
export async function POST() {
  return NextResponse.json(
    { error: 'This page is out of date — reload to keep saving.', reload: true },
    { status: 409 },
  );
}
