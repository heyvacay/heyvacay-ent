/**
 * Budget allocation math (pure). Keeps the budget tree consistent:
 *   company annual budget ≥ Σ department budgets
 *   department budget     ≥ Σ its employees' budgets
 *
 * Used by the Budgets page to warn *before* saving a budget that would
 * over-allocate its parent, with a concrete recommended figure (or, when no
 * figure works, a proportional set of trims to the other budgets).
 */

/** A sibling allocation under the same parent (another department / employee). */
export interface AllocationPeer {
  id: string;
  label: string;
  limit: number;
  spent: number;
}

export interface AllocationTrim {
  id: string;
  label: string;
  before: number;
  after: number;
}

export interface OverrunCheck {
  kind: 'child' | 'company';
  /** What the edited figure sits under (company, or a department). */
  parentLabel: string;
  parentLimit: number;
  /** The budget being edited. */
  childLabel: string;
  /** The value the admin typed. */
  proposed: number;
  /** Already committed against the edited budget (never recommend below). */
  spent: number;
  /** Sum of the OTHER allocations under the parent. */
  othersTotal: number;
  /** Total allocated if the proposed value is saved. */
  allocatedTotal: number;
  /** How far over the parent the allocation would be. */
  overrun: number;
  /** Recommended value for the edited budget, or null if no value works. */
  recommended: number | null;
  /** Proportional trims to the other allocations that keep `proposed`. */
  trims: AllocationTrim[];
  /** Whether the trims fully absorb the overrun. */
  trimsCover: boolean;
}

/** A "round figure" step for a dollar amount. */
export function roundStep(n: number): number {
  const a = Math.abs(n);
  if (a >= 10000) return 1000;
  if (a >= 1000) return 100;
  return 10;
}
export const floorTo = (n: number, step: number) => Math.floor(n / step) * step;
export const ceilTo = (n: number, step: number) => Math.ceil(n / step) * step;

/**
 * Spread `overrun` across peers in proportion to their unspent headroom (never
 * trimming a peer below what it has already spent).
 */
export function proportionalTrims(peers: AllocationPeer[], overrun: number): AllocationTrim[] {
  if (overrun <= 0) return [];
  const withRoom = peers
    .map((p) => ({ ...p, room: Math.max(0, p.limit - p.spent) }))
    .filter((p) => p.room > 0);
  const total = withRoom.reduce((s, p) => s + p.room, 0);
  if (total <= 0) return [];
  const step = overrun >= 10000 ? 500 : overrun >= 1000 ? 100 : 10;
  return withRoom
    .map((p) => {
      const share = (overrun * p.room) / total;
      const trim = Math.min(Math.floor(p.room), ceilTo(share, step));
      return { id: p.id, label: p.label, before: p.limit, after: Math.max(0, p.limit - trim) };
    })
    .filter((t) => t.after < t.before)
    .sort((a, b) => b.before - b.after - (a.before - a.after));
}

/**
 * Check saving `proposed` for one child (a department under the company, or an
 * employee under their department). Returns null when it fits.
 */
export function checkChildOverrun(args: {
  parentLabel: string;
  parentLimit: number;
  childLabel: string;
  proposed: number;
  spent: number;
  others: AllocationPeer[];
}): OverrunCheck | null {
  const { parentLabel, parentLimit, childLabel, proposed, spent, others } = args;
  if (parentLimit <= 0 || proposed <= 0) return null;
  const othersTotal = others.reduce((s, p) => s + p.limit, 0);
  const allocatedTotal = othersTotal + proposed;
  if (allocatedTotal <= parentLimit) return null;
  const overrun = allocatedTotal - parentLimit;

  // Largest round figure that keeps the total within the parent, but never
  // below what this budget has already spent.
  const room = parentLimit - othersTotal;
  let recommended: number | null = null;
  if (room > 0 && room >= spent) {
    let r = floorTo(room, roundStep(room));
    if (r < spent) r = floorTo(room, 10);
    if (r < spent) r = Math.floor(room);
    recommended = r > 0 ? r : null;
  }

  const trims = proportionalTrims(others, overrun);
  const trimmed = trims.reduce((s, t) => s + (t.before - t.after), 0);
  return {
    kind: 'child',
    parentLabel,
    parentLimit,
    childLabel,
    proposed,
    spent,
    othersTotal,
    allocatedTotal,
    overrun,
    recommended,
    trims,
    trimsCover: trimmed >= overrun,
  };
}

/**
 * Check lowering the company budget to `proposed` against what's already
 * allocated to departments. Returns null when it still covers them.
 */
export function checkCompanyBelowDepartments(args: {
  companyLabel: string;
  proposed: number;
  spent: number;
  departments: AllocationPeer[];
}): OverrunCheck | null {
  const { companyLabel, proposed, spent, departments } = args;
  const allocatedTotal = departments.reduce((s, d) => s + d.limit, 0);
  if (proposed <= 0 || allocatedTotal <= proposed) return null;
  const overrun = allocatedTotal - proposed;
  const trims = proportionalTrims(departments, overrun);
  const trimmed = trims.reduce((s, t) => s + (t.before - t.after), 0);
  return {
    kind: 'company',
    parentLabel: companyLabel,
    parentLimit: proposed,
    childLabel: companyLabel,
    proposed,
    spent,
    othersTotal: allocatedTotal,
    allocatedTotal,
    overrun,
    // The smallest round company figure that still covers every department.
    recommended: Math.max(ceilTo(allocatedTotal, roundStep(allocatedTotal)), Math.ceil(spent)),
    trims,
    trimsCover: trimmed >= overrun,
  };
}
