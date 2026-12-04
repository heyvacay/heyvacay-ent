/**
 * Auto policies + budget alerts — the "budget guard" engine (pure functions).
 *
 * The company annual budget is the fixed ceiling: nothing here ever changes it.
 * Everything below it is fair game to keep the company inside it:
 *
 *  1. Budget alerts — when a department (or the company) crosses 80% / 100% of
 *     its budget, or is pacing to overshoot it (spend-to-date vs. how much of the
 *     period has elapsed), admins get ONE in-app notification + email per
 *     threshold per budget period.
 *  2. Auto policies — per department, compares pace vs. budget and proposes:
 *       • rebalance: move unused headroom (unallocated company budget first, then
 *         under-pacing departments) to an over-pacing department. Σ departments
 *         never exceeds the company budget, which never changes.
 *       • tighten: department-scoped rules for an over-pacing department that
 *         can't be covered by headroom — a lower nightly hotel cap that needs
 *         approval above it, a longer advance-booking window, and (when badly
 *         over) pre-approval for every trip.
 *       • relax: once the department is back on track, remove those rules.
 *     Each proposal carries a human-readable reason and the exact before/after
 *     of every edit, so it can be applied, logged, emailed and undone.
 *
 * The store (src/lib/store.tsx) wires this up: `runBudgetGuard` calls
 * `runGuard()` on load and after spend changes, then sends the emails.
 */

import type {
  AppNotification,
  AppState,
  AutoPolicyChange,
  AutoPolicyEdit,
  AutoPolicyLogEntry,
  AutoPolicyMode,
  AutoPolicyState,
  BookingApprovalMode,
  Budget,
  BudgetScope,
  Policy,
  User,
} from './types';
import { money, pct, uid } from './format';
import { DEFAULT_TIME_ZONE, companyTimeZone, periodElapsedShare } from './dates';
import { budgetPeriodFor, budgetWindow, calendarPeriodOf, spendForPeriod } from './budgetPeriod';
import type { TemplateName } from './emailTemplates';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

/** Below this share of the period elapsed, projections are damped. */
const MIN_ELAPSED = 0.15;
/** Pacing above budget by more than this counts as "off pace". */
const OFF_PACE = 1.05;
/** A department pacing under this share of its budget can donate headroom. */
const DONOR_PACE = 0.85;
/** Severe overrun → pre-approval for every trip in the department. */
const SEVERE_PACE = 1.2;
/** Dismissed / undone proposals stay quiet for this long. */
const SUPPRESS_DAYS = 21;
/** Ignore rebalances smaller than this. */
const MIN_MOVE = 1000;
const MOVE_STEP = 500;

const MAX_LOG = 200;
const MAX_NOTIFICATIONS = 60;

export const AUTO_POLICY_MODES: { value: AutoPolicyMode; label: string; desc: string }[] = [
  {
    value: 'off',
    label: 'Off',
    desc: 'No automatic changes. You still get budget alerts.',
  },
  {
    value: 'recommend',
    label: 'Recommend',
    desc: 'We suggest changes in Budget Guard AI and by email — you approve each one.',
  },
  {
    value: 'auto',
    label: 'Automatic',
    desc: 'We make the change right away, email your admins and log it — undo in one click.',
  },
];

export const DEFAULT_AUTO_POLICY: AutoPolicyState = {
  mode: 'off',
  recommendations: [],
  log: [],
  rules: [],
  dismissed: {},
};

/** The auto-policy slice with every field defaulted (old workspaces lack it). */
export function autoPolicyOf(s: Pick<AppState, 'autoPolicy'>): AutoPolicyState {
  const a = s.autoPolicy;
  return {
    mode: a?.mode ?? 'off',
    recommendations: a?.recommendations ?? [],
    log: a?.log ?? [],
    rules: a?.rules ?? [],
    dismissed: a?.dismissed ?? {},
  };
}

/* ------------------------------------------------------------------ */
/* Periods + pacing                                                    */
/* ------------------------------------------------------------------ */

/** Spend for a scope in a budget period (see src/lib/budgetPeriod.ts). */
export type SpentFor = (
  scope: BudgetScope,
  refId: string | null,
  opts?: { period?: Budget['period']; now?: Date | number }
) => number;

/** Share of the budget period that has elapsed (0..1), in the company's zone. */
export function periodElapsed(period: Budget['period'], now = new Date(), tz: string = DEFAULT_TIME_ZONE): number {
  return periodElapsedShare(calendarPeriodOf(period), now, tz);
}

/** Stable key for the current budget period, e.g. "2026", "2026-Q4", "2026-11"
 *  — the calendar period in the COMPANY's time zone, so every device agrees. */
export function periodKey(period: Budget['period'], now = new Date(), tz: string = DEFAULT_TIME_ZONE): string {
  return budgetWindow(period, now, tz).key;
}

export interface Pace {
  spent: number;
  limit: number;
  /** Share of the period elapsed (raw). */
  elapsed: number;
  /** Projected spend by period end at the current run-rate. */
  projected: number;
  /** spent / limit */
  used: number;
  /** projected / limit */
  ratio: number;
}

export function paceFor(
  spent: number,
  limit: number,
  period: Budget['period'],
  now = new Date(),
  tz: string = DEFAULT_TIME_ZONE
): Pace {
  const elapsed = periodElapsed(period, now, tz);
  const projected = Math.round(spent / Math.max(elapsed, MIN_ELAPSED));
  return {
    spent,
    limit,
    elapsed,
    projected: Math.max(projected, spent),
    used: limit > 0 ? spent / limit : 0,
    ratio: limit > 0 ? Math.max(projected, spent) / limit : 0,
  };
}

export type PaceStatus = 'over' | 'off_pace' | 'watch' | 'ok';

export function paceStatus(p: Pace): PaceStatus {
  if (p.limit <= 0) return 'ok';
  if (p.used >= 1) return 'over';
  if (p.elapsed >= MIN_ELAPSED && p.ratio > OFF_PACE) return 'off_pace';
  if (p.used >= 0.8 || (p.elapsed >= MIN_ELAPSED && p.ratio > 0.95)) return 'watch';
  return 'ok';
}

const periodWord = (period: Budget['period']) =>
  period === 'month' ? 'month' : period === 'quarter' ? 'quarter' : 'year';

/* ------------------------------------------------------------------ */
/* Budget alerts                                                       */
/* ------------------------------------------------------------------ */

export type BudgetAlertKind = 'pct80' | 'pct100' | 'pace';

export interface BudgetAlert {
  budget: Budget;
  kind: BudgetAlertKind;
  pace: Pace;
  title: string;
  message: string;
  tone: 'amber' | 'red';
  /** Every dedupe key this alert covers (a 100% alert also covers 80%). */
  keys: string[];
  /** The budget period this alert is about ("2026", "2026-Q4", "2026-11"). */
  periodKey: string;
  /** Human label of that period ("2026", "Q4 2026", "November 2026"). */
  periodLabel: string;
}

/** One key per budget, per period, per threshold — the dedupe unit for alerts. */
export function alertKey(b: Budget, kind: BudgetAlertKind, now = new Date(), tz: string = DEFAULT_TIME_ZONE): string {
  return `${b.id}:${periodKey(b.period, now, tz)}:${kind}`;
}

function alertCopy(
  b: Budget,
  kind: BudgetAlertKind,
  p: Pace,
  periodLabel: string
): { title: string; message: string } {
  const who = b.scope === 'company' ? 'The company' : b.label;
  const per = periodWord(b.period);
  const paceLine = `At this pace it will reach ${money(p.projected)} by the end of the ${per}.`;
  if (kind === 'pct100')
    return {
      title: `${b.label} is over budget`,
      message: `${who} has spent ${money(p.spent)} in ${periodLabel} — ${pct(p.used)} of its ${money(p.limit)} budget.`,
    };
  if (kind === 'pct80')
    return {
      title: `${b.label} has used ${pct(p.used)} of its budget`,
      message: `${who} has spent ${money(p.spent)} of its ${money(p.limit)} ${periodLabel} budget with ${pct(p.elapsed)} of the ${per} gone. ${p.ratio > OFF_PACE ? paceLine : ''}`.trim(),
    };
  return {
    title: `${b.label} is pacing over budget`,
    message: `${who} has spent ${money(p.spent)} with ${pct(p.elapsed)} of ${periodLabel} gone — on pace for ${money(p.projected)}, ${pct(p.ratio - 1)} over its ${money(p.limit)} budget.`,
  };
}

/**
 * Alerts that should fire now for company + department budgets, skipping any
 * threshold already alerted this period. Only the most severe new threshold
 * per budget fires; it also marks the milder ones as sent.
 */
export function computeBudgetAlerts(
  budgets: Budget[],
  spentFor: SpentFor,
  sent: Record<string, string>,
  now = new Date(),
  tz: string = DEFAULT_TIME_ZONE
): BudgetAlert[] {
  const out: BudgetAlert[] = [];
  for (const b of budgets) {
    if (b.scope === 'employee' || b.limit <= 0 || b.period === 'trip') continue;
    // Spend inside THIS budget's current period only (a new year starts at 0).
    const win = budgetWindow(b.period, now, tz);
    const p = paceFor(spentFor(b.scope, b.refId, { period: b.period, now }), b.limit, b.period, now, tz);
    const hit: Record<BudgetAlertKind, boolean> = {
      pct100: p.used >= 1,
      pct80: p.used >= 0.8,
      pace: p.elapsed >= MIN_ELAPSED && p.ratio > OFF_PACE && p.used < 1,
    };
    const order: BudgetAlertKind[] = ['pct100', 'pct80', 'pace'];
    const kind = order.find((k) => hit[k] && !sent[alertKey(b, k, now, tz)]);
    if (!kind) continue;
    // A more severe alert also covers the milder thresholds already reached.
    const covered = order.slice(order.indexOf(kind)).filter((k) => hit[k]);
    const { title, message } = alertCopy(b, kind, p, win.label);
    out.push({
      budget: b,
      kind,
      pace: p,
      title,
      message,
      tone: kind === 'pct100' ? 'red' : 'amber',
      keys: covered.map((k) => alertKey(b, k, now, tz)),
      periodKey: win.key,
      periodLabel: win.label,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Department rules                                                    */
/* ------------------------------------------------------------------ */

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'dept';
const nightlyRuleId = (dept: string) => `ap_${slug(dept)}_nightly`;
const advanceRuleId = (dept: string) => `ap_${slug(dept)}_advance`;

/** The company-wide (unscoped) value of a rule type, if any. */
function companyRuleValue(policies: Policy[], type: Policy['type'], pick: 'min' | 'max'): number | null {
  const vals = policies
    .filter((p) => p.enabled && p.type === type && !p.city && !p.department)
    .map((p) => Number(p.value))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!vals.length) return null;
  return pick === 'min' ? Math.min(...vals) : Math.max(...vals);
}

const MODE_LABEL: Record<BookingApprovalMode, string> = {
  open: 'Book freely',
  pre_approval: 'Approval required for every trip',
  event_required: 'Only against an approved event',
};

/** One edit, described for the UI / email as label + before → after. */
export function describeEdit(e: AutoPolicyEdit): { label: string; before: string; after: string } {
  if (e.type === 'budget')
    return { label: `${e.dept} budget`, before: money(e.before), after: money(e.after) };
  if (e.type === 'deptMode')
    return {
      label: `${e.dept} · trip approval`,
      before: e.before ? MODE_LABEL[e.before] : 'Company default',
      after: e.after ? MODE_LABEL[e.after] : 'Company default',
    };
  const rule = (p: Policy | null) => {
    if (!p) return 'Standard company rule';
    if (p.type === 'max_nightly') return `Approval over ${money(Number(p.value))}/night`;
    if (p.type === 'advance_days') return `Book ${p.value}+ days ahead`;
    return `${p.name}: ${p.value}`;
  };
  const type = (e.after ?? e.before)?.type;
  return {
    label: `${e.dept} · ${type === 'max_nightly' ? 'hotel nightly cap' : type === 'advance_days' ? 'advance booking' : 'travel rule'}`,
    before: rule(e.before),
    after: rule(e.after),
  };
}

/* ------------------------------------------------------------------ */
/* Proposals                                                           */
/* ------------------------------------------------------------------ */

export interface EngineInput {
  budgets: Budget[];
  spentForDept: (dept: string) => number;
  policies: Policy[];
  rules: Policy[];
  deptModes: Record<string, BookingApprovalMode>;
  companyMode: BookingApprovalMode;
  log: AutoPolicyLogEntry[];
  dismissed: Record<string, string>;
  now: Date;
  /** Company time zone for period math (defaults to DEFAULT_TIME_ZONE). */
  tz?: string;
}

const floorTo = (n: number, s: number) => Math.floor(n / s) * s;
const ceilTo = (n: number, s: number) => Math.ceil(n / s) * s;

function suppressed(dismissed: Record<string, string>, key: string, now: Date): boolean {
  const at = dismissed[key];
  if (!at) return false;
  return now.getTime() - new Date(at).getTime() < SUPPRESS_DAYS * 86400000;
}

/**
 * Everything the engine would change right now, in apply order. Deterministic
 * for a given input, and convergent: once applied, the same input no longer
 * produces the proposal.
 */
export function proposeAutoChanges(input: EngineInput): AutoPolicyChange[] {
  const { budgets, spentForDept, policies, rules, deptModes, companyMode, log, dismissed, now } = input;
  const tz = input.tz ?? DEFAULT_TIME_ZONE;
  const createdAt = now.toISOString();
  const company = budgets.find((b) => b.scope === 'company' && b.limit > 0);
  const depts = budgets.filter(
    (b) => b.scope === 'department' && b.refId && b.limit > 0 && b.period === 'year'
  );
  if (!depts.length) return [];

  const limits = new Map<string, number>(depts.map((b) => [b.refId as string, b.limit]));
  const paces = new Map<string, Pace>(
    depts.map((b) => [b.refId as string, paceFor(spentForDept(b.refId as string), b.limit, 'year', now, tz)])
  );
  const elapsed = periodElapsed('year', now, tz);
  if (elapsed < MIN_ELAPSED) {
    // Too early in the year to trust a run-rate; only hard overruns count.
    for (const [d, p] of paces) if (p.used < 1) paces.set(d, { ...p, projected: p.spent, ratio: p.used });
  }

  const out: AutoPolicyChange[] = [];
  const allocated = [...limits.values()].reduce((s, n) => s + n, 0);
  let unallocated = company ? Math.max(0, floorTo(company.limit - allocated, MOVE_STEP)) : 0;

  // Donor headroom: what an under-pacing department can give and still finish
  // the year with a 10% cushion (never below what it has already spent).
  const headroom = new Map<string, number>();
  for (const [d, p] of paces) {
    if (p.ratio >= DONOR_PACE) continue;
    const keep = Math.max(p.projected * 1.1, p.spent);
    const h = floorTo(p.limit - keep, MOVE_STEP);
    if (h >= MOVE_STEP) headroom.set(d, h);
  }

  const over = [...paces.entries()]
    .filter(([, p]) => p.ratio > OFF_PACE || p.used >= 1)
    .sort((a, b) => b[1].projected - b[1].limit - (a[1].projected - a[1].limit));

  // 1. Rebalance budgets toward over-pacing departments.
  for (const [d, p] of over) {
    const key = `rebalance:${d}`;
    if (suppressed(dismissed, key, now)) continue;
    const limit = limits.get(d) as number;
    const need = ceilTo(p.projected * 1.05 - limit, MOVE_STEP);
    if (need < MIN_MOVE) continue;

    const fromUnalloc = Math.min(need, unallocated);
    let remaining = need - fromUnalloc;
    const donors = [...headroom.entries()].filter(([dd, h]) => dd !== d && h > 0);
    const H = donors.reduce((s, [, h]) => s + h, 0);
    const take = Math.min(remaining, H);
    const shares = new Map<string, number>();
    if (take > 0) {
      for (const [dd, h] of donors) shares.set(dd, Math.min(h, floorTo((take * h) / H, MOVE_STEP)));
      let left = take - [...shares.values()].reduce((s, n) => s + n, 0);
      for (const [dd, h] of [...donors].sort((a, b) => b[1] - a[1])) {
        while (left >= MOVE_STEP && (shares.get(dd) as number) + MOVE_STEP <= h) {
          shares.set(dd, (shares.get(dd) as number) + MOVE_STEP);
          left -= MOVE_STEP;
        }
      }
    }
    const fromDonors = [...shares.entries()].filter(([, n]) => n > 0);
    const moved = fromUnalloc + fromDonors.reduce((s, [, n]) => s + n, 0);
    if (moved < MIN_MOVE) continue;
    remaining -= moved - fromUnalloc;

    const edits: AutoPolicyEdit[] = [{ type: 'budget', dept: d, before: limit, after: limit + moved }];
    for (const [dd, n] of fromDonors) {
      const before = limits.get(dd) as number;
      edits.push({ type: 'budget', dept: dd, before, after: before - n });
      limits.set(dd, before - n);
      headroom.set(dd, (headroom.get(dd) as number) - n);
    }
    limits.set(d, limit + moved);
    unallocated -= fromUnalloc;

    const sources = [
      fromUnalloc > 0 ? `${money(fromUnalloc)} of unallocated company budget` : '',
      ...fromDonors.map(([dd, n]) => {
        const dp = paces.get(dd) as Pace;
        return `${money(n)} from ${dd} (on pace to use ${pct(dp.ratio)} of its budget)`;
      }),
    ].filter(Boolean);
    out.push({
      id: uid('apc'),
      key,
      kind: 'rebalance',
      dept: d,
      title: `Move ${money(moved)} into the ${d} budget`,
      reason:
        `${d} has spent ${money(p.spent)} (${pct(p.used)} of ${money(limit)}) with ${pct(elapsed)} of the year gone — on pace for ${money(p.projected)}. ` +
        `This moves ${sources.join(' and ')}. ` +
        (company ? `Your ${money(company.limit)} company budget stays exactly the same.` : 'No budget total increases.') +
        (remaining > 0 ? ` That still leaves ${d} ~${money(remaining)} short.` : ''),
      edits,
      createdAt,
    });
  }

  // 2. Tighten rules where moving headroom wasn't enough.
  const baseNightly = companyRuleValue(policies, 'max_nightly', 'min') ?? 350;
  const baseAdvance = companyRuleValue(policies, 'advance_days', 'max') ?? 0;
  for (const [d, p] of paces) {
    const limitNow = limits.get(d) as number;
    const ratio = p.projected / limitNow;
    if (!(ratio > 1 || p.spent >= limitNow)) continue;
    const key = `tighten:${d}`;
    if (suppressed(dismissed, key, now)) continue;
    const edits: AutoPolicyEdit[] = [];
    const hasNightly = rules.some((r) => r.department === d && r.type === 'max_nightly');
    const hasAdvance = rules.some((r) => r.department === d && r.type === 'advance_days');
    if (!hasNightly) {
      const cap = Math.max(100, floorTo(baseNightly * 0.8, 25));
      edits.push({
        type: 'deptRule',
        dept: d,
        ruleId: nightlyRuleId(d),
        before: null,
        after: {
          id: nightlyRuleId(d),
          name: `${d} · nightly hotel cap (auto policy)`,
          type: 'max_nightly',
          value: cap,
          action: 'approve',
          enabled: true,
          department: d,
        },
      });
    }
    if (!hasAdvance) {
      const days = Math.max(baseAdvance + 7, 14);
      edits.push({
        type: 'deptRule',
        dept: d,
        ruleId: advanceRuleId(d),
        before: null,
        after: {
          id: advanceRuleId(d),
          name: `${d} · book ${days}+ days ahead (auto policy)`,
          type: 'advance_days',
          value: days,
          action: 'warn',
          enabled: true,
          department: d,
        },
      });
    }
    const curMode = deptModes[d] ?? null;
    if (ratio >= SEVERE_PACE && curMode !== 'pre_approval' && companyMode !== 'pre_approval') {
      edits.push({ type: 'deptMode', dept: d, before: curMode, after: 'pre_approval' });
    }
    if (!edits.length) continue;
    const short = Math.max(0, p.projected - limitNow);
    const moveDeclined = suppressed(dismissed, `rebalance:${d}`, now);
    const why =
      short <= 0
        ? '. '
        : moveDeclined
          ? ` — about ${money(short)} over. Moving budget to ${d} was recently declined, so tighter rules are the next lever. `
          : ` — about ${money(short)} over, with no unused budget left to move. `;
    out.push({
      id: uid('apc'),
      key,
      kind: 'tighten',
      dept: d,
      title: `Tighten travel rules for ${d}`,
      reason:
        `${d} is on pace for ${money(p.projected)} against a ${money(limitNow)} budget (${pct(ratio)})` +
        why +
        `Tighter rules for ${d} only slow its spend; they're relaxed again once it's back on track.`,
      edits,
      createdAt,
    });
  }

  // 3. Relax rules once a department is back on track.
  for (const [d, p] of paces) {
    const limitNow = limits.get(d) as number;
    const ratio = p.projected / limitNow;
    if (ratio >= DONOR_PACE) continue;
    const key = `relax:${d}`;
    if (suppressed(dismissed, key, now)) continue;
    const edits: AutoPolicyEdit[] = rules
      .filter((r) => r.department === d)
      .map((r) => ({ type: 'deptRule' as const, dept: d, ruleId: r.id, before: r, after: null }));
    // Only undo a pre-approval WE set (the latest live auto change for it).
    const lastModeChange = log.find(
      (l) => !l.undoneAt && l.edits.some((e) => e.type === 'deptMode' && e.dept === d)
    );
    const modeEdit = lastModeChange?.edits.find(
      (e): e is Extract<AutoPolicyEdit, { type: 'deptMode' }> => e.type === 'deptMode' && e.dept === d
    );
    if (modeEdit && modeEdit.after && (deptModes[d] ?? null) === modeEdit.after && lastModeChange?.kind === 'tighten') {
      edits.push({ type: 'deptMode', dept: d, before: modeEdit.after, after: modeEdit.before });
    }
    if (!edits.length) continue;
    out.push({
      id: uid('apc'),
      key,
      kind: 'relax',
      dept: d,
      title: `Relax travel rules for ${d}`,
      reason: `${d} is back on track — on pace for ${money(p.projected)}, ${pct(ratio)} of its ${money(limitNow)} budget. This removes the tighter rules auto policies added and restores your standard company rules.`,
      edits,
      createdAt,
    });
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* Applying / undoing edits                                            */
/* ------------------------------------------------------------------ */

/** Apply edits (dir 'apply' → after values, 'undo' → before values). */
export function applyEdits(s: AppState, edits: AutoPolicyEdit[], dir: 'apply' | 'undo'): AppState {
  let next = s;
  for (const e of edits) {
    if (e.type === 'budget') {
      const target = dir === 'apply' ? e.after : e.before;
      const existing = next.budgets.find((b) => b.scope === 'department' && b.refId === e.dept);
      next = {
        ...next,
        budgets: existing
          ? next.budgets.map((b) => (b.id === existing.id ? { ...b, limit: target } : b))
          : [
              ...next.budgets,
              { id: uid('bud'), scope: 'department', refId: e.dept, label: e.dept, limit: target, period: 'year' },
            ],
      };
    } else if (e.type === 'deptRule') {
      const target = dir === 'apply' ? e.after : e.before;
      const ap = autoPolicyOf(next);
      const rules = ap.rules.filter((r) => r.id !== e.ruleId);
      next = { ...next, autoPolicy: { ...ap, rules: target ? [...rules, target] : rules } };
    } else {
      const target = dir === 'apply' ? e.after : e.before;
      const modes = { ...(next.departmentApprovalModes ?? {}) };
      if (target) modes[e.dept] = target;
      else delete modes[e.dept];
      next = { ...next, departmentApprovalModes: modes };
    }
  }
  return next;
}

/** Re-snapshot `before` from the current state (a pending proposal may be stale). */
function freshen(s: AppState, edits: AutoPolicyEdit[]): AutoPolicyEdit[] {
  const ap = autoPolicyOf(s);
  return edits.map((e) => {
    if (e.type === 'budget') {
      const b = s.budgets.find((x) => x.scope === 'department' && x.refId === e.dept);
      return { ...e, before: b?.limit ?? 0 };
    }
    if (e.type === 'deptRule') return { ...e, before: ap.rules.find((r) => r.id === e.ruleId) ?? null };
    return { ...e, before: s.departmentApprovalModes?.[e.dept] ?? null };
  });
}

/* ------------------------------------------------------------------ */
/* Recipients + outgoing effects                                       */
/* ------------------------------------------------------------------ */

export interface OutgoingEmail {
  template: TemplateName;
  to: string;
  data: Record<string, unknown>;
  /** When set, the email is sent at most once per key (claimed server-side
   *  via /api/budget-alerts/claim before sending). */
  dedupeKey?: string;
}

/** Company admins who should hear about budget health (+ the dept's own admin). */
export function adminRecipients(s: AppState, dept?: string | null): User[] {
  const ac = s.company.accessControl ?? { fullAccessRoles: [], fullAccessDepartments: ['Finance'] };
  const seen = new Set<string>();
  return s.users.filter((u) => {
    if (u.status !== 'active' || u.role !== 'admin' || !u.email) return false;
    const companyWide =
      u.superAdmin || u.fullAccess || ac.fullAccessRoles.includes(u.role) || ac.fullAccessDepartments.includes(u.department);
    const deptHead = !!dept && u.department === dept;
    if (!companyWide && !deptHead) return false;
    if (seen.has(u.email)) return false;
    seen.add(u.email);
    return true;
  });
}

function notify(s: AppState, n: Omit<AppNotification, 'id' | 'createdAt'>, now: Date): AppState {
  const item: AppNotification = { ...n, id: uid('ntf'), createdAt: now.toISOString() };
  return { ...s, notifications: [item, ...(s.notifications ?? [])].slice(0, MAX_NOTIFICATIONS) };
}

function changeEmailData(s: AppState, c: AutoPolicyChange, mode: 'applied' | 'recommended', name: string) {
  return {
    name,
    company: s.company.name,
    mode,
    title: c.title,
    reason: c.reason,
    changes: c.edits.map(describeEdit),
  };
}

/* ------------------------------------------------------------------ */
/* Store-facing reducers                                               */
/* ------------------------------------------------------------------ */

export interface GuardResult {
  state: AppState;
  emails: OutgoingEmail[];
  changed: boolean;
}

/**
 * One pass of the budget guard: fire new budget alerts, then (per mode)
 * refresh recommendations or apply changes automatically.
 */
export function runGuard(s0: AppState, spentFor?: SpentFor, now = new Date()): GuardResult {
  let s = s0;
  const emails: OutgoingEmail[] = [];
  const tz = companyTimeZone(s0.company);
  // Default: committed booking spend in each budget's current period.
  const spend: SpentFor =
    spentFor ??
    ((scope, refId, o) =>
      spendForPeriod(
        s0.bookings,
        scope,
        refId,
        o?.period ?? budgetPeriodFor(s0.budgets, scope, refId),
        o?.now ?? now,
        tz
      ));

  // --- budget alerts ---
  const sent = { ...(s.budgetAlertsSent ?? {}) };
  const alerts = computeBudgetAlerts(s.budgets, spend, sent, now, tz);
  for (const a of alerts) {
    for (const k of a.keys) sent[k] = now.toISOString();
    s = notify(s, { kind: 'budget_alert', title: a.title, body: a.message, href: '/app/budget-guard', tone: a.tone }, now);
    for (const u of adminRecipients(s, a.budget.scope === 'department' ? a.budget.refId : null)) {
      emails.push({
        template: 'budgetAlert',
        to: u.email,
        // Server-side idempotency: one email per budget, period, threshold and
        // recipient, however many browsers run the guard.
        dedupeKey: `${a.keys[0]}:${u.email.toLowerCase()}`,
        data: {
          name: u.name.split(' ')[0],
          company: s.company.name,
          title: a.title,
          message: a.message,
          label: a.budget.label,
          kind: a.kind,
          spent: a.pace.spent,
          limit: a.pace.limit,
          projected: a.pace.projected,
          used: a.pace.used,
          period: a.periodLabel,
        },
      });
    }
  }
  if (alerts.length) s = { ...s, budgetAlertsSent: sent };

  // --- auto policies ---
  const ap = autoPolicyOf(s);
  if (ap.mode === 'off') {
    if (ap.recommendations.length) s = { ...s, autoPolicy: { ...ap, recommendations: [] } };
    return { state: s, emails, changed: s !== s0 };
  }

  const proposals = proposeAutoChanges({
    budgets: s.budgets,
    spentForDept: (d) => spend('department', d, { period: 'year', now }),
    policies: s.policies,
    rules: ap.rules,
    deptModes: s.departmentApprovalModes ?? {},
    companyMode: s.company.approvalMode ?? 'open',
    log: ap.log,
    dismissed: ap.dismissed ?? {},
    now,
    tz,
  });

  if (ap.mode === 'auto') {
    for (const p of proposals) {
      const r = applyChange(s, p, 'auto', now);
      s = r.state;
      emails.push(...r.emails);
    }
    const cur = autoPolicyOf(s);
    if (cur.recommendations.length) s = { ...s, autoPolicy: { ...cur, recommendations: [] } };
    return { state: s, emails, changed: s !== s0 };
  }

  // recommend: keep ids/createdAt for proposals that were already pending.
  const prev = new Map(ap.recommendations.map((r) => [r.key, r]));
  const recs = proposals.map((p) => {
    const old = prev.get(p.key);
    return old ? { ...p, id: old.id, createdAt: old.createdAt } : p;
  });
  if (JSON.stringify(recs) !== JSON.stringify(ap.recommendations)) {
    s = { ...s, autoPolicy: { ...autoPolicyOf(s), recommendations: recs } };
    for (const r of recs.filter((x) => !prev.has(x.key))) {
      s = notify(
        s,
        { kind: 'recommendation', title: `Recommendation: ${r.title}`, body: r.reason, href: '/app/budget-guard', tone: 'brand' },
        now
      );
      for (const u of adminRecipients(s, r.dept)) {
        emails.push({ template: 'autoPolicyChange', to: u.email, data: changeEmailData(s, r, 'recommended', u.name.split(' ')[0]) });
      }
    }
  }
  return { state: s, emails, changed: s !== s0 };
}

/** Apply one change (auto, or an admin approving a recommendation) + log it. */
export function applyChange(
  s0: AppState,
  change: AutoPolicyChange,
  by: string,
  now = new Date()
): { state: AppState; emails: OutgoingEmail[] } {
  const edits = freshen(s0, change.edits);
  let s = applyEdits(s0, edits, 'apply');
  const ap = autoPolicyOf(s);
  const entry: AutoPolicyLogEntry = {
    ...change,
    edits,
    appliedAt: now.toISOString(),
    appliedBy: by,
  };
  s = {
    ...s,
    autoPolicy: {
      ...ap,
      recommendations: ap.recommendations.filter((r) => r.key !== change.key),
      log: [entry, ...ap.log].slice(0, MAX_LOG),
    },
  };
  s = notify(
    s,
    {
      kind: 'auto_policy',
      title: by === 'auto' ? `Auto policy: ${change.title}` : `${change.title} (approved by ${by})`,
      body: change.reason,
      href: '/app/budget-guard#change-log',
      tone: 'brand',
    },
    now
  );
  const emails: OutgoingEmail[] = adminRecipients(s, change.dept).map((u) => ({
    template: 'autoPolicyChange',
    to: u.email,
    data: changeEmailData(s, entry, 'applied', u.name.split(' ')[0]),
  }));
  return { state: s, emails };
}

export function approveRecommendation(s: AppState, id: string, by: string, now = new Date()) {
  const rec = autoPolicyOf(s).recommendations.find((r) => r.id === id);
  if (!rec) return { state: s, emails: [] as OutgoingEmail[] };
  return applyChange(s, rec, by, now);
}

export function dismissRecommendation(s: AppState, id: string, now = new Date()): AppState {
  const ap = autoPolicyOf(s);
  const rec = ap.recommendations.find((r) => r.id === id);
  if (!rec) return s;
  return {
    ...s,
    autoPolicy: {
      ...ap,
      recommendations: ap.recommendations.filter((r) => r.id !== id),
      dismissed: { ...(ap.dismissed ?? {}), [rec.key]: now.toISOString() },
    },
  };
}

/** Restore every edit of a logged change to its `before` value; record it. */
export function undoChange(s0: AppState, logId: string, by: string, now = new Date()): AppState {
  const ap0 = autoPolicyOf(s0);
  const entry = ap0.log.find((l) => l.id === logId);
  if (!entry || entry.undoneAt) return s0;
  let s = applyEdits(s0, entry.edits, 'undo');
  const ap = autoPolicyOf(s);
  s = {
    ...s,
    autoPolicy: {
      ...ap,
      log: ap.log.map((l) => (l.id === logId ? { ...l, undoneAt: now.toISOString(), undoneBy: by } : l)),
      // Don't immediately re-propose what an admin just undid.
      dismissed: { ...(ap.dismissed ?? {}), [entry.key]: now.toISOString() },
    },
  };
  return notify(
    s,
    { kind: 'auto_policy', title: `Undone: ${entry.title}`, body: `${by} restored the previous values.`, href: '/app/budget-guard#change-log', tone: 'amber' },
    now
  );
}

export function setMode(s: AppState, mode: AutoPolicyMode): AppState {
  const ap = autoPolicyOf(s);
  return { ...s, autoPolicy: { ...ap, mode, recommendations: mode === 'recommend' ? ap.recommendations : [] } };
}
