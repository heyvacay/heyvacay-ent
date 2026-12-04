'use client';

/**
 * Workspace-specific sync helpers (client). The store owns the engine; these
 * turn an AppState into units and back, and send one-off changes (Nova actions,
 * a new company's first copy) straight to the server.
 */
import type { AppState } from '@/lib/types';
import { belongsTo, DEMO_COMPANY_ID, isDemoCompany, stripDemoRecords } from '@/lib/tenantGuard';
import { WORKSPACE_SCHEMA, fromUnits, sortKeysFor, toUnits } from './schemas';
import { diffUnits, mergeUnits, same, type Op, type Units } from './units';
import { fetchSnapshot, sendOps } from './client';

/** The server document a workspace syncs with: its company id, or the shared
 *  demo company for the default demo login. null = local only (the "fresh
 *  company" sandbox). */
export function syncIdFor(activeAccountId: string | null | undefined, experience: 'demo' | 'fresh'): string | null {
  if (activeAccountId) return activeAccountId;
  return experience === 'fresh' ? null : DEMO_COMPANY_ID;
}

/** A workspace's synced units (never another company's demo records). */
export function workspaceUnits(state: AppState): Units {
  const clean = isDemoCompany(state.company?.id) ? state : stripDemoRecords(state);
  return toUnits(WORKSPACE_SCHEMA, clean as unknown as Record<string, unknown>);
}

export function workspaceSortKeys(state: AppState, ord: Record<string, number>, newKeys: Set<string>) {
  return sortKeysFor(WORKSPACE_SCHEMA, state as unknown as Record<string, unknown>, ord, newKeys);
}

/**
 * Merge a server copy into the on-screen workspace: records/settings this
 * device hasn't changed take the server's value; ones it has keep the local
 * edit. Device-only state (who you're viewing as) is kept. Returns `cur`
 * itself when nothing changes.
 */
export function mergeWorkspace(
  cur: AppState,
  base: Units,
  remote: Units,
  ord: Record<string, number>,
  finish: (s: AppState) => AppState = (s) => s,
): AppState {
  // Defaults get filled in locally (`finish`, e.g. a missing setup block).
  // Fill the same defaults into every copy before comparing, so a default never
  // counts as a local edit that would overwrite real data elsewhere.
  const fill = (u: Units) =>
    workspaceUnits(finish(fromUnits(WORKSPACE_SCHEMA, u, cur as unknown as Record<string, unknown>, ord) as unknown as AppState));
  const local = workspaceUnits(cur);
  const merged = mergeUnits(fill(base), workspaceUnits(finish(cur)), fill(remote));
  if (same(merged, local)) return cur;
  let next = fromUnits(WORKSPACE_SCHEMA, merged, cur as unknown as Record<string, unknown>, ord) as unknown as AppState;
  next = finish(next);
  if (!next.users?.some((u) => u.id === next.activeUserId)) {
    next = { ...next, activeUserId: next.users?.find((u) => u.id === 'u_admin')?.id ?? next.users?.[0]?.id ?? next.activeUserId };
  }
  return next;
}

/** Write a whole new workspace to the server (a company's first copy). */
export function seedWorkspace(companyId: string, state: AppState): Promise<boolean> {
  if (!belongsTo(state, companyId)) return Promise.resolve(false);
  return sendOps('workspace', companyId, diffUnits({}, workspaceUnits(state)));
}

/** Change one company's workspace from outside it (e.g. Nova approving KYC):
 *  `fn` gets the server's current copy and returns the new one; only the
 *  differences are sent. */
export async function updateWorkspace(
  companyId: string,
  fn: (s: AppState) => AppState | null,
  fallback: () => AppState,
): Promise<AppState | null> {
  const snap = await fetchSnapshot('workspace', companyId);
  const exists = !!snap && Object.keys(snap.units).length > 0;
  const before = exists
    ? (fromUnits(WORKSPACE_SCHEMA, snap!.units, fallback() as unknown as Record<string, unknown>, snap!.ord) as unknown as AppState)
    : fallback();
  const after = fn(before);
  if (!after) return null;
  const ops: Op[] = diffUnits(exists ? workspaceUnits(before) : {}, workspaceUnits(after));
  await sendOps('workspace', companyId, ops);
  return after;
}

/** Read a company's workspace from the server once (Nova views). */
export async function readWorkspace(companyId: string, fallback: () => AppState): Promise<AppState | null> {
  const snap = await fetchSnapshot('workspace', companyId);
  if (!snap || !Object.keys(snap.units).length) return null;
  return fromUnits(WORKSPACE_SCHEMA, snap.units, fallback() as unknown as Record<string, unknown>, snap.ord) as unknown as AppState;
}
