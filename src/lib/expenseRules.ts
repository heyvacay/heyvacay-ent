import type {
  AppState,
  Budget,
  Expense,
  ExpenseAutoApproval,
  ExpenseCategory,
  ExpenseCityRule,
  ExpenseDraftData,
  ExpenseLineItem,
  ExpensePreApproval,
  ExpenseSettings,
  PerDiem,
} from './types';
import { evaluateExpense, type ExpensePolicyResult } from './expensePolicy';
import { money, money2, uid } from './format';
import { companyTimeZone, dayKey } from './dates';
import { budgetWindow, spendInWindow } from './budgetPeriod';
import { convertAmount, fallbackRate, formatMoney, normCurrency } from './fx';

/**
 * The expense rule engine: itemization + reconciliation, explanation rules,
 * city per-diems, auto-approval and pre-approval matching. Pure functions over
 * AppState so the editor, the manager review, the PDF and the store all agree.
 */

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Meals',
  'Ground transport',
  'Lodging',
  'Airfare',
  'Supplies',
  'Other',
];

/** Cents tolerance when checking that items add up to the bill total. */
export const RECONCILE_TOLERANCE = 0.02;

/** Lines read with less OCR confidence than this get a "check" marker. */
export const LOW_CONFIDENCE = 0.85;

export const DEFAULT_EXPENSE_SETTINGS: ExpenseSettings = {
  itemization: 'optional',
  itemizeOver: null,
  requireScan: false,
  explanations: {
    itemOver: 100,
    billOver: 300,
    categories: [],
    outOfPolicy: true,
  },
  autoApprove: {
    enabled: false,
    maxAmount: 75,
    categoryMax: {},
    requireReceipt: true,
    matchPreApprovals: true,
    tolerancePct: 10,
  },
  perDiem: {
    standard: { meals: 65, lodging: 180, incidentals: 15 },
    high: { meals: 95, lodging: 300, incidentals: 20 },
  },
  highCostCities: ['New York', 'San Francisco', 'Boston', 'Washington', 'Los Angeles', 'Seattle', 'London'],
  cityRules: [],
};

/** The company's expense settings with every field defaulted. */
export function getExpenseSettings(state: Pick<AppState, 'expenseSettings'>): ExpenseSettings {
  const s = state.expenseSettings;
  const d = DEFAULT_EXPENSE_SETTINGS;
  if (!s) return d;
  return {
    ...d,
    ...s,
    explanations: { ...d.explanations, ...(s.explanations ?? {}) },
    autoApprove: { ...d.autoApprove, ...(s.autoApprove ?? {}) },
    perDiem: {
      standard: { ...d.perDiem.standard, ...(s.perDiem?.standard ?? {}) },
      high: { ...d.perDiem.high, ...(s.perDiem?.high ?? {}) },
    },
    highCostCities: s.highCostCities ?? d.highCostCities,
    cityRules: s.cityRules ?? d.cityRules,
  };
}

/* ------------------------------------------------------------------ */
/* Numbers & line items                                                */
/* ------------------------------------------------------------------ */

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Parse a typed money/quantity string ("1,234.50", "$12") → number (0 if blank). */
export function parseAmount(v: string | number | undefined | null): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (!v) return 0;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function newLineItem(patch: Partial<ExpenseLineItem> = {}): ExpenseLineItem {
  return { id: uid('li'), description: '', quantity: 1, unitPrice: 0, total: 0, ...patch };
}

export function itemsSum(items: ExpenseLineItem[] | undefined): number {
  return round2((items ?? []).reduce((s, li) => s + (Number(li.total) || 0), 0));
}

/** A line counts once it has a description or an amount. */
export const isFilledLine = (li: ExpenseLineItem) =>
  li.description.trim().length > 0 || Math.abs(Number(li.total) || 0) > 0;

export interface Reconciliation {
  hasItems: boolean;
  itemsSum: number;
  tax: number;
  tip: number;
  adjustments: number;
  /** items + tax + tip + adjustments */
  computed: number;
  total: number;
  /** total − computed (positive = items short of the total). */
  diff: number;
  ok: boolean;
  /** Line items vs the receipt's own printed subtotal, when it has one. */
  subtotalDiff?: number;
  /** Human-readable problem, when not ok. */
  message?: string;
}

/** A foreign-currency expense: items/tax/tip are in `currency`, `amount` is converted. */
const isConverted = (e: { currency?: string; originalAmount?: number }) =>
  !!e.currency && e.originalAmount != null;

/** Company-currency units per receipt-currency unit (1 when not converted). */
function receiptRate(e: { currency?: string; originalAmount?: number; fx?: { rate: number } }): number {
  if (!isConverted(e)) return 1;
  return e.fx && e.fx.rate > 0 ? e.fx.rate : 1;
}

export function reconcile(e: {
  lineItems?: ExpenseLineItem[];
  tax?: number;
  tip?: number;
  adjustments?: number;
  amount: number;
  receiptSubtotal?: number;
  /** Foreign receipts reconcile in the receipt currency (see Expense.currency). */
  currency?: string;
  originalAmount?: number;
}): Reconciliation {
  const items = (e.lineItems ?? []).filter(isFilledLine);
  const sum = itemsSum(items);
  const tax = round2(e.tax ?? 0);
  const tip = round2(e.tip ?? 0);
  const adjustments = round2(e.adjustments ?? 0);
  const computed = round2(sum + tax + tip + adjustments);
  // Items are in the receipt's currency, so compare them with the receipt total.
  const total = round2(isConverted(e) ? (e.originalAmount as number) : e.amount);
  const cur = isConverted(e) ? (e.currency as string) : 'USD';
  const diff = round2(total - computed);
  const hasItems = items.length > 0;
  const ok = !hasItems || Math.abs(diff) <= RECONCILE_TOLERANCE;
  const subtotalDiff = e.receiptSubtotal != null && hasItems ? round2(e.receiptSubtotal - sum) : undefined;
  let message: string | undefined;
  if (!ok) {
    message =
      diff > 0
        ? `Items don’t add up to the total — ${formatMoney(diff, cur)} is unaccounted for. Check each price, tax and tip.`
        : `Items don’t add up to the total — they come to ${formatMoney(-diff, cur)} more than the bill. Check each price, tax and tip.`;
  }
  return { hasItems, itemsSum: sum, tax, tip, adjustments, computed, total, diff, ok, subtotalDiff, message };
}

/* ------------------------------------------------------------------ */
/* City policy                                                         */
/* ------------------------------------------------------------------ */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
/** "New York, NY" matches "New York"; "NYC" doesn't — keep city names plain. */
export function cityMatches(city: string | undefined, rule: string): boolean {
  if (!city || !rule) return false;
  const a = norm(city.split(',')[0]);
  const b = norm(rule.split(',')[0]);
  return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a));
}

export interface CityPolicy {
  tier: 'standard' | 'high' | 'special';
  /** e.g. "New York — special rule", "High-cost city", "Standard". */
  label: string;
  perDiem: PerDiem;
  rule?: ExpenseCityRule;
  city?: string;
}

export function cityPolicyFor(settings: ExpenseSettings, city?: string): CityPolicy {
  const rule = city ? settings.cityRules.find((r) => cityMatches(city, r.city)) : undefined;
  const high = city ? settings.highCostCities.some((c) => cityMatches(city, c)) : false;
  const base = high ? settings.perDiem.high : settings.perDiem.standard;
  if (rule) {
    return {
      tier: 'special',
      label: `${rule.city} — special rule`,
      perDiem: {
        meals: rule.meals ?? base.meals,
        lodging: rule.lodging ?? base.lodging,
        incidentals: rule.incidentals ?? base.incidentals,
      },
      rule,
      city,
    };
  }
  return {
    tier: high ? 'high' : 'standard',
    label: high ? 'High-cost city' : 'Standard city',
    perDiem: base,
    city,
  };
}

/* ------------------------------------------------------------------ */
/* Policy evaluation                                                   */
/* ------------------------------------------------------------------ */

export interface FullEvaluation extends ExpensePolicyResult {
  city: CityPolicy;
  recon: Reconciliation;
}

const rank = { in: 0, warn: 1, out: 2 } as const;

/** Company caps (Policies) + city per-diem + reconciliation, in one verdict. */
export function evaluateExpenseFull(
  e: Expense,
  state: Pick<AppState, 'policies' | 'expenseSettings'>
): FullEvaluation {
  const settings = getExpenseSettings(state);
  const base = evaluateExpense(e, state.policies);
  const notes = [...base.notes];
  let status = base.status;
  const bump = (s: ExpensePolicyResult['status']) => {
    if (rank[s] > rank[status]) status = s;
  };
  const city = cityPolicyFor(settings, e.city);
  const where = e.city ? ` for ${e.city.split(',')[0]}` : '';
  if (e.category === 'Meals' && e.amount > city.perDiem.meals) {
    notes.push(`Over the ${money(city.perDiem.meals)}/day meals allowance${where}`);
    bump('warn');
  }
  if (e.category === 'Lodging') {
    const nights = Math.max(1, Number(e.nights) || 1);
    const perNight = e.amount / nights;
    if (perNight > city.perDiem.lodging) {
      notes.push(
        `Lodging ${money(Math.round(perNight))}/night is over the ${money(city.perDiem.lodging)} cap${where}`
      );
      bump('warn');
    }
  }
  const recon = reconcile(e);
  if (!recon.ok) {
    notes.push('Items don’t add up to the total');
    bump('warn');
  }
  return { status, notes, city, recon };
}

/* ------------------------------------------------------------------ */
/* Itemization & explanations                                          */
/* ------------------------------------------------------------------ */

/** Must this manual expense be itemized? (Scans are always itemized.) */
export function itemizationRequired(settings: ExpenseSettings, total: number): boolean {
  if (settings.itemization !== 'required') return false;
  const over = settings.itemizeOver;
  return over == null || total > over;
}

export function itemizationRuleText(settings: ExpenseSettings): string {
  if (settings.itemization !== 'required') return 'Itemizing manual expenses is optional.';
  return settings.itemizeOver != null
    ? `Manual expenses over ${money(settings.itemizeOver)} must list every item.`
    : 'Manual expenses must list every item.';
}

export interface ExplanationNeeds {
  /** Reasons the whole bill needs an explanation (empty = optional). */
  bill: string[];
  /** line id → reason the line needs an explanation. */
  items: Record<string, string>;
}

export function explanationNeeds(
  e: Pick<Expense, 'amount' | 'category' | 'lineItems'> & Partial<Pick<Expense, 'currency' | 'originalAmount' | 'fx'>>,
  settings: ExpenseSettings,
  policyStatus: ExpensePolicyResult['status']
): ExplanationNeeds {
  const r = settings.explanations;
  const bill: string[] = [];
  if (r.billOver != null && e.amount > r.billOver) bill.push(`bills over ${money(r.billOver)}`);
  if (r.categories.includes(e.category)) bill.push(`all ${e.category.toLowerCase()} expenses`);
  if (r.outOfPolicy && policyStatus !== 'in') bill.push('anything outside policy');
  const items: Record<string, string> = {};
  if (r.itemOver != null) {
    // "An item over $100" is about the item's price, not 3 × $40 on one line.
    for (const li of e.lineItems ?? []) {
      const raw = li.quantity > 0 ? Number(li.unitPrice) || 0 : Number(li.total) || 0;
      // Lines are in the receipt currency; the threshold is in company currency.
      const price = raw * receiptRate(e);
      if (price > r.itemOver) items[li.id] = `items over ${money(r.itemOver)}`;
    }
  }
  return { bill, items };
}

export function explanationRuleText(settings: ExpenseSettings): string[] {
  const r = settings.explanations;
  const out: string[] = [];
  if (r.itemOver != null) out.push(`any single item over ${money(r.itemOver)}`);
  if (r.billOver != null) out.push(`any bill over ${money(r.billOver)}`);
  if (r.categories.length) out.push(`every ${r.categories.join(', ')} expense`);
  if (r.outOfPolicy) out.push('anything flagged out of policy');
  return out;
}

/** Everything still blocking submit, as plain sentences. */
export function submitBlockers(
  e: Expense,
  state: Pick<AppState, 'policies' | 'expenseSettings'>,
  opts: { manual: boolean }
): string[] {
  const settings = getExpenseSettings(state);
  const ev = evaluateExpenseFull(e, state);
  const out: string[] = [];
  if (!e.merchant.trim()) out.push('Add the merchant.');
  if (e.currency && e.originalAmount != null && !(e.fx && e.fx.rate > 0)) {
    out.push(`We can’t convert ${e.currency} yet — enter the bill total in your company currency instead.`);
  } else if (!(e.amount > 0)) out.push('Add the bill total.');
  const filled = (e.lineItems ?? []).filter(isFilledLine);
  if (opts.manual && itemizationRequired(settings, e.amount) && filled.length === 0) {
    out.push('Your company requires every item to be listed — add the items on this bill.');
  }
  if (filled.some((li) => !li.description.trim())) out.push('Every item needs a description.');
  if (!ev.recon.ok && filled.length > 0)
    out.push('Items don’t add up to the total — fix the prices, tax or tip.');
  const needs = explanationNeeds({ ...e, lineItems: filled }, settings, ev.status);
  if (needs.bill.length && !e.explanation?.trim())
    out.push(`Add an explanation for this bill (required for ${needs.bill.join(' and ')}).`);
  const missingLines = filled.filter((li) => needs.items[li.id] && !li.explanation?.trim());
  if (missingLines.length)
    out.push(
      `Explain ${missingLines.length === 1 ? `“${missingLines[0].description || 'item'}”` : `${missingLines.length} items`} (required for ${Object.values(needs.items)[0]}).`
    );
  if (settings.requireScan && e.hasReceipt && e.source !== 'scan' && e.receiptImage)
    out.push('Your company requires receipts to be scanned — use Scan receipt.');
  return out;
}

/* ------------------------------------------------------------------ */
/* Pre-approvals & auto-approval                                       */
/* ------------------------------------------------------------------ */

export const shortId = (id: string, prefix: string) =>
  `${prefix}-${id
    .replace(/[^a-z0-9]/gi, '')
    .slice(-5)
    .toUpperCase()}`;
export const preApprovalRef = (p: Pick<ExpensePreApproval, 'id'>) => shortId(p.id, 'PA');
export const expenseRef = (e: Pick<Expense, 'id'>) => shortId(e.id, 'EX');

export interface MatchCheck {
  label: string;
  ok: boolean;
}

/** The per-condition breakdown of whether an expense matches a pre-approval. */
export function preApprovalChecks(
  e: Pick<Expense, 'userId' | 'category' | 'date' | 'amount'>,
  p: ExpensePreApproval,
  tolerancePct: number
): MatchCheck[] {
  const cap = round2(p.estimate * (1 + tolerancePct / 100));
  return [
    { label: 'Same employee', ok: p.userId === e.userId },
    { label: `Category is ${p.category}`, ok: p.category === e.category },
    {
      label: `Dated within the approved window`,
      ok: e.date >= p.startDate && e.date <= p.endDate,
    },
    {
      label: `${money2(e.amount)} is within ${money2(p.estimate)} + ${tolerancePct}% (${money2(cap)})`,
      ok: e.amount <= cap + 1e-9,
    },
  ];
}

const usable = (p: ExpensePreApproval, expenseId?: string) =>
  p.status === 'approved' && (!p.usedByExpenseId || p.usedByExpenseId === expenseId);

/** The approved, unused pre-approval this expense satisfies, if any. */
export function findPreApprovalMatch(
  e: Pick<Expense, 'id' | 'userId' | 'category' | 'date' | 'amount'>,
  preApprovals: ExpensePreApproval[] | undefined,
  settings: ExpenseSettings
): ExpensePreApproval | null {
  if (!settings.autoApprove.matchPreApprovals || !(e.amount > 0)) return null;
  const tol = settings.autoApprove.tolerancePct;
  const hits = (preApprovals ?? []).filter(
    (p) => usable(p, e.id) && preApprovalChecks(e, p, tol).every((c) => c.ok)
  );
  // Prefer the tightest estimate so a big approval isn't burned on a small bill.
  return hits.sort((a, b) => a.estimate - b.estimate)[0] ?? null;
}

/** Closest same-employee/category pre-approval that did NOT match (for transparency). */
export function nearestPreApproval(
  e: Pick<Expense, 'id' | 'userId' | 'category' | 'date' | 'amount'>,
  preApprovals: ExpensePreApproval[] | undefined
): ExpensePreApproval | null {
  return (
    (preApprovals ?? []).find((p) => usable(p, e.id) && p.userId === e.userId && p.category === e.category) ??
    null
  );
}

export interface AutoApprovalDecision {
  approval: ExpenseAutoApproval | null;
  /** Why it was NOT auto-approved (plain English), when it wasn't. */
  why: string[];
  /** The limit that applied (for display). */
  limit: number | null;
}

export function autoApproveLimit(
  settings: ExpenseSettings,
  category: ExpenseCategory,
  city?: string
): number | null {
  const a = settings.autoApprove;
  const catMax = a.categoryMax?.[category];
  if (catMax === null) return null; // never auto-approve this category
  const cp = cityPolicyFor(settings, city);
  return cp.rule?.autoApproveUpTo ?? catMax ?? a.maxAmount;
}

/** Why a foreign-currency expense must be reviewed by a person (null = fine). */
export function fxAutoApprovalBlock(e: Pick<Expense, 'currency' | 'originalAmount' | 'fx'>): string | null {
  if (!isConverted(e)) return null;
  const c = normCurrency(e.currency);
  if (!e.fx || !(e.fx.rate > 0)) return `No exchange rate for ${c} — a manager must confirm the amount.`;
  if (e.fx.estimated) return `Paid in ${c} and converted at an estimated rate — a manager must confirm the amount.`;
  return null;
}

/** Decide whether a just-submitted expense is approved automatically. */
export function decideAutoApproval(
  e: Expense,
  state: Pick<AppState, 'policies' | 'expenseSettings' | 'expensePreApprovals'>,
  now = new Date().toISOString()
): AutoApprovalDecision {
  const settings = getExpenseSettings(state);
  const ev = evaluateExpenseFull(e, state);
  // A foreign receipt converted at an estimated (or unknown) rate is NEVER
  // auto-approved — a manager confirms the real amount.
  const fxWhy = fxAutoApprovalBlock(e);

  // 1) A manager already said yes in advance.
  const pa = findPreApprovalMatch(e, state.expensePreApprovals, settings);
  if (pa && ev.recon.ok && !fxWhy) {
    return {
      approval: {
        kind: 'pre_approval',
        rule: `Matched pre-approval #${preApprovalRef(pa)} (${money2(pa.estimate)} approved by ${pa.decidedByName ?? 'manager'})`,
        at: now,
        preApprovalId: pa.id,
      },
      why: [],
      limit: null,
    };
  }

  // 2) Company auto-approval rule.
  const a = settings.autoApprove;
  const limit = autoApproveLimit(settings, e.category, e.city);
  const why: string[] = [];
  if (!(e.amount > 0)) why.push('No amount yet.');
  if (!a.enabled) why.push('Auto-approval is off for this company.');
  if (limit == null) why.push(`${e.category} expenses always need a manager.`);
  else if (e.amount > limit) why.push(`${money2(e.amount)} is over the ${money(limit)} auto-approve limit.`);
  if (ev.status !== 'in') why.push('It has policy flags.');
  if (a.requireReceipt && !e.hasReceipt) why.push('No receipt attached.');
  if (!ev.recon.ok) why.push('Items don’t add up to the total.');
  if (fxWhy) why.push(fxWhy);
  if (why.length === 0 && limit != null) {
    const cityRule = cityPolicyFor(settings, e.city).rule;
    const scope =
      cityRule?.autoApproveUpTo != null
        ? `${cityRule.city} rule`
        : a.categoryMax?.[e.category] != null
          ? `${e.category} limit`
          : 'company limit';
    return {
      approval: {
        kind: 'policy',
        rule: `In policy and under ${money(limit)} (${scope})`,
        at: now,
      },
      why: [],
      limit,
    };
  }
  return { approval: null, why, limit };
}

/** Plain-English summary of the auto-approval setup, for employees & PDFs. */
export function autoApprovalRuleText(settings: ExpenseSettings): string {
  const a = settings.autoApprove;
  if (!a.enabled) return 'Every expense is reviewed by a manager.';
  return `Expenses fully in policy and up to ${money(a.maxAmount)}${
    a.requireReceipt ? ' with a receipt' : ''
  } are approved automatically.`;
}

/* ------------------------------------------------------------------ */
/* Budget                                                              */
/* ------------------------------------------------------------------ */

export interface BudgetSnapshot {
  budget?: Budget;
  label: string;
  limit: number;
  tripSpend: number;
  expenseSpend: number;
  used: number;
  remaining: number;
}

/** Budget for an employee (their own, else their department's), trips + expenses. */
export function budgetSnapshot(
  state: Pick<AppState, 'budgets' | 'bookings' | 'expenses' | 'users'> & Partial<Pick<AppState, 'company'>>,
  userId: string,
  now: Date | number = Date.now()
): BudgetSnapshot | null {
  const user = state.users.find((u) => u.id === userId);
  const emp = state.budgets.find((b) => b.scope === 'employee' && b.refId === userId);
  const dept = user
    ? state.budgets.find((b) => b.scope === 'department' && b.refId === user.department)
    : undefined;
  const budget = emp ?? dept;
  if (!budget) return null;
  const inScope = (uid2: string) =>
    emp ? uid2 === userId : state.users.find((u) => u.id === uid2)?.department === user?.department;
  // Only the budget's current period counts (company time zone): trips by
  // booking date, expenses by the date on the receipt.
  const tz = companyTimeZone(state.company);
  const win = budgetWindow(budget.period, now, tz);
  const tripSpend = emp
    ? spendInWindow(state.bookings, 'employee', userId, win, tz)
    : spendInWindow(state.bookings, 'department', user?.department ?? null, win, tz);
  const expenseSpend = state.expenses
    .filter((x) => (x.status === 'approved' || x.status === 'reimbursed') && inScope(x.userId))
    .filter((x) => {
      const d = dayKey(x.date, tz);
      return !!d && d >= win.start && d < win.end;
    })
    .reduce((s, x) => s + x.amount, 0);
  const used = round2(tripSpend + expenseSpend);
  return {
    budget,
    label: emp
      ? `${user?.name ?? 'Employee'} — ${budget.period}ly budget (${win.label})`
      : `${budget.label} department — ${budget.period}ly budget (${win.label})`,
    limit: budget.limit,
    tripSpend,
    expenseSpend: round2(expenseSpend),
    used,
    remaining: round2(budget.limit - used),
  };
}

/* ------------------------------------------------------------------ */
/* Draft ↔ expense                                                     */
/* ------------------------------------------------------------------ */

export function emptyDraftData(today: string): ExpenseDraftData {
  return {
    merchant: '',
    category: 'Meals',
    amount: '',
    date: today,
    city: '',
    nights: '',
    tripId: '',
    note: '',
    explanation: '',
    showBillExplanation: false,
    itemize: false,
    lineItems: [],
    tax: '',
    tip: '',
    adjustments: '',
    hasReceipt: false,
    source: 'manual',
  };
}

/** Build the Expense a draft would submit as (used for live policy checks too). */
export function draftToExpense(
  d: ExpenseDraftData,
  userId: string,
  id = 'draft',
  companyCurrency = 'USD'
): Expense {
  const items = d.itemize || d.source === 'scan' ? d.lineItems.filter(isFilledLine) : [];
  const entered = round2(parseAmount(d.amount));
  // A receipt in another currency keeps its own amount and is converted to the
  // company currency (live rate when we have one, else an estimate).
  const home = normCurrency(companyCurrency) || 'USD';
  const cur = normCurrency(d.currency);
  const foreign = !!cur && cur !== home;
  const fx = foreign
    ? d.fx && normCurrency(d.fx.from) === cur && normCurrency(d.fx.to) === home && d.fx.rate > 0
      ? d.fx
      : fallbackRate(cur, home) ?? undefined
    : undefined;
  const amount = foreign ? (fx ? convertAmount(entered, fx) : 0) : entered;
  return {
    id,
    userId,
    merchant: d.merchant.trim(),
    category: d.category,
    amount,
    date: d.date,
    status: 'submitted',
    hasReceipt: d.hasReceipt,
    receiptImage: d.receiptImage,
    receiptName: d.receiptName,
    receiptKind: d.receiptKind,
    note: d.note.trim() || undefined,
    tripId: d.tripId || undefined,
    city: d.city.trim() || undefined,
    nights: d.category === 'Lodging' && parseAmount(d.nights) > 0 ? parseAmount(d.nights) : undefined,
    explanation: d.explanation.trim() || undefined,
    lineItems: items.length
      ? items.map((li) => ({
          ...li,
          description: li.description.trim(),
          explanation: li.explanation?.trim() || undefined,
        }))
      : undefined,
    tax: items.length && parseAmount(d.tax) ? round2(parseAmount(d.tax)) : undefined,
    tip: items.length && parseAmount(d.tip) ? round2(parseAmount(d.tip)) : undefined,
    adjustments: items.length && parseAmount(d.adjustments) ? round2(parseAmount(d.adjustments)) : undefined,
    receiptSubtotal: d.receiptSubtotal,
    currency: foreign ? cur : undefined,
    originalAmount: foreign ? entered : undefined,
    fx,
    source: d.source,
    scanSource: d.scanSource,
    scanConfidence: d.scanConfidence,
    paidWith: d.paidWith,
    reimbursable: d.paidWith === 'personal' ? true : undefined,
  };
}

/** A draft is worth keeping once anything meaningful has been entered. */
export function draftHasContent(d: ExpenseDraftData): boolean {
  return Boolean(
    d.merchant.trim() ||
    d.amount.trim() ||
    d.receiptImage ||
    d.note.trim() ||
    d.explanation.trim() ||
    d.lineItems.some(isFilledLine)
  );
}
