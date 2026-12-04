'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AccessControl,
  AppState,
  Billing,
  Company,
  Net30KycFields,
  KycStatus,
  Booking,
  BookingApprovalMode,
  Budget,
  BudgetScope,
  CheckoutField,
  GuestBookingMode,
  Expense,
  ExpenseStatus,
  IntegrationStatus,
  InventoryOption,
  OnboardingProfile,
  Policy,
  PlannedItem,
  PolicyChange,
  PolicyChangeRequest,
  Role,
  TripPlan,
  User,
  LiveBookingContext,
  ExpenseAutoApproval,
  ExpenseDraft,
  ExpensePreApproval,
  ExpenseSettings,
  AppNotification,
  AutoPolicyMode,
  AutoPolicyState,
} from './types';
import {
  DEFAULT_EXPENSE_SETTINGS,
  decideAutoApproval,
  fxAutoApprovalBlock,
  findPreApprovalMatch,
  getExpenseSettings,
  preApprovalRef,
  reconcile,
} from './expenseRules';
import { SEED } from './seed';
import { autoBookOnApproval, type AutoBookResult } from './approvalBooking';
import { uid, todayISO, money, dateRange } from './format';
import { rewardsFor } from './rewards';
import {
  RIDE_PROVIDER_LABEL,
  type RideProvider,
  type RidePolicy,
  type RidePolicyAction,
} from './rideshare';
import { sendEmail } from './email';
import { syncMemberAccess } from './auth/client';
import { notifyChat } from './notify';
import { type DunningState } from './dunning';
import { useInvoiceDunning } from './invoiceSync';
import { fetchWorkspace, pushWorkspace } from './workspaceSync';
import { belongsTo, isDemoCompany, stripDemoRecords } from './tenantGuard';
import { companyTimeZone } from './dates';
import { bookingSpendDay, budgetPeriodFor, budgetWindow, spendForPeriod } from './budgetPeriod';
import { sendGuardEmails } from './budgetAlertClaim';
import {
  approveRecommendation,
  autoPolicyOf,
  dismissRecommendation,
  runGuard,
  setMode as setAutoMode,
  undoChange,
  type OutgoingEmail,
} from './autoPolicy';

const STORAGE_KEY = 'hv_ent_demo_v2';

/** Deliver the emails an auto-policy / budget-alert pass produced. */
function sendAll(emails: OutgoingEmail[]): void {
  for (const e of emails) sendEmail(e.template, e.to, e.data);
}

/**
 * Each company a rep enters gets its OWN persisted workspace, keyed by company
 * id, so accounts are genuinely separate — bookings, expenses, people and
 * settings made inside one account never leak into another (or into the demo
 * owner workspace). The default key is the owner's own login.
 */
const acctKey = (id?: string | null): string =>
  id ? `hv_ent_acct_${id}` : STORAGE_KEY;

/** Back-fill slices added after a browser last saved its workspace. */
function mergeLoaded(s: AppState): AppState {
  // Union the live integrations catalog with the saved one: keep every persisted
  // integration (and its connection status), but ADD any catalog entries the
  // seed has that this saved workspace predates — e.g. a newly shipped
  // integration like Microsoft Teams. Without this, a workspace saved before an
  // integration existed would never show it, so new deploys look "missing".
  const savedIntegrations = s.integrations ?? [];
  const savedIds = new Set(savedIntegrations.map((i) => i.id));
  const integrations = [
    ...savedIntegrations,
    ...SEED.integrations.filter((i) => !savedIds.has(i.id)),
  ];
  // Expenses v2: a demo workspace saved before itemized expenses existed gets
  // the new demo expenses/pre-approvals once (no expenseSettings = predates it).
  // Real companies never inherit demo records.
  const expenseBackfill = !s.expenseSettings && s.company?.id === SEED.company.id;
  const savedExpenseIds = new Set((s.expenses ?? []).map((e) => e.id));
  // Only the demo company may fall back to the seeded demo records. A real
  // company's missing slices default to EMPTY — never to Northwind's data.
  const demo = isDemoCompany(s.company?.id);
  const owner = SEED.users.find((u) => u.id === 'u_admin') ?? SEED.users[0];
  const base: AppState = demo
    ? SEED
    : {
        ...SEED,
        users: owner ? [owner] : [],
        bookings: [],
        expenses: [],
        points: [],
        budgets: [],
        tripPlans: [],
        policyChangeRequests: [],
        expensePreApprovals: [],
        expenseDrafts: [],
        history: [],
        notifications: [],
        autoPolicy: undefined,
        budgetAlertsSent: {},
      };
  return stripDemoRecords({
    ...base,
    ...s,
    expenses: expenseBackfill
      ? [...SEED.expenses.filter((e) => !savedExpenseIds.has(e.id)), ...(s.expenses ?? [])]
      : s.expenses ?? base.expenses,
    expenseSettings: s.expenseSettings ?? (expenseBackfill ? SEED.expenseSettings : undefined),
    expensePreApprovals: s.expensePreApprovals ?? (expenseBackfill ? SEED.expensePreApprovals : []),
    expenseDrafts: s.expenseDrafts ?? [],
    integrations,
    billing: s.billing ?? SEED.billing,
    accountingMap: s.accountingMap ?? SEED.accountingMap,
    history: s.history ?? base.history,
    // Seeded auto-policy demo content belongs to the demo company only.
    autoPolicy: s.autoPolicy ?? (s.company?.id === SEED.company.id ? SEED.autoPolicy : undefined),
    company: {
      ...SEED.company,
      ...s.company,
      // Backfill the self-guided setup block onto workspaces saved before it
      // existed (incl. the demo), so account admins still get walked through the
      // onboarding wizard. A completed setup keeps its completedAt and won't
      // re-show.
      setup: s.company?.setup ?? {
        required: true,
        domainSelfJoin: {
          enabled: false,
          domains: s.company?.domain ? [s.company.domain] : [],
        },
      },
    },
  });
}

/**
 * Self-signup: create the new company as its OWN account (fresh id, empty
 * workspace + the onboarding answers), cache it, point this browser at it and
 * save it to the shared server store — so it's a real, separate tenant that
 * other devices and Nova can see. Never touches the demo workspace.
 */
export function provisionSignupCompany(
  ctx: { id: string; name: string; domain: string },
  profile: OnboardingProfile
): AppState {
  const base = seedAccount(ctx);
  const state: AppState = {
    ...applyOnboarding(base, profile),
    activeUserId: 'u_admin',
  };
  try {
    localStorage.setItem(acctKey(ctx.id), JSON.stringify({ state, role: 'admin', rev: Date.now() }));
    localStorage.setItem('hv_ent_active_account', JSON.stringify({ id: ctx.id, name: ctx.name, domain: ctx.domain }));
    sessionStorage.removeItem('hv_view_as');
    sessionStorage.removeItem('hv_view_as_ctx');
    window.dispatchEvent(new Event('hv-account-change'));
  } catch {
    /* ignore storage errors — the server copy below still lands */
  }
  void pushWorkspace(ctx.id, state, 'admin');
  return state;
}

/**
 * When the shared server workspace is adopted, it must NOT clobber records the
 * current device just created and hasn't synced yet. A freshly-booked trip that
 * needs approval (status 'pending_approval') is only in local state + the fast
 * localStorage cache until the debounced push lands; if a slightly-stale remote
 * arrives first, a wholesale replace would make that trip vanish from both "My
 * trips" and "Pending approvals". So for the user-append collections, we take
 * remote as the source of truth for shared edits (e.g. an approval decided
 * elsewhere, matched by id) but KEEP any local-only records remote hasn't caught
 * up on. Nothing here hard-deletes, so this can't resurrect a removed record.
 */
function reconcileRemote(local: AppState, remote: AppState): AppState {
  // Never carry records across companies: if what's on screen isn't this
  // company's workspace, the server copy wins outright.
  if (!remote.company?.id || !belongsTo(local, remote.company.id)) return stripDemoRecords(remote);
  const keepLocalOnly = <T extends { id: string }>(
    remoteArr: T[] | undefined,
    localArr: T[] | undefined,
  ): T[] | undefined => {
    const r = remoteArr ?? [];
    const l = localArr ?? [];
    if (r.length === 0 && l.length === 0) return remoteArr; // preserve original shape (maybe undefined)
    const remoteIds = new Set(r.map((x) => x.id));
    const localOnly = l.filter((x) => !remoteIds.has(x.id));
    // Prepend local-only (most-recently created) so new trips stay at the top.
    return localOnly.length ? [...localOnly, ...r] : r;
  };
  return stripDemoRecords(preserveConfig(local, {
    ...remote,
    bookings: keepLocalOnly(remote.bookings, local.bookings) ?? remote.bookings,
    expenses: keepLocalOnly(remote.expenses, local.expenses) ?? remote.expenses,
    points: keepLocalOnly(remote.points, local.points) ?? remote.points,
    policyChangeRequests: keepLocalOnly(remote.policyChangeRequests, local.policyChangeRequests),
    tripPlans: keepLocalOnly(remote.tripPlans, local.tripPlans),
    expensePreApprovals: keepLocalOnly(remote.expensePreApprovals, local.expensePreApprovals),
    expenseDrafts: keepLocalOnly(remote.expenseDrafts, local.expenseDrafts),
  }));
}

/**
 * Admin-owned *configuration* must not be reverted when we adopt an external
 * copy of the workspace — a slightly-stale server pull, or (more commonly) a
 * write the Nova CRM made for an unrelated reason (e.g. sending/approving KYC),
 * which fires `hv-view-as-change` and makes the customer tab re-read a copy that
 * predates the admin's latest settings. Root cause of three reported bugs:
 *   - the guided-setup wizard re-appearing after it was completed,
 *   - the company "approval required" mode silently reverting (so approval-
 *     required bookings stopped routing to Approvals),
 *   - budget edits "not reflecting".
 * We keep the local value ONLY when the incoming copy is clearly behind (a
 * completed setup vs. an uncompleted one; a non-empty budget/policy list vs. an
 * empty one; a stricter approval mode vs. the default). A genuine cross-device
 * change (which carries real, non-empty values) still wins.
 */
function preserveConfig(local: AppState, next: AppState): AppState {
  const curSetup = local.company?.setup;
  const nextSetup = next.company?.setup;
  // A completed setup is sticky: never let an uncompleted copy re-open the wizard.
  const setup = curSetup?.completedAt && !nextSetup?.completedAt ? curSetup : nextSetup;
  // Keep a non-default company approval mode if the incoming copy is default/open.
  const nextMode = next.company?.approvalMode;
  const curMode = local.company?.approvalMode;
  const approvalMode =
    curMode && curMode !== 'open' && (!nextMode || nextMode === 'open') ? curMode : nextMode;
  const company = { ...next.company, setup, approvalMode };
  const keepIfIncomingEmpty = <T,>(cur: T[] | undefined, inc: T[] | undefined) =>
    (inc?.length ?? 0) === 0 && (cur?.length ?? 0) > 0 ? cur : inc;
  return {
    ...next,
    company,
    budgets: keepIfIncomingEmpty(local.budgets, next.budgets) ?? next.budgets,
    policies: keepIfIncomingEmpty(local.policies, next.policies) ?? next.policies,
    departmentApprovalModes:
      next.departmentApprovalModes && Object.keys(next.departmentApprovalModes).length === 0
        ? local.departmentApprovalModes
        : next.departmentApprovalModes,
  };
}

/**
 * After a real login we only know the signed-in user's id; their workspace may
 * still be loading from the server. The hint is applied (and cleared) as soon as
 * that user exists in the loaded workspace of the SAME company.
 */
const LOGIN_HINT_KEY = 'hv_ent_login_user';
function readLoginHint(): { companyId?: string | null; userId?: string; role?: Role } | null {
  try {
    const raw = localStorage.getItem(LOGIN_HINT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function loginHintRole(companyId: string | null): Role | undefined {
  const h = readLoginHint();
  return h && (h.companyId ?? null) === companyId ? h.role : undefined;
}
function applyLoginHint(s: AppState, companyId: string | null): AppState {
  const h = readLoginHint();
  if (!h?.userId || (h.companyId ?? null) !== companyId) return s;
  if (!s.users.some((u) => u.id === h.userId)) return s;
  try {
    localStorage.removeItem(LOGIN_HINT_KEY);
  } catch {
    /* ignore */
  }
  return s.activeUserId === h.userId ? s : { ...s, activeUserId: h.userId };
}

/** The demo/experience mode. 'demo' = the rich seeded workspace; 'fresh' = a
 *  brand-new empty company, for walking the true new-user experience. */
export function readExperience(): 'demo' | 'fresh' {
  try {
    return localStorage.getItem('hv_ent_experience') === 'fresh' ? 'fresh' : 'demo';
  } catch {
    return 'demo';
  }
}

/** A brand-new company workspace: just the owner, default policies, and no
 *  activity at all — what an account looks like the moment it's created. */
function freshSeed(): AppState {
  const owner = SEED.users.find((u) => u.id === 'u_admin') ?? SEED.users[0];
  return {
    ...SEED,
    users: owner ? [owner] : SEED.users.slice(0, 1),
    activeUserId: owner?.id ?? SEED.activeUserId,
    bookings: [],
    expenses: [],
    points: [],
    tripPlans: [],
    budgets: [],
    expenseSettings: DEFAULT_EXPENSE_SETTINGS,
    expensePreApprovals: [],
    expenseDrafts: [],
    autoPolicy: undefined,
    notifications: [],
    budgetAlertsSent: {},
  };
}

/** The base workspace for the default login, honoring the experience mode. */
function defaultBase(): AppState {
  return readExperience() === 'fresh' ? freshSeed() : SEED;
}

/** Apply a self-signup onboarding profile to a workspace (pure). */
function applyOnboarding(s: AppState, profile: OnboardingProfile): AppState {
  const newInvites = profile.invites
    .map((e) => e.trim())
    .filter(Boolean)
    .filter(
      (e) => !s.users.some((u) => u.email.toLowerCase() === e.toLowerCase())
    )
    .map((email) => ({
      id: uid('u'),
      name: email
        .split('@')[0]
        .replace(/[._]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase()),
      email,
      role: 'employee' as const,
      department: 'Unassigned',
      title: 'Teammate',
      status: 'invited' as const,
      loyalty: [],
      personalLinked: false,
    }));
  const ownerName = [profile.firstName, profile.lastName]
    .map((x) => (x ?? '').trim())
    .filter(Boolean)
    .join(' ');
  return {
    ...s,
    company: {
      ...s.company,
      name: profile.companyName || s.company.name,
      currency: profile.currency || s.company.currency,
    },
    onboarding: profile,
    users: [
      // Name + email the signed-up owner (the admin account) from signup.
      ...s.users.map((u) =>
        u.id === 'u_admin'
          ? {
              ...u,
              name: ownerName || u.name,
              email: profile.workEmail || u.email,
            }
          : u
      ),
      ...newInvites,
    ],
    integrations: s.integrations.map((i) =>
      profile.integrations.includes(i.id)
        ? { ...i, status: 'requested' as const }
        : i
    ),
  };
}

/** A clean workspace for a newly-entered company: seed structure (users,
 *  policies, access rules) with the company's own identity and zero activity. */
function seedAccount(ctx: { id?: string; name: string; domain: string }): AppState {
  // Start from just the owner admin — a brand-new customer must NOT inherit the
  // demo company's roster, bookings, budgets or history. The owner is renamed to
  // the champion when the account is provisioned / the admin completes setup.
  const owner = SEED.users.find((u) => u.id === 'u_admin') ?? SEED.users[0];
  return {
    ...SEED,
    company: {
      ...SEED.company,
      id: ctx.id ?? SEED.company.id,
      name: ctx.name,
      domain: ctx.domain || SEED.company.domain,
      // A freshly-provisioned account requires guided setup on first admin
      // access; the rep can switch this off from inside the account.
      setup: {
        required: true,
        signInMethod: undefined,
        domainSelfJoin: { enabled: false, domains: ctx.domain ? [ctx.domain] : [] },
      },
    },
    users: owner ? [owner] : SEED.users.slice(0, 1),
    activeUserId: owner?.id ?? SEED.activeUserId,
    bookings: [],
    expenses: [],
    points: [],
    budgets: [],
    tripPlans: [],
    policyChangeRequests: [],
    expenseSettings: DEFAULT_EXPENSE_SETTINGS,
    expensePreApprovals: [],
    expenseDrafts: [],
    // A brand-new company has no history yet — don't inherit the demo's seeded
    // 6-month savings curve, or analytics would show spend/savings with zero
    // bookings. Reports derive the monthly series from real bookings anyway.
    history: [],
    autoPolicy: undefined,
    notifications: [],
    budgetAlertsSent: {},
  };
}

/** Order flight cabins so we can compare "is this above the allowed cabin?". */
function cabinRank(cabin: string): number {
  const c = cabin.toLowerCase();
  if (c.includes('first')) return 3;
  if (c.includes('business')) return 2;
  if (c.includes('premium')) return 1;
  return 0; // economy / anything else
}

export interface PolicyFlag {
  policy: Policy;
  message: string;
}

export interface StoreApi {
  state: AppState;
  activeUser: User;
  role: Role; // effective role (respects "view as")
  setRole: (r: Role) => void;
  /** True when the effective user is a company-wide (super) admin. */
  isSuperAdmin: boolean;
  /** True when the active user can see ALL company data (owner, or a role /
   *  department the company granted full access, or a per-user grant). */
  fullAccess: boolean;
  /** Whether a given user has full company-wide data visibility. */
  userHasFullAccess: (u?: User | null) => boolean;
  /** The ids of everyone who reports (directly or indirectly) to a manager. */
  directReportIds: (managerId: string) => string[];
  /** The company's data-access configuration (which roles/departments see all). */
  accessControl: AccessControl;
  setAccessControl: (patch: Partial<AccessControl>) => void;
  /** True when a Nova rep is viewing this company's account from the CRM. */
  viewingAs: boolean;
  setActiveUser: (id: string) => void;

  userById: (id: string) => User | undefined;
  /** Committed booking spend for a scope in its budget's CURRENT period (the
   *  scope's own budget period, else the calendar year), by booking date in
   *  the company's time zone. See src/lib/budgetPeriod.ts. */
  spentForScope: (
    scope: BudgetScope,
    refId: string | null,
    opts?: { period?: Budget['period']; now?: Date | number }
  ) => number;
  /** Company-wide spend / savings in the company budget's current period. */
  companySpend: number;
  companySavings: number;
  /** Invoiced-billing collections state — drives late fees and the hard
   *  booking shut-off (card-only at 3 weeks, paused at 4+). */
  dunning: DunningState;
  pointsBalance: (userId: string) => number;

  /** Travel-policy flags for an option. `department` (defaults to the active
   *  user's) also applies that department's auto-policy rules. */
  evaluatePolicies: (opt: InventoryOption, startDate: string, department?: string) => PolicyFlag[];

  inviteUser: (data: {
    name: string;
    firstName?: string;
    lastName?: string;
    email: string;
    department: string;
    title: string;
    role: Role;
  }) => void;
  updateUser: (
    id: string,
    patch: Partial<
      Pick<
        User,
        'name' | 'title' | 'department' | 'role' | 'status' | 'approvalMode' | 'managerId' | 'fullAccess' | 'superAdmin' | 'travelProfile' | 'canSetDepartmentRules'
      >
    >
  ) => void;
  /** Set a user's home city (used to decide if they need a hotel for an event). */
  setHomeCity: (userId: string, city: string, lat?: number, lng?: number) => void;
  /** Roster sync: set each person's managerId from their HR manager's email
   *  (resolved against the workspace inside the update, so people invited in the
   *  same sync are linked too). Returns nothing; unknown emails are skipped. */
  setManagersByEmail: (links: { email: string; managerEmail: string }[]) => void;
  /** Merge a patch into the company's guided-setup config. */
  setCompanySetup: (patch: Partial<NonNullable<Company['setup']>>) => void;
  /** Mark guided setup complete (stamps completedAt/completedBy). */
  completeSetup: (by: string) => void;
  /** Effective booking approval mode for a traveler (employee override ∨ company default). */
  approvalModeFor: (userId: string) => BookingApprovalMode;
  /** Set the company-wide default approval mode. */
  setCompanyApprovalMode: (mode: BookingApprovalMode) => void;
  /** Set (or clear → 'default') a single employee's approval-mode override. */
  setUserApprovalMode: (userId: string, mode: BookingApprovalMode | 'default') => void;
  setDepartmentApprovalMode: (dept: string, mode: BookingApprovalMode | 'default') => void;
  setBillingMode: (mode: Billing['mode']) => void;
  linkCard: (brand: string, last4: string) => void;
  /** Save (or clear → null) the real Stripe company card returned by the
   *  SetupIntent flow. Mirrors brand/last4 for display and sets mode to 'card'. */
  setCompanyCard: (card: NonNullable<Billing['companyCard']> | null) => void;
  requestNet30: () => void;
  /** Sales-rep only: start Net 30 by sending a KYC form to the account owner. */
  startNet30Kyc: () => void;
  /** Account owner: submit the KYC form → 'received' (waits for HeyVacay review). */
  submitNet30Kyc: (fields: Net30KycFields) => void;
  /** HeyVacay reviewer: set the KYC status (approve unlocks Net 30 + invoicing). */
  setKycStatus: (status: KycStatus, comment?: string) => void;
  /** Account owner: reply to a needs_attention note → back to in_review. */
  respondKyc: (text: string) => void;
  updateBudgetLimit: (id: string, limit: number) => void;
  setScopedBudget: (
    scope: BudgetScope,
    refId: string | null,
    limit: number,
    label?: string
  ) => void;
  addPolicy: (p: Omit<Policy, 'id'>) => void;
  togglePolicy: (id: string) => void;
  updatePolicy: (id: string, patch: Partial<Omit<Policy, 'id'>>) => void;
  removePolicy: (id: string) => void;
  /** Apply a policy change if super admin, else file it for approval. Returns
   *  'applied' or 'requested'. */
  changePolicy: (change: PolicyChange, summary: string) => 'applied' | 'requested';
  resolvePolicyChange: (id: string, approve: boolean) => void;
  book: (args: {
    opt: InventoryOption;
    travelerId: string;
    /** Custom traveler name when booking for someone not in the system. */
    guestName?: string;
    startDate: string;
    endDate: string;
    roomType?: string;
    images?: string[];
    travelerNote?: string;
    /** Admin-defined custom checkout field values (field id → value). */
    customFields?: Record<string, string>;
    eventId?: string;
    eventName?: string;
    /** Event allow-listed stay — skip travel policy (no approval / no block). */
    bypassPolicy?: boolean;
    /** Supplier/booking reference from a real (live) booking, when issued. */
    supplierRef?: string;
    /** Stripe PaymentIntent the charge was made on (for refunds on cancel). */
    stripePaymentIntentId?: string;
    /** Live supplier payload to really book this on approval (approval path). */
    liveContext?: LiveBookingContext;
  }) => Booking;
  /** Record a rideshare booking (Uber/Lyft). The caller resolves the policy
   *  action (allow → confirmed, approve → pending_approval); 'block' never books. */
  bookRide: (args: {
    provider: RideProvider;
    classKey: string;
    label: string;
    action: RidePolicyAction;
    pickupLabel: string;
    dropoffLabel: string;
    fareLow?: number;
    fareHigh?: number;
    travelerId?: string;
    eventId?: string;
    eventName?: string;
    policyNote?: string;
    providerRef?: string;
    providerStatus?: string;
    deepLink?: string;
  }) => Booking;
  /** Set the company-wide rideshare ride-class policy. */
  setCompanyRidePolicy: (policy: RidePolicy) => void;
  /** Company rule: whether booking for a custom/guest name needs approval. */
  guestBookingMode: GuestBookingMode;
  setGuestBookingMode: (mode: GuestBookingMode) => void;
  /** Admin-defined custom checkout fields (project code, trip reason, …). */
  checkoutFields: CheckoutField[];
  setCheckoutFields: (fields: CheckoutField[]) => void;
  cancelBooking: (id: string, note?: string, noteVisible?: boolean) => void;
  /** Manager declines a pending request. A reason is required and always shown
   *  to the traveler, who can then resubmit. */
  declineBooking: (id: string, reason: string) => void;
  /** Traveler resubmits a previously-declined request for approval again. */
  resubmitBooking: (id: string, travelerNote?: string) => void;
  /** Cancel a trip through the refund flow: records the reason + refund. */
  cancelTrip: (
    id: string,
    details: { reason: string; comment?: string; refundAmount: number; cancelDeadline?: string }
  ) => void;
  /** Tie an already-booked trip to an event (no rebooking needed). */
  attachBookingToEvent: (bookingId: string, eventId: string, eventName: string) => void;

  /** Combined flight+hotel trip plans. */
  savePlan: (plan: TripPlan) => void;
  submitPlan: (id: string) => void;
  /** Approve (books both legs + emails the traveler) or decline a plan. */
  resolvePlan: (id: string, approve: boolean, note?: string) => void;
  /** Approve a plan AND really book each leg unattended (flight legs need a
   *  complete traveler travel profile); a blocker stops the whole trip with
   *  'needs_reconfirm' rather than half-booking. */
  resolvePlanLive: (
    id: string,
    approve: boolean,
    note?: string
  ) => Promise<{ status: 'booked' | 'needs_reconfirm' | 'declined'; message?: string }>;
  removePlan: (id: string) => void;
  approveBooking: (id: string, note?: string, noteVisible?: boolean) => void;
  /** Approve AND place the real supplier order unattended when a live payload
   *  was captured and live booking is on; falls back to a local confirm, and
   *  flags a re-confirm instead of booking at a moved price. */
  approveBookingLive: (id: string, note?: string, noteVisible?: boolean) => Promise<AutoBookResult>;
  /** Manager "approve if changed": sends a counter-offer to the traveler. */
  proposeChange: (
    id: string,
    data: {
      note: string;
      newPrice?: number;
      newRoomType?: string;
      newImage?: string;
      oldPrice?: number;
      oldRoomType?: string;
      newLiveContext?: LiveBookingContext;
      newImages?: string[];
      by: string;
    }
  ) => void;
  /** Traveler responds to a counter-offer. Accepting runs the real booking
   *  (supplier order + confirmation email), like a manager approval. */
  respondOffer: (id: string, accept: boolean) => Promise<AutoBookResult | null>;
  /** Send a message in a booking's traveler↔manager chat. */
  sendChat: (
    id: string,
    msg: { authorId: string; author: string; role: 'traveler' | 'manager'; text: string }
  ) => void;
  submitExpense: (data: {
    userId: string;
    merchant: string;
    category: Expense['category'];
    amount: number;
    date: string;
    hasReceipt: boolean;
    receiptImage?: string;
    note?: string;
    tripId?: string;
    reimbursable?: boolean;
    paidWith?: 'company' | 'personal';
  }) => void;
  setPersonalCard: (userId: string, brand: string, last4: string) => void;
  setExpenseStatus: (id: string, status: ExpenseStatus, note?: string) => void;
  redeemPoints: (userId: string, amount: number, reason: string) => void;
  completeOnboarding: (profile: OnboardingProfile) => void;
  setIntegrationStatus: (id: string, status: IntegrationStatus) => void;
  setGlMapping: (category: string, account: string) => void;
  syncExpense: (id: string) => void;
  /** Mark an expense as no longer posted (e.g. after it was removed from the
   *  accounting system when rejected). */
  markExpenseUnsynced: (id: string) => void;
  syncAllApproved: () => void;
  reset: () => void;
  // --- expenses v2: itemized, drafts, pre-approvals, auto-approval ---
  /** Company expense policy with every field defaulted. */
  expenseSettings: ExpenseSettings;
  /** Change expense policy (team admins' edits go to a super admin for approval). */
  updateExpenseSettings: (patch: Partial<ExpenseSettings>, summary: string) => 'applied' | 'requested';
  /** Create/replace an autosaved draft. */
  saveExpenseDraft: (draft: ExpenseDraft) => void;
  deleteExpenseDraft: (id: string) => void;
  /** Submit a full (itemized) expense; runs pre-approval matching + auto-approval. */
  submitItemizedExpense: (
    expense: Omit<Expense, 'id' | 'status'> & { id?: string },
    draftId?: string
  ) => { id: string; autoApproved?: ExpenseAutoApproval };
  /** Manager decision (approve / reject with note / mark reimbursed), recorded in the trail. */
  reviewExpense: (id: string, status: 'approved' | 'rejected' | 'reimbursed', note?: string) => void;
  requestPreApproval: (
    data: Omit<ExpensePreApproval, 'id' | 'status' | 'createdAt' | 'userId'> & { userId?: string }
  ) => string;
  decidePreApproval: (id: string, approve: boolean, note?: string) => void;
  cancelPreApproval: (id: string) => void;
  /** Manager takes back an approved pre-approval that hasn't been used yet (reason required). */
  revokePreApproval: (id: string, reason: string) => boolean;

  /** Auto policies (budget guard): mode, recommendations, change log, rules. */
  autoPolicy: AutoPolicyState;
  setAutoPolicyMode: (mode: AutoPolicyMode) => void;
  /** Apply a pending recommendation (logged + emailed). */
  approveAutoRecommendation: (id: string) => void;
  dismissAutoRecommendation: (id: string) => void;
  /** Restore a logged auto change to its previous values (records the undo). */
  undoAutoChange: (logId: string) => void;
  /** Fire budget alerts + run auto policies now (on load / after spend changes). */
  runBudgetGuard: () => void;
  /** In-app notifications for admins (budget alerts, auto-policy changes). */
  notifications: AppNotification[];
  /** Mark these notifications (or all, when omitted) as read. */
  markNotificationsRead: (ids?: string[]) => void;
}

const Ctx = createContext<StoreApi | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(SEED);
  // Always-current snapshot for async flows (e.g. live auto-book on approve).
  const stateRef = useRef(state);
  stateRef.current = state;
  const [role, setRole] = useState<Role>('admin');
  const [hydrated, setHydrated] = useState(false);
  // The account the traveler app is working in. Persisted (localStorage) so the
  // SAME workspace is shown whether a Nova rep "enters" it or the actual user
  // logs into it — edits made in one are seen in the other. null = default
  // demo workspace. Separately, `repViewing` is true only when a rep is viewing
  // the account (the Nova overlay + KYC review powers); the actual user has it
  // false. The two are independent: which account loads vs. who's looking.
  const [activeAccount, setActiveAccount] = useState<{
    id?: string;
    name: string;
    domain: string;
  } | null>(null);
  const [repViewing, setRepViewing] = useState(false);
  // Don't load ANY workspace until we know which account is active — loading
  // first would briefly render the default (demo) workspace, which showed
  // another company's data and flashed the setup wizard on every page load.
  const [accountRead, setAccountRead] = useState(false);

  // The storage key that's currently loaded into `state`, so the persist
  // effect never writes one account's data under another's key mid-switch.
  const loadedKeyRef = useRef<string | null>(null);
  // Debounce timer for pushing the workspace to the shared server store.
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic revision of the local state (ms epoch, bumped on every save). Any
  // state we ADOPT from elsewhere (another tab's `storage` event, a view-as/CRM
  // re-read, or the async server pull) must carry a strictly-newer rev, so a
  // slightly-stale snapshot can never revert an edit the user just made. This is
  // the guard that makes "click Save and it sticks" true for budgets, approval
  // mode, policies — everything.
  const revRef = useRef<number>(0);

  // Read the active account + rep-viewing flag from storage.
  useEffect(() => {
    const read = () => {
      try {
        const raw = localStorage.getItem('hv_ent_active_account');
        setActiveAccount(raw ? JSON.parse(raw) : null);
      } catch {
        setActiveAccount(null);
      }
      try {
        setRepViewing(!!sessionStorage.getItem('hv_view_as'));
      } catch {
        setRepViewing(false);
      }
      setAccountRead(true);
    };
    read();
    window.addEventListener('hv-account-change', read);
    window.addEventListener('hv-view-as-change', read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener('hv-account-change', read);
      window.removeEventListener('hv-view-as-change', read);
      window.removeEventListener('storage', read);
    };
  }, []);

  // Load the active account's workspace whenever it changes. Each company id
  // maps to its own localStorage key (acctKey); the default login uses the
  // experience-aware base (demo seed, or a fresh empty company).
  useEffect(() => {
    if (!accountRead) return;
    const key = acctKey(activeAccount?.id);
    const switching = loadedKeyRef.current !== key;
    const base = () =>
      activeAccount?.id ? seedAccount(activeAccount) : defaultBase();
    try {
      const raw = localStorage.getItem(key);
      let parsed = raw ? (JSON.parse(raw) as { state?: AppState; role?: Role; rev?: number }) : null;
      // A cached copy under this account's key that belongs to a DIFFERENT
      // company (or is a partial stub) is never shown — discard it.
      if (parsed?.state && activeAccount?.id && !belongsTo(parsed.state, activeAccount.id)) {
        localStorage.removeItem(key);
        parsed = null;
      }
      if (parsed) {
        const nextState = parsed.state ? mergeLoaded(parsed.state) : base();
        if (switching) {
          // New account → load it wholesale and adopt its revision.
          setState(nextState);
          setRole(parsed.role ?? 'admin');
          revRef.current = parsed.rev ?? 0;
        } else if ((parsed.rev ?? 0) > revRef.current) {
          // SAME account, and the stored copy is strictly NEWER than ours — e.g.
          // another tab or the Nova CRM wrote it. Adopt it (keeping local-only
          // records), and move our revision up. A copy that is same-or-older than
          // ours is ignored, so re-read events can never revert a fresh edit.
          revRef.current = parsed.rev ?? revRef.current;
          setState((cur) => {
            const merged = preserveConfig(cur, nextState);
            return JSON.stringify(cur) !== JSON.stringify(merged) ? merged : cur;
          });
          if (parsed.role) setRole((r) => (r !== parsed.role ? (parsed.role as Role) : r));
        }
      } else if (switching) {
        setState(base());
        setRole('admin');
      }
    } catch {
      if (switching) {
        setState(base());
        setRole('admin');
      }
    }
    loadedKeyRef.current = key;
    // A real login points us at a user for this account (see commitRealLogin).
    const hintRole = loginHintRole(activeAccount?.id ?? null);
    if (hintRole) setRole(hintRole);
    setState((s) => applyLoginHint(s, activeAccount?.id ?? null));
    if (switching) setHydrated(true);
  }, [activeAccount, accountRead]);

  // Multi-device sync: for a real company (has an id), the server workspace is
  // the source of truth. After the fast local load above, fetch the shared
  // workspace and adopt it if present; if there's none yet (first device for
  // this company), our local state is pushed up by the persist effect below.
  useEffect(() => {
    const id = activeAccount?.id;
    if (!id) return; // default/demo workspace stays local-only
    const key = acctKey(id);
    let live = true;
    (async () => {
      const remote = await fetchWorkspace(id);
      if (!live || loadedKeyRef.current !== key) return; // account switched meanwhile
      if (remote?.state && belongsTo(remote.state, id)) {
        const base = mergeLoaded(remote.state);
        setState((cur) => {
          // Adopt remote, but keep local-only records (e.g. a just-created
          // pending-approval trip) the stale remote hasn't caught up on.
          const merged = applyLoginHint(reconcileRemote(cur, base), id);
          return JSON.stringify(cur) !== JSON.stringify(merged) ? merged : cur;
        });
        if (remote.role) setRole((r) => (r !== remote.role ? remote.role : r));
        // A fresh sign-in may only know a placeholder name for the company —
        // take the real one from the server.
        const realName = remote.state.company?.name;
        if (realName && (!activeAccount?.name || activeAccount.name === 'Your company')) {
          try {
            localStorage.setItem('hv_ent_active_account', JSON.stringify({ ...activeAccount, name: realName }));
            window.dispatchEvent(new Event('hv-account-change'));
          } catch {
            /* ignore */
          }
        }
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount?.id]);

  // Persist to the CURRENTLY loaded account's key only — localStorage for an
  // instant local cache, and (for a real company) a debounced write-through to
  // the shared server workspace so other devices pick it up.
  useEffect(() => {
    if (!hydrated) return;
    const key = acctKey(activeAccount?.id);
    if (loadedKeyRef.current !== key) return; // mid-switch; skip
    // Stamp this save with a fresh revision so no older snapshot can revert it.
    const rev = Math.max(Date.now(), revRef.current + 1);
    revRef.current = rev;
    try {
      localStorage.setItem(key, JSON.stringify({ state, role, rev }));
    } catch {
      /* ignore */
    }
    const id = activeAccount?.id;
    if (id) {
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
      pushTimerRef.current = setTimeout(() => {
        // Guard again at fire time: don't write one account under another.
        if (loadedKeyRef.current === key && belongsTo(state, id)) void pushWorkspace(id, stripDemoRecords(state), role);
      }, 1200);
    }
  }, [state, role, hydrated, activeAccount]);

  // Flush the latest workspace immediately when the page is hidden/unloaded, so
  // an action taken right before a hard navigation (e.g. booking a trip that
  // needs approval, then the confirm page doing a full-page redirect) still
  // reaches the server instead of being lost with the cancelled 1.2s debounce.
  // pushWorkspace uses keepalive, so the request survives the unload.
  const latestSyncRef = useRef({ state, role });
  latestSyncRef.current = { state, role };
  useEffect(() => {
    const flush = () => {
      const id = activeAccount?.id;
      if (!id || loadedKeyRef.current !== acctKey(id)) return;
      if (pushTimerRef.current) {
        clearTimeout(pushTimerRef.current);
        pushTimerRef.current = null;
      }
      void pushWorkspace(id, latestSyncRef.current.state, latestSyncRef.current.role);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount?.id]);

  // The state exposed to the app. The persisted workspace already carries the
  // right company identity; we re-overlay name/domain so CRM renames show live.
  const effectiveState: AppState = activeAccount
    ? {
        ...state,
        company: {
          ...state.company,
          name: activeAccount.name,
          domain: activeAccount.domain || state.company.domain,
        },
      }
    : state;

  const activeUser =
    state.users.find((u) => u.id === state.activeUserId) ?? state.users[0];
  // A super admin is an admin flagged with company-wide control. A plain admin
  // is a team manager scoped to their department.
  const isSuperAdmin = role === 'admin' && !!activeUser?.superAdmin;

  // Who sees ALL company data: the owner always, plus any role or department
  // the company put on its access list, plus any per-user grant. Companies
  // configure this on the Access & visibility settings.
  const accessControl: AccessControl = state.company.accessControl ?? {
    fullAccessRoles: [],
    fullAccessDepartments: ['Finance'],
  };
  const userHasFullAccess = useCallback(
    (u?: User | null): boolean => {
      if (!u) return false;
      if (u.superAdmin) return true;
      if (u.fullAccess) return true;
      if (accessControl.fullAccessRoles.includes(u.role)) return true;
      if (accessControl.fullAccessDepartments.includes(u.department)) return true;
      return false;
    },
    [accessControl]
  );
  const fullAccess = userHasFullAccess(activeUser);

  const directReportIds = useCallback(
    (managerId: string): string[] => {
      const out: string[] = [];
      const walk = (mid: string) => {
        for (const u of state.users) {
          if (u.managerId === mid && !out.includes(u.id)) {
            out.push(u.id);
            walk(u.id);
          }
        }
      };
      walk(managerId);
      return out;
    },
    [state.users]
  );

  const setAccessControl: StoreApi['setAccessControl'] = useCallback((patch) => {
    setState((s) => {
      const current = s.company.accessControl ?? {
        fullAccessRoles: [],
        fullAccessDepartments: ['Finance'],
      };
      return { ...s, company: { ...s.company, accessControl: { ...current, ...patch } } };
    });
  }, []);

  const userById = useCallback(
    (id: string) => state.users.find((u) => u.id === id),
    [state.users]
  );

  // Budgets measure spend inside their own period (month / quarter / year) by
  // booking date in the company's time zone — never all-time.
  const companyTz = companyTimeZone(state.company);
  const spentForScope: StoreApi['spentForScope'] = useCallback(
    (scope, refId, opts) => {
      const period = opts?.period ?? budgetPeriodFor(state.budgets, scope, refId);
      return spendForPeriod(state.bookings, scope, refId, period, opts?.now ?? Date.now(), companyTz);
    },
    [state.bookings, state.budgets, companyTz]
  );

  const companyWindow = budgetWindow(budgetPeriodFor(state.budgets, 'company', null), Date.now(), companyTz);
  const companyWindowKey = `${companyWindow.start}|${companyWindow.end}`;
  const { companySpend, companySavings } = useMemo(() => {
    const [start, end] = companyWindowKey.split('|');
    let spend = 0;
    let savings = 0;
    for (const b of state.bookings) {
      if (b.status === 'cancelled') continue;
      const d = bookingSpendDay(b, companyTz);
      if (!d || d < start || d >= end) continue;
      spend += b.price || 0;
      savings += b.savings || 0;
    }
    return { companySpend: spend, companySavings: savings };
  }, [state.bookings, companyWindowKey, companyTz]);

  // Collections state for invoiced (Net 30) companies. Only meaningful once
  // hydrated; 'ok' before.
  const net30Active =
    state.billing?.mode === 'net30' && state.billing?.netKyc?.status === 'approved';
  // Derived from the SHARED invoices (Enterprise + Nova see the same records),
  // so a payment confirmed in Nova lifts a booking hold here within seconds.
  const dunning: DunningState = useInvoiceDunning(state.company.id, hydrated && net30Active);

  const pointsBalance = useCallback(
    (userId: string) =>
      state.points
        .filter((p) => p.userId === userId)
        .reduce((s, p) => s + p.delta, 0),
    [state.points]
  );

  const evaluatePolicies = useCallback(
    (opt: InventoryOption, startDate: string, department?: string): PolicyFlag[] => {
      const flags: PolicyFlag[] = [];
      // Department-scoped rules (auto policies) apply only to that department.
      const dept = department ?? activeUser?.department;
      const deptRules = (state.autoPolicy?.rules ?? []).filter((p) => p.department === dept);
      const daysAhead = Math.round(
        (new Date(startDate).getTime() - Date.now()) / 86400000
      );
      // A city-scoped rule only applies to stays in that city.
      const cityMatch = (p: Policy) =>
        !p.city ||
        (opt.location ?? '').toLowerCase().includes(p.city.toLowerCase());

      for (const p of [...state.policies, ...deptRules].filter(
        (x) => x.enabled && (!x.department || x.department === dept)
      )) {
        if (p.type === 'max_nightly' && opt.type === 'hotel' && cityMatch(p)) {
          const nightly = opt.price / (opt.nights || 1);
          if (nightly > Number(p.value))
            flags.push({
              policy: p,
              message: `Nightly rate ~${money(Math.round(nightly))} is over the ${money(Number(p.value))} cap${p.city ? ` for ${p.city}` : ''}${p.department ? ` (${p.department} auto policy)` : ''}.`,
            });
        }
        if (p.type === 'max_hotel_star' && opt.type === 'hotel' && opt.star && cityMatch(p)) {
          if (opt.star > Number(p.value))
            flags.push({
              policy: p,
              message: `${opt.star}-star is above the ${p.value}-star limit.`,
            });
        }
        if (p.type === 'advance_days') {
          if (daysAhead < Number(p.value))
            flags.push({
              policy: p,
              message: `Booked ${daysAhead} day${daysAhead === 1 ? '' : 's'} ahead — policy asks for ${p.value}+ days${p.department ? ` (${p.department} auto policy)` : ''}.`,
            });
        }
        if (
          p.type === 'flight_cabin_by_duration' &&
          opt.type === 'flight' &&
          opt.cabin &&
          opt.durationMins != null &&
          p.tiers &&
          p.tiers.length
        ) {
          const hours = opt.durationMins / 60;
          const tiers = [...p.tiers].sort(
            (a, b) => (a.upToHours ?? Infinity) - (b.upToHours ?? Infinity)
          );
          const tier =
            tiers.find((t) => t.upToHours == null || hours <= t.upToHours) ??
            tiers[tiers.length - 1];
          if (tier && cabinRank(opt.cabin) > cabinRank(tier.cabin)) {
            const len =
              tier.upToHours == null
                ? `over ${tiers[tiers.length - 2]?.upToHours ?? 0}h`
                : `up to ${tier.upToHours}h`;
            flags.push({
              policy: p,
              message: `Flights ${len} allow up to ${tier.cabin}; this is ${opt.cabin}.`,
            });
          }
        }
        if (p.type === 'max_cabin' && opt.type === 'flight' && opt.cabin) {
          if (cabinRank(opt.cabin) > cabinRank(String(p.value)))
            flags.push({
              policy: p,
              message: `${opt.cabin} is above the ${p.value} cabin limit.`,
            });
        }
      }
      return flags;
    },
    [state.policies, state.autoPolicy?.rules, activeUser?.department]
  );

  // Resolution order: per-employee override → per-department override →
  // company default. This mirrors how most TMCs layer policy.
  const approvalModeFor = useCallback(
    (userId: string): BookingApprovalMode => {
      const u = state.users.find((x) => x.id === userId);
      if (u?.approvalMode && u.approvalMode !== 'default') return u.approvalMode;
      const dept = u?.department;
      const deptMode = dept ? state.departmentApprovalModes?.[dept] : undefined;
      if (deptMode) return deptMode;
      return state.company.approvalMode ?? 'open';
    },
    [state.users, state.company.approvalMode, state.departmentApprovalModes]
  );

  const setCompanyApprovalMode: StoreApi['setCompanyApprovalMode'] = useCallback(
    (mode) => setState((s) => ({ ...s, company: { ...s.company, approvalMode: mode } })),
    []
  );

  const setGuestBookingMode: StoreApi['setGuestBookingMode'] = useCallback(
    (mode) => setState((s) => ({ ...s, guestBookingMode: mode })),
    []
  );

  const setCheckoutFields: StoreApi['setCheckoutFields'] = useCallback(
    (fields) => setState((s) => ({ ...s, checkoutFields: fields })),
    []
  );

  const setUserApprovalMode: StoreApi['setUserApprovalMode'] = useCallback(
    (userId, mode) =>
      setState((s) => ({
        ...s,
        users: s.users.map((u) => (u.id === userId ? { ...u, approvalMode: mode } : u)),
      })),
    []
  );

  const setDepartmentApprovalMode: StoreApi['setDepartmentApprovalMode'] = useCallback(
    (dept, mode) =>
      setState((s) => {
        const next = { ...(s.departmentApprovalModes ?? {}) };
        if (mode === 'default') delete next[dept];
        else next[dept] = mode;
        return { ...s, departmentApprovalModes: next };
      }),
    []
  );

  const inviteUser: StoreApi['inviteUser'] = useCallback((data) => {
    setState((s) => {
      const inviter =
        s.users.find((u) => u.id === s.activeUserId)?.name ?? 'Your team admin';
      const roleLabel =
        data.role === 'admin' ? 'Admin' : data.role === 'booker' ? 'Travel booker' : 'Traveler';
      let joinUrl = '/join';
      try {
        joinUrl = `${window.location.origin}/join?email=${encodeURIComponent(data.email)}`;
      } catch {
        /* non-browser */
      }
      sendEmail('invite', data.email, {
        name: data.name,
        company: s.company.name,
        inviter,
        role: roleLabel,
        joinUrl,
      });
      return {
        ...s,
        users: [
          ...s.users,
          {
            id: uid('u'),
            name: data.name,
            firstName: data.firstName ?? data.name.trim().split(/\s+/)[0],
            lastName:
              data.lastName ?? data.name.trim().split(/\s+/).slice(1).join(' '),
            email: data.email,
            role: data.role,
            department: data.department,
            title: data.title,
            status: 'invited',
            loyalty: [],
            personalLinked: false,
          },
        ],
      };
    });
  }, []);

  const updateUser: StoreApi['updateUser'] = useCallback((id, patch) => {
    // Deactivation / role changes also apply to the member's real login
    // (disable + revoke sessions server-side), not just the workspace record.
    const before = stateRef.current.users.find((u) => u.id === id);
    if (before?.email && ('status' in patch || 'role' in patch || 'superAdmin' in patch)) {
      const role = (patch.superAdmin ?? before.superAdmin) ? 'admin' : patch.role ?? before.role;
      syncMemberAccess(stateRef.current.company.id, before.email, {
        ...(patch.status && patch.status !== before.status ? { status: patch.status } : {}),
        ...(role !== before.role || 'role' in patch ? { role } : {}),
      });
    }
    setState((s) => ({
      ...s,
      users: s.users.map((u) => (u.id === id ? { ...u, ...patch } : u)),
    }));
  }, []);

  const setManagersByEmail: StoreApi['setManagersByEmail'] = useCallback((links) => {
    if (!links.length) return;
    setState((s) => {
      const idByEmail = new Map(s.users.map((u) => [u.email.trim().toLowerCase(), u.id]));
      const mgrOf = new Map<string, string>();
      for (const l of links) {
        const uid = idByEmail.get(l.email.trim().toLowerCase());
        const mid = idByEmail.get(l.managerEmail.trim().toLowerCase());
        if (uid && mid && uid !== mid) mgrOf.set(uid, mid);
      }
      if (!mgrOf.size) return s;
      return { ...s, users: s.users.map((u) => (mgrOf.has(u.id) && u.managerId !== mgrOf.get(u.id) ? { ...u, managerId: mgrOf.get(u.id) } : u)) };
    });
  }, []);

  const setHomeCity: StoreApi['setHomeCity'] = useCallback((userId, city, lat, lng) => {
    setState((s) => ({
      ...s,
      users: s.users.map((u) =>
        u.id === userId ? { ...u, homeCity: city, homeLat: lat, homeLng: lng } : u
      ),
    }));
  }, []);

  const setCompanySetup: StoreApi['setCompanySetup'] = useCallback((patch) => {
    setState((s) => ({
      ...s,
      company: { ...s.company, setup: { ...(s.company.setup ?? {}), ...patch } },
    }));
  }, []);

  const completeSetup: StoreApi['completeSetup'] = useCallback((by) => {
    setState((s) => ({
      ...s,
      company: {
        ...s.company,
        setup: {
          ...(s.company.setup ?? {}),
          required: false,
          completedAt: new Date().toISOString(),
          completedBy: by,
        },
      },
    }));
  }, []);

  const setBillingMode: StoreApi['setBillingMode'] = useCallback((mode) => {
    setState((s) => ({ ...s, billing: { ...(s.billing ?? { mode }), mode } }));
  }, []);

  const linkCard: StoreApi['linkCard'] = useCallback((brand, last4) => {
    setState((s) => ({
      ...s,
      billing: { ...(s.billing ?? { mode: 'card' }), mode: 'card', cardBrand: brand, cardLast4: last4 },
    }));
  }, []);

  const setCompanyCard: StoreApi['setCompanyCard'] = useCallback((card) => {
    setState((s) => {
      const base = s.billing ?? { mode: 'card' as const };
      if (!card) {
        // Clear the saved card; leave the billing mode as-is.
        const next = { ...base };
        delete next.companyCard;
        delete next.cardBrand;
        delete next.cardLast4;
        return { ...s, billing: next };
      }
      return {
        ...s,
        billing: {
          ...base,
          mode: 'card',
          companyCard: card,
          cardBrand: card.brand,
          cardLast4: card.last4,
        },
      };
    });
  }, []);

  const requestNet30: StoreApi['requestNet30'] = useCallback(() => {
    setState((s) => ({ ...s, billing: { ...(s.billing ?? { mode: 'employee' }), netRequested: true } }));
  }, []);

  // Sales-rep only: begin Net 30 by sending a KYC form to the account owner
  // (the company's super admin). Net 30 is not active until the owner submits
  // and it's approved.
  const startNet30Kyc: StoreApi['startNet30Kyc'] = useCallback(() => {
    let repName = 'Your HeyVacay rep';
    try {
      repName = localStorage.getItem('hv_crm_me_v1') || repName;
    } catch {
      /* ignore */
    }
    setState((s) => {
      const owner =
        s.users.find((u) => u.role === 'admin' && u.superAdmin) ??
        s.users.find((u) => u.role === 'admin') ??
        s.users[0];
      if (!owner) return s;
      sendEmail('net30Kyc', owner.email, {
        ownerName: owner.name,
        company: s.company.name,
        rep: repName,
      });
      return {
        ...s,
        billing: {
          ...(s.billing ?? { mode: 'employee' as Billing['mode'] }),
          netRequested: true,
          netKyc: {
            status: 'sent',
            rep: repName,
            ownerName: owner.name,
            ownerEmail: owner.email,
            sentAt: todayISO(),
          },
        },
      };
    });
  }, []);

  // Account owner submits the KYC form. This does NOT auto-approve: it goes to
  // 'received' (= we have it) and waits for the HeyVacay team to review.
  const submitNet30Kyc: StoreApi['submitNet30Kyc'] = useCallback((fields: Net30KycFields) => {
    setState((s) => {
      const prev = s.billing?.netKyc;
      if (!prev) return s;
      const now = todayISO();
      return {
        ...s,
        billing: {
          ...(s.billing ?? { mode: 'employee' as Billing['mode'] }),
          netRequested: true,
          netKyc: {
            ...prev,
            status: 'received',
            submittedAt: now,
            fields,
            history: [
              ...(prev.history ?? []),
              { status: 'received', at: now, by: prev.ownerName },
            ],
          },
        },
      };
    });
  }, []);

  // HeyVacay reviewer moves the KYC through its lifecycle. On 'approved' Net 30
  // goes live (unlocking the Invoice Center). 'needs_attention' carries a note
  // telling the account what to fix.
  const setKycStatus: StoreApi['setKycStatus'] = useCallback((status, comment) => {
    let reviewer = 'HeyVacay team';
    try {
      reviewer = localStorage.getItem('hv_crm_me_v1') || reviewer;
    } catch {
      /* ignore */
    }
    setState((s) => {
      const prev = s.billing?.netKyc;
      if (!prev) return s;
      const now = todayISO();
      const approved = status === 'approved';
      return {
        ...s,
        billing: {
          ...(s.billing ?? { mode: 'employee' as Billing['mode'] }),
          ...(approved ? { mode: 'net30' as Billing['mode'] } : {}),
          netKyc: {
            ...prev,
            status,
            reviewer,
            reviewComment: status === 'needs_attention' ? comment : undefined,
            ...(approved ? { approvedAt: now } : {}),
            history: [...(prev.history ?? []), { status, at: now, by: reviewer, comment }],
          },
        },
      };
    });
  }, []);

  // Account owner replies to a needs_attention note → back to in_review.
  const respondKyc: StoreApi['respondKyc'] = useCallback((text) => {
    setState((s) => {
      const prev = s.billing?.netKyc;
      if (!prev) return s;
      const now = todayISO();
      return {
        ...s,
        billing: {
          ...(s.billing ?? { mode: 'employee' as Billing['mode'] }),
          netKyc: {
            ...prev,
            status: 'in_review',
            ownerResponse: text,
            history: [
              ...(prev.history ?? []),
              { status: 'in_review', at: now, by: prev.ownerName, comment: text },
            ],
          },
        },
      };
    });
  }, []);

  const updateBudgetLimit: StoreApi['updateBudgetLimit'] = useCallback(
    (id, limit) => {
      setState((s) => ({
        ...s,
        budgets: s.budgets.map((b) => (b.id === id ? { ...b, limit } : b)),
      }));
    },
    []
  );

  // Upsert an employee's (or department's) budget so every person can be given
  // a budget even if they don't have one yet.
  const setScopedBudget: StoreApi['setScopedBudget'] = useCallback(
    (scope, refId, limit, label) => {
      setState((s) => {
        const existing = s.budgets.find((b) => b.scope === scope && b.refId === refId);
        if (existing) {
          return {
            ...s,
            budgets: s.budgets.map((b) => (b.id === existing.id ? { ...b, limit } : b)),
          };
        }
        return {
          ...s,
          budgets: [
            ...s.budgets,
            {
              id: uid('bud'),
              scope,
              refId,
              label: label ?? refId ?? scope,
              limit,
              period: 'year' as const,
            },
          ],
        };
      });
    },
    []
  );

  const addPolicy: StoreApi['addPolicy'] = useCallback((p) => {
    setState((s) => ({
      ...s,
      policies: [...s.policies, { ...p, id: uid('p') }],
    }));
  }, []);

  const togglePolicy: StoreApi['togglePolicy'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      policies: s.policies.map((p) =>
        p.id === id ? { ...p, enabled: !p.enabled } : p
      ),
    }));
  }, []);

  const updatePolicy: StoreApi['updatePolicy'] = useCallback((id, patch) => {
    setState((s) => ({
      ...s,
      policies: s.policies.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  }, []);

  const removePolicy: StoreApi['removePolicy'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      policies: s.policies.filter((p) => p.id !== id),
    }));
  }, []);

  // Apply a policy change directly to state (used by super admins and on
  // approval of a requested change).
  const applyPolicyChange = useCallback((s: AppState, c: PolicyChange): AppState => {
    switch (c.kind) {
      case 'add':
        return { ...s, policies: [...s.policies, { ...c.policy, id: uid('p') }] };
      case 'toggle':
        return {
          ...s,
          policies: s.policies.map((p) => (p.id === c.id ? { ...p, enabled: !p.enabled } : p)),
        };
      case 'update':
        return {
          ...s,
          policies: s.policies.map((p) => (p.id === c.id ? { ...p, ...c.patch } : p)),
        };
      case 'remove':
        return { ...s, policies: s.policies.filter((p) => p.id !== c.id) };
      case 'companyMode':
        return { ...s, company: { ...s.company, approvalMode: c.mode } };
      case 'userMode':
        return {
          ...s,
          users: s.users.map((u) => (u.id === c.userId ? { ...u, approvalMode: c.mode } : u)),
        };
      case 'deptMode': {
        const next = { ...(s.departmentApprovalModes ?? {}) };
        if (c.mode === 'default') delete next[c.dept];
        else next[c.dept] = c.mode;
        return { ...s, departmentApprovalModes: next };
      }
      case 'expenseSettings':
        return { ...s, expenseSettings: { ...getExpenseSettings(s), ...c.patch } };
      default:
        return s;
    }
  }, []);

  const changePolicy: StoreApi['changePolicy'] = useCallback(
    (change, summary) => {
      if (isSuperAdmin) {
        setState((s) => applyPolicyChange(s, change));
        return 'applied';
      }
      const req: PolicyChangeRequest = {
        id: uid('pcr'),
        by: activeUser.id,
        byName: activeUser.name,
        summary,
        change,
        createdAt: todayISO(),
        status: 'pending',
      };
      setState((s) => ({
        ...s,
        policyChangeRequests: [req, ...(s.policyChangeRequests ?? [])],
      }));
      return 'requested';
    },
    [isSuperAdmin, applyPolicyChange, activeUser.id, activeUser.name]
  );

  const resolvePolicyChange: StoreApi['resolvePolicyChange'] = useCallback(
    (id, approve) => {
      setState((s) => {
        const req = (s.policyChangeRequests ?? []).find((r) => r.id === id);
        if (!req || req.status !== 'pending') return s;
        const requests = (s.policyChangeRequests ?? []).map((r) =>
          r.id === id ? { ...r, status: approve ? ('approved' as const) : ('rejected' as const) } : r
        );
        const base = { ...s, policyChangeRequests: requests };
        return approve ? applyPolicyChange(base, req.change) : base;
      });
    },
    [applyPolicyChange]
  );

  const book: StoreApi['book'] = useCallback(
    ({ opt, travelerId, guestName, startDate, endDate, roomType, images, travelerNote, customFields, eventId, eventName, bypassPolicy, supplierRef, stripePaymentIntentId, liveContext }) => {
      const { savings, points: pointsEarned } = rewardsFor(opt);
      const guest = guestName?.trim() || undefined;
      // An event allow-listed stay is pre-cleared by an admin: skip the travel
      // policy entirely (no approval, no block) even if it's out of policy.
      const flags = bypassPolicy
        ? []
        : evaluatePolicies(opt, startDate, state.users.find((u) => u.id === travelerId)?.department);
      // Approval mode gates on top of the travel policy: pre-approval forces
      // every trip through a manager; event-scoped trips not tied to an event
      // also route for approval (the UI normally prevents that case).
      const traveler = state.users.find((u) => u.id === travelerId);
      const mode: BookingApprovalMode = approvalModeFor(travelerId);
      // Booking for a custom name can require approval per company policy.
      const guestNeedsApproval =
        !!guest && (state.guestBookingMode ?? 'allowed') === 'approval';
      const needsApproval =
        flags.some((f) => f.policy.action === 'approve' || f.policy.action === 'block') ||
        (!bypassPolicy && mode === 'pre_approval') ||
        (mode === 'event_required' && !eventId) ||
        guestNeedsApproval;

      const booking: Booking = {
        id: uid('bk'),
        type: opt.type,
        title: opt.title,
        detail: opt.detail,
        travelerId,
        guestName: guest,
        bookedById: state.activeUserId,
        department: traveler?.department ?? activeUser.department,
        startDate,
        endDate,
        marketPrice: opt.marketPrice,
        price: opt.price,
        savings,
        pointsEarned,
        status: needsApproval ? 'pending_approval' : 'confirmed',
        createdAt: new Date().toISOString().slice(0, 10),
        policyNotes: flags.map((f) => f.message),
        freeCancellation: opt.freeCancellation,
        destination:
          opt.type === 'flight'
            ? opt.destIata ?? opt.title
            : opt.location ?? opt.title,
        departAt: opt.departAt,
        arriveAt: opt.arriveAt,
        airline: opt.airline,
        images: images ?? opt.images,
        roomType,
        hid: opt.hid,
        travelerNote,
        customFields:
          customFields && Object.keys(customFields).length ? customFields : undefined,
        eventId,
        eventName,
        supplierRef,
        stripePaymentIntentId,
        liveContext: needsApproval ? liveContext : undefined,
      };

      setState((s) => {
        const points = [...s.points];
        if (!needsApproval) {
          points.push({
            id: uid('pt'),
            userId: travelerId,
            delta: pointsEarned,
            reason: `${opt.type === 'flight' ? 'Flight' : 'Hotel'} · ${opt.title}`,
            bucket: 'self',
            bookingId: booking.id,
            createdAt: booking.createdAt,
          });
          if (s.activeUserId !== travelerId) {
            points.push({
              id: uid('pt'),
              userId: s.activeUserId,
              delta: Math.round(savings),
              reason: `Booker reward · ${opt.title}`,
              bucket: 'booker',
              bookingId: booking.id,
              createdAt: booking.createdAt,
            });
          }
        }
        return { ...s, bookings: [booking, ...s.bookings], points };
      });
      return booking;
    },
    [evaluatePolicies, approvalModeFor, state.activeUserId, state.users, state.company.approvalMode, activeUser.department]
  );

  const bookRide: StoreApi['bookRide'] = useCallback(
    (a) => {
      const travelerId = a.travelerId ?? state.activeUserId;
      const traveler = state.users.find((u) => u.id === travelerId);
      // Rides never wait for approval. Out-of-policy rides book right away
      // and the traveler's manager is notified instead.
      const outOfPolicy = a.action === 'notify';
      const price = a.fareLow ?? a.fareHigh ?? 0;
      const market = a.fareHigh ?? a.fareLow ?? 0;
      const booking: Booking = {
        id: uid('bk'),
        type: 'rideshare',
        title: `${a.label} · ${RIDE_PROVIDER_LABEL[a.provider]}`,
        detail: `${a.pickupLabel} → ${a.dropoffLabel}`,
        travelerId,
        bookedById: state.activeUserId,
        department: traveler?.department ?? activeUser.department,
        startDate: todayISO(),
        endDate: todayISO(),
        marketPrice: market,
        price,
        savings: 0,
        pointsEarned: 0,
        status: 'confirmed',
        createdAt: todayISO(),
        policyNotes: a.policyNote ? [a.policyNote] : [],
        destination: a.dropoffLabel,
        eventId: a.eventId,
        eventName: a.eventName,
        supplierRef: a.providerRef,
        rideProvider: a.provider,
        rideDeepLink: a.deepLink,
        rideStatus: a.providerStatus,
      };
      // Who hears about an out-of-policy ride: the traveler's manager, else
      // their department's admins, else the company's super admins.
      const notifyTo = outOfPolicy
        ? (() => {
            const mgr = traveler?.managerId ? state.users.find((u) => u.id === traveler.managerId) : undefined;
            if (mgr && mgr.status !== 'deactivated') return [mgr];
            const dept = state.users.filter(
              (u) =>
                u.role === 'admin' && u.status !== 'deactivated' && u.department === booking.department && u.id !== travelerId
            );
            if (dept.length) return dept;
            return state.users.filter((u) => u.role === 'admin' && u.superAdmin && u.status !== 'deactivated');
          })()
        : [];
      const fare =
        a.fareLow != null && a.fareHigh != null && a.fareHigh !== a.fareLow
          ? `${money(a.fareLow)}–${money(a.fareHigh)}`
          : money(a.fareLow ?? a.fareHigh ?? 0);
      const who = traveler?.name ?? 'A traveler';
      setState((s) => ({
        ...s,
        bookings: [booking, ...s.bookings],
        notifications: outOfPolicy
          ? [
              {
                id: uid('ntf'),
                kind: 'ride_policy' as const,
                title: `Out-of-policy ride: ${who}`,
                body: `${booking.title} · ${a.pickupLabel} → ${a.dropoffLabel} · ${fare}. ${a.policyNote ?? ''}`.trim(),
                href: '/app/bookings',
                tone: 'amber' as const,
                createdAt: new Date().toISOString(),
              },
              ...(s.notifications ?? []),
            ].slice(0, 100)
          : s.notifications,
      }));
      for (const m of notifyTo) {
        if (!m.email) continue;
        sendEmail('ridePolicyNotice', m.email, {
          name: m.name.split(' ')[0],
          company: state.company.name,
          traveler: who,
          ride: booking.title,
          route: `${a.pickupLabel} → ${a.dropoffLabel}`,
          fare,
          reason: (a.policyNote ?? '').replace(/\s*—\s*your manager will be notified\.?$/i, ''),
        });
      }
      return booking;
    },
    [state.activeUserId, state.users, state.company.name, activeUser.department]
  );

  const setCompanyRidePolicy: StoreApi['setCompanyRidePolicy'] = useCallback(
    (policy) =>
      setState((s) => ({
        ...s,
        company: { ...s.company, setup: { ...(s.company.setup ?? {}), ridePolicy: policy } },
      })),
    []
  );

  const approveBooking: StoreApi['approveBooking'] = useCallback(
    (id, note, noteVisible = true) => {
      setState((s) => {
        const bk = s.bookings.find((b) => b.id === id);
        if (!bk || bk.status !== 'pending_approval') return s;
        const points = [
          ...s.points,
          {
            id: uid('pt'),
            userId: bk.travelerId,
            delta: bk.pointsEarned,
            reason: `${bk.type === 'flight' ? 'Flight' : bk.type === 'rideshare' ? 'Ride' : 'Hotel'} · ${bk.title}`,
            bucket: 'self' as const,
            bookingId: bk.id,
            createdAt: bk.createdAt,
          },
        ];
        return {
          ...s,
          bookings: s.bookings.map((b) =>
            b.id === id
              ? {
                  ...b,
                  status: 'confirmed',
                  reviewNote: note || b.reviewNote,
                  reviewNoteVisible: note ? noteVisible : b.reviewNoteVisible,
                }
              : b
          ),
          points,
        };
      });
    },
    []
  );

  /** Flip a pending booking to confirmed (+ points), the legacy local path. */
  const confirmPendingLocal = useCallback(
    (id: string, patch: Partial<Booking> = {}) => {
      setState((s) => {
        const bk = s.bookings.find((b) => b.id === id);
        if (!bk) return s;
        const alreadyHasPoints = s.points.some((p) => p.bookingId === id);
        const points = alreadyHasPoints
          ? s.points
          : [
              ...s.points,
              {
                id: uid('pt'),
                userId: bk.travelerId,
                delta: bk.pointsEarned,
                reason: `${bk.type === 'flight' ? 'Flight' : bk.type === 'rideshare' ? 'Ride' : 'Hotel'} · ${bk.title}`,
                bucket: 'self' as const,
                bookingId: bk.id,
                createdAt: bk.createdAt,
              },
            ];
        return {
          ...s,
          bookings: s.bookings.map((b) =>
            b.id === id ? { ...b, status: 'confirmed' as const, ...patch } : b
          ),
          points,
        };
      });
    },
    []
  );

  /** Just patch a pending booking's rebook sub-state (no confirm, no points). */
  const patchBooking = useCallback((id: string, patch: Partial<Booking>) => {
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    }));
  }, []);

  /**
   * Approve a booking AND place the real supplier order (unattended), when a
   * live payload was captured at request time and live booking is on. Falls
   * back to the legacy local confirm when live booking is off or no payload
   * exists, and never books at a moved price — it flags a re-confirm instead.
   */
  const approveBookingLive = useCallback(
    async (id: string, note?: string, noteVisible = true): Promise<AutoBookResult> => {
      const bk = stateRef.current.bookings.find((b) => b.id === id);
      if (!bk || bk.status !== 'pending_approval') return { status: 'error', message: 'Not pending.' };
      if (!bk.liveContext) {
        confirmPendingLocal(id, { reviewNote: note || bk.reviewNote, reviewNoteVisible: note ? noteVisible : bk.reviewNoteVisible, rebookStatus: 'local' });
        return { status: 'live_off' };
      }
      const result = await autoBookOnApproval(bk.liveContext);
      switch (result.status) {
        case 'booked':
          confirmPendingLocal(id, {
            reviewNote: note || bk.reviewNote,
            reviewNoteVisible: note ? noteVisible : bk.reviewNoteVisible,
            rebookStatus: 'booked_live',
            supplierRef: result.supplierRef ?? bk.supplierRef,
            price: result.amount || bk.price,
            priceRefreshedTo: result.amount && result.amount !== bk.price ? result.amount : undefined,
          });
          break;
        case 'live_off':
          confirmPendingLocal(id, { reviewNote: note || bk.reviewNote, reviewNoteVisible: note ? noteVisible : bk.reviewNoteVisible, rebookStatus: 'local' });
          break;
        case 'price_changed':
          patchBooking(id, { rebookStatus: 'price_changed', priceRefreshedTo: result.newAmount, rebookMessage: `Supplier price moved to $${Math.round(result.newAmount)} — re-confirm to book.` });
          break;
        case 'unavailable':
          patchBooking(id, { rebookStatus: 'unavailable', rebookMessage: result.message || 'No longer available.' });
          break;
        case 'needs_payment':
          patchBooking(id, { rebookStatus: 'needs_payment', rebookMessage: result.message || 'Company card could not be charged.' });
          break;
        case 'needs_details':
          patchBooking(id, { rebookStatus: 'needs_details', rebookMessage: result.message || 'Traveler travel profile required.' });
          break;
        default:
          patchBooking(id, { rebookMessage: result.message || 'Could not complete the booking.' });
      }
      return result;
    },
    [confirmPendingLocal, patchBooking]
  );

  const cancelBooking: StoreApi['cancelBooking'] = useCallback(
    (id, note, noteVisible = true) => {
      setState((s) => ({
        ...s,
        bookings: s.bookings.map((b) =>
          b.id === id
            ? {
                ...b,
                status: 'cancelled',
                reviewNote: note || b.reviewNote,
                reviewNoteVisible: note ? noteVisible : b.reviewNoteVisible,
              }
            : b
        ),
        points: s.points.filter((p) => p.bookingId !== id),
      }));
    },
    []
  );

  const declineBooking: StoreApi['declineBooking'] = useCallback((id, reason) => {
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) =>
        b.id === id
          ? {
              ...b,
              status: 'cancelled',
              rejected: true,
              rejectedAt: new Date().toISOString().slice(0, 10),
              reviewNote: reason,
              // A decline reason is always shown to the traveler.
              reviewNoteVisible: true,
            }
          : b
      ),
      points: s.points.filter((p) => p.bookingId !== id),
    }));
  }, []);

  const resubmitBooking: StoreApi['resubmitBooking'] = useCallback((id, travelerNote) => {
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) =>
        b.id === id
          ? {
              ...b,
              status: 'pending_approval',
              rejected: false,
              rejectedAt: undefined,
              // Keep the prior reviewNote as history is noisy on resubmit; clear
              // it so the request looks fresh, and carry the traveler's note.
              reviewNote: undefined,
              reviewNoteVisible: undefined,
              travelerNote: travelerNote?.trim() || b.travelerNote,
            }
          : b
      ),
    }));
  }, []);

  const cancelTrip: StoreApi['cancelTrip'] = useCallback((id, details) => {
    {
      const bk = stateRef.current.bookings.find((b) => b.id === id);
      const trav = bk ? stateRef.current.users.find((u) => u.id === bk.travelerId) : undefined;
      if (bk && bk.status !== 'cancelled')
        notifyChat(
          stateRef.current.company.id,
          {
            kind: 'booking_cancelled',
            traveler: bk.guestName || trav?.name,
            title: bk.title,
            dates: dateRange(bk.startDate, bk.endDate),
            amount: details.refundAmount,
            note: details.reason,
            href: '/app/bookings',
          },
          `${id}:cancelled`
        );
    }
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) =>
        b.id === id
          ? {
              ...b,
              status: 'cancelled',
              cancelledAt: new Date().toISOString().slice(0, 10),
              cancellationReason: details.reason,
              cancellationComment: details.comment,
              refundAmount: details.refundAmount,
              refundStatus: 'pending',
              cancelDeadline: details.cancelDeadline ?? b.cancelDeadline,
            }
          : b
      ),
      // A cancelled trip no longer earns its points.
      points: s.points.filter((p) => p.bookingId !== id),
    }));
  }, []);

  const attachBookingToEvent: StoreApi['attachBookingToEvent'] = useCallback(
    (bookingId, eventId, eventName) => {
      setState((s) => ({
        ...s,
        bookings: s.bookings.map((b) =>
          b.id === bookingId ? { ...b, eventId, eventName } : b
        ),
      }));
    },
    []
  );

  const savePlan: StoreApi['savePlan'] = useCallback((plan) => {
    setState((s) => {
      const existing = (s.tripPlans ?? []).some((p) => p.id === plan.id);
      return {
        ...s,
        tripPlans: existing
          ? (s.tripPlans ?? []).map((p) => (p.id === plan.id ? plan : p))
          : [plan, ...(s.tripPlans ?? [])],
      };
    });
  }, []);

  const submitPlan: StoreApi['submitPlan'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      tripPlans: (s.tripPlans ?? []).map((p) =>
        p.id === id ? { ...p, status: 'pending_approval' as const } : p
      ),
    }));
  }, []);

  const removePlan: StoreApi['removePlan'] = useCallback((id) => {
    setState((s) => ({ ...s, tripPlans: (s.tripPlans ?? []).filter((p) => p.id !== id) }));
  }, []);

  const resolvePlan: StoreApi['resolvePlan'] = useCallback(
    (id, approve, note) => {
      setState((s) => {
        const plan = (s.tripPlans ?? []).find((p) => p.id === id);
        if (!plan || plan.status !== 'pending_approval') return s;
        if (!approve) {
          return {
            ...s,
            tripPlans: (s.tripPlans ?? []).map((p) =>
              p.id === id ? { ...p, status: 'declined' as const, reviewNote: note } : p
            ),
          };
        }
        // Approve → book both legs now, with confirmation numbers.
        const newBookings: Booking[] = [];
        const legs: PlannedItem[] = [plan.flight, plan.hotel].filter(Boolean) as PlannedItem[];
        const confos: Record<'flight' | 'hotel', string> = { flight: '', hotel: '' };
        for (const leg of legs) {
          const confirmation = `HV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
          const { savings, points } = rewardsFor(leg.opt);
          const bk: Booking = {
            id: uid('bk'),
            type: leg.opt.type,
            title: leg.opt.title,
            detail: leg.opt.detail,
            travelerId: plan.travelerId,
            bookedById: plan.travelerId,
            department: s.users.find((u) => u.id === plan.travelerId)?.department ?? '',
            startDate: leg.startDate,
            endDate: leg.endDate,
            marketPrice: leg.opt.marketPrice,
            price: leg.opt.price,
            savings,
            pointsEarned: points,
            status: 'confirmed',
            createdAt: todayISO(),
            destination: plan.destination,
            roomType: leg.roomType,
            images: leg.images,
          };
          newBookings.push(bk);
          confos[leg.opt.type] = confirmation;
        }
        const updatedPlan: TripPlan = {
          ...plan,
          status: 'booked',
          reviewNote: note,
          flight: plan.flight ? { ...plan.flight, confirmation: confos.flight } : undefined,
          hotel: plan.hotel ? { ...plan.hotel, confirmation: confos.hotel } : undefined,
        };
        // Email the traveler the combined confirmation (no-op without a key).
        const trav = s.users.find((u) => u.id === plan.travelerId);
        notifyChat(
          s.company.id,
          {
            kind: 'booking_confirmed',
            traveler: trav?.name,
            title: `Trip to ${plan.destination}`,
            dates: dateRange(plan.startDate, plan.endDate),
            amount: legs.reduce((sum, l) => sum + l.opt.price, 0),
            href: '/app/bookings',
          },
          `${plan.id}:booked`
        );
        if (trav?.email) {
          const total = legs.reduce((sum, l) => sum + l.opt.price, 0);
          sendEmail('confirmation', trav.email, {
            travelerName: trav.name,
            title: `Trip to ${plan.destination} approved`,
            dates: dateRange(plan.startDate, plan.endDate),
            total,
            savings: legs.reduce((sum, l) => sum + rewardsFor(l.opt).savings, 0),
            points: legs.reduce((sum, l) => sum + rewardsFor(l.opt).points, 0),
            inPolicy: legs.every((l) => l.inPolicy),
            note: `Your manager approved your trip. Flight confirmation: ${confos.flight || '—'} · Hotel confirmation: ${confos.hotel || '—'}.`,
          });
        }
        return {
          ...s,
          bookings: [...newBookings, ...s.bookings],
          tripPlans: (s.tripPlans ?? []).map((p) => (p.id === id ? updatedPlan : p)),
        };
      });
    },
    []
  );

  /**
   * Approve a trip plan AND really book each leg unattended (hotel legs from the
   * single-booking path and flight legs with a complete travel profile). A
   * blocker on any live leg (price moved / sold out / needs profile) stops the
   * WHOLE trip with status 'needs_reconfirm' — never a half-booked trip. Legs
   * with no live payload (or live booking off) confirm locally, as before.
   */
  const resolvePlanLive = useCallback(
    async (
      id: string,
      approve: boolean,
      note?: string
    ): Promise<{ status: 'booked' | 'needs_reconfirm' | 'declined'; message?: string }> => {
      const s0 = stateRef.current;
      const plan = (s0.tripPlans ?? []).find((p) => p.id === id);
      if (!plan || plan.status !== 'pending_approval') return { status: 'declined' };
      if (!approve) {
        setState((s) => ({
          ...s,
          tripPlans: (s.tripPlans ?? []).map((p) =>
            p.id === id ? { ...p, status: 'declined' as const, reviewNote: note } : p
          ),
        }));
        return { status: 'declined' };
      }

      const legs: { key: 'flight' | 'hotel'; item: PlannedItem }[] = [];
      if (plan.flight) legs.push({ key: 'flight', item: plan.flight });
      if (plan.hotel) legs.push({ key: 'hotel', item: plan.hotel });

      const results: Record<string, AutoBookResult | { status: 'local' }> = {};
      for (const leg of legs) {
        results[leg.key] = leg.item.liveContext
          ? await autoBookOnApproval(leg.item.liveContext)
          : { status: 'local' };
      }

      const BLOCKERS = ['price_changed', 'unavailable', 'needs_payment', 'needs_details', 'error'];
      const blocked = legs.find((l) => BLOCKERS.includes(results[l.key].status));
      if (blocked) {
        const r = results[blocked.key];
        const msg = 'message' in r && r.message ? r.message : r.status;
        setState((s) => ({
          ...s,
          tripPlans: (s.tripPlans ?? []).map((p) =>
            p.id === id ? { ...p, status: 'needs_reconfirm' as const, reviewNote: note } : p
          ),
        }));
        const trav = s0.users.find((u) => u.id === plan.travelerId);
        notifyChat(
          s0.company.id,
          {
            kind: 'approval_decided',
            approved: true,
            traveler: trav?.name,
            title: `Trip to ${plan.destination}`,
            note: `The ${blocked.key} needs a quick re-confirm: ${msg}`,
          },
          `${plan.id}:reconfirm`
        );
        if (trav?.email)
          sendEmail('approvalDecided', trav.email, {
            travelerName: trav.name,
            title: `Trip to ${plan.destination}`,
            approved: true,
            note: `Approved — the ${blocked.key} needs a quick re-confirm: ${msg}`,
          });
        return { status: 'needs_reconfirm', message: `${blocked.key}: ${msg}` };
      }

      // All legs bookable → create confirmed bookings (real ref for live legs).
      const newBookings: Booking[] = [];
      const confos: Record<'flight' | 'hotel', string> = { flight: '', hotel: '' };
      for (const leg of legs) {
        const r = results[leg.key];
        const realRef = r.status === 'booked' ? r.supplierRef : undefined;
        const confirmation = realRef ?? `HV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
        const { savings, points } = rewardsFor(leg.item.opt);
        newBookings.push({
          id: uid('bk'),
          type: leg.item.opt.type,
          title: leg.item.opt.title,
          detail: leg.item.opt.detail,
          travelerId: plan.travelerId,
          bookedById: plan.travelerId,
          department: s0.users.find((u) => u.id === plan.travelerId)?.department ?? '',
          startDate: leg.item.startDate,
          endDate: leg.item.endDate,
          marketPrice: leg.item.opt.marketPrice,
          price: r.status === 'booked' && r.amount ? r.amount : leg.item.opt.price,
          savings,
          pointsEarned: points,
          status: 'confirmed',
          createdAt: todayISO(),
          destination: plan.destination,
          roomType: leg.item.roomType,
          images: leg.item.images,
          supplierRef: realRef,
          rebookStatus: realRef ? 'booked_live' : 'local',
        });
        confos[leg.key] = confirmation;
      }
      const updatedPlan: TripPlan = {
        ...plan,
        status: 'booked',
        reviewNote: note,
        flight: plan.flight ? { ...plan.flight, confirmation: confos.flight } : undefined,
        hotel: plan.hotel ? { ...plan.hotel, confirmation: confos.hotel } : undefined,
      };
      setState((s) => ({
        ...s,
        bookings: [...newBookings, ...s.bookings],
        tripPlans: (s.tripPlans ?? []).map((p) => (p.id === id ? updatedPlan : p)),
      }));
      const trav = s0.users.find((u) => u.id === plan.travelerId);
      notifyChat(
        s0.company.id,
        {
          kind: 'booking_confirmed',
          traveler: trav?.name,
          title: `Trip to ${plan.destination}`,
          dates: dateRange(plan.startDate, plan.endDate),
          amount: legs.reduce((sum, l) => sum + l.item.opt.price, 0),
          href: '/app/bookings',
        },
        `${plan.id}:booked`
      );
      if (trav?.email) {
        const total = legs.reduce((sum, l) => sum + l.item.opt.price, 0);
        sendEmail('confirmation', trav.email, {
          travelerName: trav.name,
          title: `Trip to ${plan.destination} approved`,
          dates: dateRange(plan.startDate, plan.endDate),
          total,
          savings: legs.reduce((sum, l) => sum + rewardsFor(l.item.opt).savings, 0),
          points: legs.reduce((sum, l) => sum + rewardsFor(l.item.opt).points, 0),
          inPolicy: legs.every((l) => l.item.inPolicy),
          note: `Your manager approved your trip. Flight: ${confos.flight || '—'} · Hotel: ${confos.hotel || '—'}.`,
        });
      }
      return { status: 'booked' };
    },
    []
  );

  const proposeChange: StoreApi['proposeChange'] = useCallback((id, data) => {
    // Tell the traveler right away (email) — the offer also shows in-app.
    const cur = stateRef.current.bookings.find((b) => b.id === id);
    const trav = cur ? stateRef.current.users.find((u) => u.id === cur.travelerId) : undefined;
    if (cur) {
      const oldPrice = data.oldPrice ?? cur.price;
      const priceMoved = data.newPrice != null && Math.abs(data.newPrice - oldPrice) > 0.005;
      notifyChat(stateRef.current.company.id, {
        kind: priceMoved ? 'price_change' : 'booking_changed',
        traveler: cur.guestName || trav?.name,
        title: cur.title,
        amount: data.newPrice,
        oldAmount: priceMoved ? oldPrice : undefined,
        note: data.note,
        href: `/app/trips`,
      });
    }
    if (cur && trav?.email) {
      sendEmail('changeProposed', trav.email, {
        travelerName: trav.name.split(' ')[0],
        manager: data.by,
        title: cur.title,
        note: data.note,
        oldPrice: data.oldPrice ?? cur.price,
        newPrice: data.newPrice,
        newRoomType: data.newRoomType,
      });
    }
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) =>
        b.id === id
          ? {
              ...b,
              offer: {
                note: data.note,
                newPrice: data.newPrice,
                newRoomType: data.newRoomType,
                newImage: data.newImage,
                newLiveContext: data.newLiveContext,
                newImages: data.newImages,
                oldPrice: data.oldPrice ?? b.price,
                oldRoomType: data.oldRoomType ?? b.roomType,
                by: data.by,
                status: 'offered',
              },
              // Seed the chat with the manager's offer so the traveler sees it.
              chat: [
                ...(b.chat ?? []),
                {
                  id: uid('cm'),
                  authorId: s.activeUserId,
                  author: data.by,
                  role: 'manager' as const,
                  text: data.note,
                  ts: new Date().toISOString(),
                },
              ],
            }
          : b
      ),
    }));
  }, []);

  const sendChat: StoreApi['sendChat'] = useCallback((id, msg) => {
    setState((s) => ({
      ...s,
      bookings: s.bookings.map((b) =>
        b.id === id
          ? {
              ...b,
              chat: [
                ...(b.chat ?? []),
                { id: uid('cm'), ts: new Date().toISOString(), ...msg },
              ],
            }
          : b
      ),
    }));
  }, []);

  const respondOffer: StoreApi['respondOffer'] = useCallback(
    async (id, accept) => {
      const bk = stateRef.current.bookings.find((b) => b.id === id);
      if (!bk || !bk.offer || bk.offer.status !== 'offered') return null;
      const offer = bk.offer;
      const trav = stateRef.current.users.find((u) => u.id === bk.travelerId);
      const chatMsg = (text: string) => ({
        id: uid('cm'),
        authorId: bk.travelerId,
        author: trav?.name ?? 'Traveler',
        role: 'traveler' as const,
        text,
        ts: new Date().toISOString(),
      });

      if (!accept) {
        setState((s) => ({
          ...s,
          bookings: s.bookings.map((b) =>
            b.id === id
              ? {
                  ...b,
                  status: 'cancelled',
                  offer: { ...b.offer!, status: 'declined' },
                  chat: [...(b.chat ?? []), chatMsg('Declined the proposed change.')],
                }
              : b
          ),
          points: s.points.filter((p) => p.bookingId !== id),
        }));
        return null;
      }

      // Accept = the change goes through the real booking flow. Apply the
      // proposed room / price (and its live supplier payload) to the still-
      // pending booking, then book it exactly like a manager approval does.
      const roomChanged =
        !!offer.newRoomType &&
        offer.newRoomType.trim().toLowerCase() !== (bk.roomType ?? '').trim().toLowerCase();
      // A room swap without a payload for the new room must never book the OLD
      // room at the supplier — fall back to a local confirm in that case.
      const liveContext = offer.newLiveContext ?? (roomChanged ? undefined : bk.liveContext);
      const patch: Partial<Booking> = {
        price: offer.newPrice ?? bk.price,
        roomType: offer.newRoomType ?? bk.roomType,
        images: offer.newImages?.length ? offer.newImages : offer.newImage ? [offer.newImage, ...(bk.images ?? []).slice(1)] : bk.images,
        liveContext,
        offer: { ...offer, status: 'accepted' },
        rebookStatus: undefined,
        rebookMessage: undefined,
        chat: [...(bk.chat ?? []), chatMsg('Accepted the change — booking it now.')],
      };
      const apply = (s: AppState): AppState => ({
        ...s,
        bookings: s.bookings.map((b) =>
          b.id === id ? { ...b, ...patch, status: 'pending_approval' as const } : b
        ),
      });
      // approveBookingLive reads stateRef — make the patch visible to it now.
      stateRef.current = apply(stateRef.current);
      setState(apply);

      const res = await approveBookingLive(id, undefined, true);
      const booked = res.status === 'booked' || res.status === 'live_off';
      const updated = stateRef.current.bookings.find((b) => b.id === id) ?? { ...bk, ...patch };
      if (booked) {
        notifyChat(
          stateRef.current.company.id,
          {
            kind: 'booking_changed',
            traveler: updated.guestName || trav?.name,
            title: updated.title,
            dates: dateRange(updated.startDate, updated.endDate),
            amount: res.status === 'booked' ? res.amount || updated.price : updated.price,
            note: 'Traveler accepted the proposed change.',
            href: '/app/bookings',
          },
          `${id}:change-accepted`
        );
      }
      if (trav?.email && booked) {
        sendEmail('confirmation', trav.email, {
          travelerName: updated.guestName || trav.name,
          title: updated.title,
          roomType: updated.roomType,
          dates: dateRange(updated.startDate, updated.endDate),
          total: res.status === 'booked' ? res.amount || updated.price : updated.price,
          savings: updated.savings,
          points: updated.pointsEarned,
          inPolicy: (updated.policyNotes?.length ?? 0) === 0,
        });
      }
      return res;
    },
    [approveBookingLive]
  );

  const submitExpense: StoreApi['submitExpense'] = useCallback((data) => {
    setState((s) => ({
      ...s,
      expenses: [
        {
          id: uid('ex'),
          status: 'submitted',
          ...data,
        },
        ...s.expenses,
      ],
    }));
  }, []);

  const setPersonalCard: StoreApi['setPersonalCard'] = useCallback(
    (userId, brand, last4) =>
      setState((s) => ({
        ...s,
        users: s.users.map((u) =>
          u.id === userId
            ? {
                ...u,
                personalLinked: last4 ? true : u.personalLinked,
                personalCard: last4 ? { brand, last4 } : undefined,
              }
            : u
        ),
      })),
    []
  );

  const setExpenseStatus: StoreApi['setExpenseStatus'] = useCallback(
    (id, status, note) => {
      setState((s) => ({
        ...s,
        expenses: s.expenses.map((e) =>
          e.id === id ? { ...e, status, reviewNote: note || e.reviewNote } : e
        ),
      }));
    },
    []
  );

  const redeemPoints: StoreApi['redeemPoints'] = useCallback(
    (userId, amount, reason) => {
      setState((s) => ({
        ...s,
        points: [
          {
            id: uid('pt'),
            userId,
            delta: -Math.abs(amount),
            reason,
            bucket: 'self',
            createdAt: new Date().toISOString().slice(0, 10),
          },
          ...s.points,
        ],
      }));
    },
    []
  );

  const completeOnboarding: StoreApi['completeOnboarding'] = useCallback(
    (profile) => {
      setState((s) => applyOnboarding(s, profile));
    },
    []
  );

  const setIntegrationStatus: StoreApi['setIntegrationStatus'] = useCallback(
    (id, status) => {
      setState((s) => ({
        ...s,
        integrations: s.integrations.map((i) =>
          i.id === id ? { ...i, status } : i
        ),
      }));
    },
    []
  );

  const setGlMapping: StoreApi['setGlMapping'] = useCallback(
    (category, account) => {
      setState((s) => ({
        ...s,
        accountingMap: { ...s.accountingMap, [category]: account },
      }));
    },
    []
  );

  const syncExpense: StoreApi['syncExpense'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      expenses: s.expenses.map((e) =>
        e.id === id
          ? { ...e, synced: true, glCode: e.glCode ?? s.accountingMap[e.category] }
          : e
      ),
    }));
  }, []);

  const markExpenseUnsynced: StoreApi['markExpenseUnsynced'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      expenses: s.expenses.map((e) =>
        e.id === id ? { ...e, synced: false } : e
      ),
    }));
  }, []);

  const syncAllApproved: StoreApi['syncAllApproved'] = useCallback(() => {
    setState((s) => ({
      ...s,
      expenses: s.expenses.map((e) =>
        (e.status === 'approved' || e.status === 'reimbursed') && !e.synced
          ? { ...e, synced: true, glCode: e.glCode ?? s.accountingMap[e.category] }
          : e
      ),
    }));
  }, []);

  /* ---------------- expenses v2 ---------------- */

  const expenseSettings = useMemo(() => getExpenseSettings(state), [state]);

  const updateExpenseSettings: StoreApi['updateExpenseSettings'] = useCallback(
    (patch, summary) => changePolicy({ kind: 'expenseSettings', patch }, summary),
    [changePolicy]
  );

  const saveExpenseDraft: StoreApi['saveExpenseDraft'] = useCallback((draft) => {
    setState((s) => {
      const list = s.expenseDrafts ?? [];
      const exists = list.some((d) => d.id === draft.id);
      return {
        ...s,
        expenseDrafts: exists
          ? list.map((d) => (d.id === draft.id ? draft : d))
          : [draft, ...list],
      };
    });
  }, []);

  const deleteExpenseDraft: StoreApi['deleteExpenseDraft'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      expenseDrafts: (s.expenseDrafts ?? []).filter((d) => d.id !== id),
    }));
  }, []);

  const submitItemizedExpense: StoreApi['submitItemizedExpense'] = useCallback(
    (input, draftId) => {
      const now = new Date().toISOString();
      const id = input.id && input.id !== 'draft' ? input.id : uid('ex');
      const actor = stateRef.current.users.find((u) => u.id === input.userId);
      const base: Expense = {
        ...input,
        id,
        status: 'submitted',
        submittedAt: now,
        history: [
          { at: now, kind: 'submitted', byId: input.userId, byName: actor?.name },
        ],
      };
      const decision = decideAutoApproval(base, stateRef.current, now);
      const auto = decision.approval ?? undefined;
      const expense: Expense = auto
        ? {
            ...base,
            status: 'approved',
            autoApproved: auto,
            preApprovalId: auto.preApprovalId,
            reviewNote: undefined,
            history: [...(base.history ?? []), { at: now, kind: 'auto_approved', note: auto.rule }],
          }
        : base;
      setState((s) => ({
        ...s,
        expenses: [expense, ...s.expenses.filter((e) => e.id !== id)],
        expenseDrafts: draftId
          ? (s.expenseDrafts ?? []).filter((d) => d.id !== draftId)
          : s.expenseDrafts,
        expensePreApprovals: auto?.preApprovalId
          ? (s.expensePreApprovals ?? []).map((p) =>
              p.id === auto.preApprovalId ? { ...p, usedByExpenseId: id, usedAt: now } : p
            )
          : s.expensePreApprovals,
      }));
      return { id, autoApproved: auto };
    },
    []
  );

  const reviewExpense: StoreApi['reviewExpense'] = useCallback(
    (id, status, note) => {
      const now = new Date().toISOString();
      {
        const ex = stateRef.current.expenses.find((e) => e.id === id);
        const emp = ex ? stateRef.current.users.find((u) => u.id === ex.userId) : undefined;
        if (ex && ex.status !== status)
          notifyChat(
            stateRef.current.company.id,
            { kind: 'expense_status', status, traveler: emp?.name, title: ex.merchant, amount: ex.amount, note, href: '/app/expenses' },
            `${id}:${status}`
          );
      }
      setState((s) => ({
        ...s,
        expenses: s.expenses.map((e) =>
          e.id === id
            ? {
                ...e,
                status,
                reviewNote: status === 'reimbursed' ? e.reviewNote : note || e.reviewNote,
                ...(status !== 'reimbursed'
                  ? { reviewedById: activeUser.id, reviewedAt: now }
                  : {}),
                history: [
                  ...(e.history ?? []),
                  { at: now, kind: status, byId: activeUser.id, byName: activeUser.name, note },
                ],
              }
            : e
        ),
      }));
    },
    [activeUser.id, activeUser.name]
  );

  const requestPreApproval: StoreApi['requestPreApproval'] = useCallback(
    (data) => {
      const id = uid('pa');
      const req: ExpensePreApproval = {
        ...data,
        userId: data.userId ?? activeUser.id,
        id,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      setState((s) => ({ ...s, expensePreApprovals: [req, ...(s.expensePreApprovals ?? [])] }));
      return id;
    },
    [activeUser.id]
  );

  const decidePreApproval: StoreApi['decidePreApproval'] = useCallback(
    (id, approve, note) => {
      const now = new Date().toISOString();
      setState((s) => {
        const list = s.expensePreApprovals ?? [];
        const cur = list.find((p) => p.id === id);
        if (!cur || cur.status !== 'pending') return s;
        const decided: ExpensePreApproval = {
          ...cur,
          status: approve ? 'approved' : 'declined',
          decidedAt: now,
          decidedById: activeUser.id,
          decidedByName: activeUser.name,
          managerNote: note || undefined,
        };
        let expenses = s.expenses;
        // An expense already submitted for this (still waiting on review) is
        // matched the moment the manager approves in advance.
        if (approve) {
          const settings = getExpenseSettings(s);
          const waiting = s.expenses.find(
            (e) =>
              e.status === 'submitted' &&
              reconcile(e).ok &&
              !fxAutoApprovalBlock(e) &&
              findPreApprovalMatch(e, [decided], settings)?.id === decided.id
          );
          if (waiting) {
            decided.usedByExpenseId = waiting.id;
            decided.usedAt = now;
            const rule = `Matched pre-approval #${preApprovalRef(decided)} (approved by ${activeUser.name})`;
            expenses = s.expenses.map((e) =>
              e.id === waiting.id
                ? {
                    ...e,
                    status: 'approved' as const,
                    preApprovalId: decided.id,
                    autoApproved: { kind: 'pre_approval' as const, rule, at: now, preApprovalId: decided.id },
                    history: [...(e.history ?? []), { at: now, kind: 'auto_approved' as const, note: rule }],
                  }
                : e
            );
          }
        }
        return {
          ...s,
          expenses,
          expensePreApprovals: list.map((p) => (p.id === id ? decided : p)),
        };
      });
    },
    [activeUser.id, activeUser.name]
  );

  const cancelPreApproval: StoreApi['cancelPreApproval'] = useCallback((id) => {
    setState((s) => ({
      ...s,
      expensePreApprovals: (s.expensePreApprovals ?? []).map((p) =>
        p.id === id && (p.status === 'pending' || (p.status === 'approved' && !p.usedByExpenseId))
          ? { ...p, status: 'cancelled' as const }
          : p
      ),
    }));
  }, []);

  const revokePreApproval: StoreApi['revokePreApproval'] = useCallback(
    (id, reason) => {
      const cur = (stateRef.current.expensePreApprovals ?? []).find((p) => p.id === id);
      // Once an expense has been matched to it, the approval has been spent —
      // review (or reject) that expense instead.
      if (!cur || cur.status !== 'approved' || cur.usedByExpenseId || !reason.trim()) return false;
      const now = new Date().toISOString();
      setState((s) => ({
        ...s,
        expensePreApprovals: (s.expensePreApprovals ?? []).map((p) =>
          p.id === id && p.status === 'approved' && !p.usedByExpenseId
            ? {
                ...p,
                status: 'revoked' as const,
                revokedAt: now,
                revokedById: activeUser.id,
                revokedByName: activeUser.name,
                revokeReason: reason.trim(),
              }
            : p
        ),
      }));
      return true;
    },
    [activeUser.id, activeUser.name]
  );

  const setActiveUser = useCallback((id: string) => {
    setState((s) => ({ ...s, activeUserId: id }));
  }, []);

  const reset = useCallback(() => {
    try {
      // Reset the whole demo in one go — customer app AND the Nova CRM — plus
      // any "view as company" overlay, then reload so every provider reseeds.
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem('hv_crm_demo_v2');
      localStorage.removeItem('hv_ent_active_account');
      localStorage.removeItem('hv_ent_experience');
      // Clear every per-company workspace we isolated.
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('hv_ent_acct_')) localStorage.removeItem(k);
      }
      sessionStorage.removeItem('hv_view_as');
      sessionStorage.removeItem('hv_view_as_ctx');
    } catch {
      /* ignore */
    }
    setState(SEED);
    setRole('admin');
    if (typeof window !== 'undefined') window.location.href = '/app';
  }, []);

  // ---- Auto policies + budget alerts (engine in ./autoPolicy) ----
  const runBudgetGuard: StoreApi['runBudgetGuard'] = useCallback(() => {
    // Called from a timer after render, so the ref holds the committed state.
    // Spend is computed per budget period inside runGuard (company time zone).
    const res = runGuard(stateRef.current);
    if (!res.changed) return;
    setState(res.state);
    void sendGuardEmails(stateRef.current.company.id, res.emails);
  }, []);
  const setAutoPolicyMode: StoreApi['setAutoPolicyMode'] = useCallback((mode) => {
    setState((s) => setAutoMode(s, mode));
  }, []);
  const approveAutoRecommendation: StoreApi['approveAutoRecommendation'] = useCallback(
    (id) => {
      const res = approveRecommendation(stateRef.current, id, activeUser?.name ?? 'An admin');
      setState(res.state);
      sendAll(res.emails);
    },
    [activeUser?.name]
  );
  const dismissAutoRecommendation: StoreApi['dismissAutoRecommendation'] = useCallback((id) => {
    setState((s) => dismissRecommendation(s, id));
  }, []);
  const undoAutoChange: StoreApi['undoAutoChange'] = useCallback(
    (logId) => {
      const by = activeUser?.name ?? 'An admin';
      setState((s) => undoChange(s, logId, by));
    },
    [activeUser?.name]
  );
  const markNotificationsRead: StoreApi['markNotificationsRead'] = useCallback((ids) => {
    setState((s) => {
      const list = s.notifications ?? [];
      if (!list.some((n) => !n.read && (!ids || ids.includes(n.id)))) return s;
      return {
        ...s,
        notifications: list.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)),
      };
    });
  }, []);

  const api: StoreApi = {
    state: effectiveState,
    activeUser,
    role,
    setRole,
    isSuperAdmin,
    fullAccess,
    userHasFullAccess,
    directReportIds,
    accessControl,
    setAccessControl,
    viewingAs: repViewing,
    setActiveUser,
    userById,
    spentForScope,
    companySpend,
    companySavings,
    dunning,
    pointsBalance,
    evaluatePolicies,
    inviteUser,
    updateUser,
    setManagersByEmail,
    setHomeCity,
    setCompanySetup,
    completeSetup,
    approvalModeFor,
    setCompanyApprovalMode,
    guestBookingMode: state.guestBookingMode ?? 'allowed',
    setGuestBookingMode,
    checkoutFields: state.checkoutFields ?? [],
    setCheckoutFields,
    setUserApprovalMode,
    setDepartmentApprovalMode,
    setBillingMode,
    setCompanyCard,
    startNet30Kyc,
    submitNet30Kyc,
    setKycStatus,
    respondKyc,
    linkCard,
    requestNet30,
    updateBudgetLimit,
    setScopedBudget,
    bookRide,
    setCompanyRidePolicy,
    addPolicy,
    togglePolicy,
    updatePolicy,
    removePolicy,
    changePolicy,
    resolvePolicyChange,
    book,
    cancelBooking,
    declineBooking,
    resubmitBooking,
    cancelTrip,
    attachBookingToEvent,
    savePlan,
    submitPlan,
    resolvePlan,
    resolvePlanLive,
    removePlan,
    approveBooking,
    approveBookingLive,
    proposeChange,
    respondOffer,
    sendChat,
    submitExpense,
    setPersonalCard,
    setExpenseStatus,
    redeemPoints,
    completeOnboarding,
    setIntegrationStatus,
    setGlMapping,
    syncExpense,
    markExpenseUnsynced,
    syncAllApproved,
    reset,
    expenseSettings,
    updateExpenseSettings,
    saveExpenseDraft,
    deleteExpenseDraft,
    submitItemizedExpense,
    reviewExpense,
    requestPreApproval,
    decidePreApproval,
    cancelPreApproval,
    revokePreApproval,
    autoPolicy: autoPolicyOf(state),
    setAutoPolicyMode,
    approveAutoRecommendation,
    dismissAutoRecommendation,
    undoAutoChange,
    runBudgetGuard,
    notifications: state.notifications ?? [],
    markNotificationsRead,
  };

  if (!hydrated) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-brand" />
      </div>
    );
  }

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useStore(): StoreApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useStore must be used within StoreProvider');
  return ctx;
}
