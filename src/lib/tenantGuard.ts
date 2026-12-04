/**
 * Tenant isolation guards for customer workspaces.
 *
 * Every real company's workspace must contain only that company's own data.
 * The demo company (Northwind Robotics, `SEED`) exists for walkthroughs and is
 * the ONLY workspace allowed to hold the seeded demo records.
 *
 * These helpers are used on both sides:
 *  - in the browser store, when loading / adopting / saving a workspace, and
 *  - on the server, before a workspace is persisted or returned,
 * so a bug anywhere upstream can't leak demo (or another company's) records
 * into a real account, and an already-contaminated workspace heals itself.
 */

import { SEED } from './seed';
import type { AppState } from './types';

export const DEMO_COMPANY_ID = SEED.company.id;

const ids = (list: { id: string }[] | undefined) => new Set((list ?? []).map((x) => x.id));

/** Ids of every seeded demo record, per collection. Seed ids are short fixed
 *  strings (bk_1, ex_3, u_dana…) that real records (uid(): 7 random chars) never use. */
const DEMO_IDS = {
  // The owner admin ('u_admin') is the template every new account starts from — keep it.
  users: new Set([...ids(SEED.users)].filter((id) => id !== 'u_admin')),
  bookings: ids(SEED.bookings),
  expenses: ids(SEED.expenses),
  points: ids(SEED.points),
  budgets: ids(SEED.budgets),
  tripPlans: ids(SEED.tripPlans),
  policyChangeRequests: ids(SEED.policyChangeRequests),
  expensePreApprovals: ids(SEED.expensePreApprovals),
  notifications: ids(SEED.notifications),
};
/** True for a seeded demo record id (e.g. collection 'bookings', id 'b1'). */
export function isDemoRecord(collection: string, id: string): boolean {
  const set = (DEMO_IDS as Record<string, Set<string>>)[collection];
  return !!set && set.has(id);
}

const DEMO_HISTORY = JSON.stringify(SEED.history ?? []);
const DEMO_AUTO_LOG = ids(SEED.autoPolicy?.log);

export function isDemoCompany(companyId: string | undefined | null): boolean {
  return !companyId || companyId === DEMO_COMPANY_ID;
}

/** True when a workspace snapshot belongs to the given company. */
export function belongsTo(state: Pick<AppState, 'company'> | null | undefined, companyId: string): boolean {
  return !!state?.company?.id && state.company.id === companyId;
}

/**
 * Remove every seeded demo record from a REAL company's workspace. The demo
 * company itself is returned untouched. Returns the same object when nothing
 * had to be removed (cheap to call on every load / save).
 */
export function stripDemoRecords<S extends Partial<AppState>>(state: S): S {
  if (!state || isDemoCompany(state.company?.id)) return state;
  let changed = false;
  const clean = <T extends { id: string }>(list: T[] | undefined, demo: Set<string>): T[] | undefined => {
    if (!list || !list.length) return list;
    const out = list.filter((x) => !demo.has(x.id));
    if (out.length !== list.length) changed = true;
    return out;
  };
  const next: S = {
    ...state,
    users: clean(state.users, DEMO_IDS.users),
    bookings: clean(state.bookings, DEMO_IDS.bookings),
    expenses: clean(state.expenses, DEMO_IDS.expenses),
    points: clean(state.points, DEMO_IDS.points),
    budgets: clean(state.budgets, DEMO_IDS.budgets),
    tripPlans: clean(state.tripPlans, DEMO_IDS.tripPlans),
    policyChangeRequests: clean(state.policyChangeRequests, DEMO_IDS.policyChangeRequests),
    expensePreApprovals: clean(state.expensePreApprovals, DEMO_IDS.expensePreApprovals),
    notifications: clean(state.notifications, DEMO_IDS.notifications),
  };
  if (state.history && state.history.length && JSON.stringify(state.history) === DEMO_HISTORY) {
    next.history = [];
    changed = true;
  }
  if (state.autoPolicy?.log?.some((l) => DEMO_AUTO_LOG.has(l.id))) {
    next.autoPolicy = undefined;
    changed = true;
  }
  // If the active user was a demo person, fall back to the owner / first user.
  const users = next.users ?? [];
  if (next.activeUserId && users.length && !users.some((u) => u.id === next.activeUserId)) {
    next.activeUserId = users[0].id;
    changed = true;
  }
  return changed ? next : state;
}
