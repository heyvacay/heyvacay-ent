/**
 * Shared invoices — the ONE source of truth for a company's invoices, read and
 * written by both the customer app (Enterprise → Invoice Center) and the
 * internal sales console (Nova → Invoicing / company page).
 *
 * Records live server-side in the company's workspace partition under the
 * `invoice#<id>` prefix (see /api/workspace/invoices). Every change is an
 * *operation* (report a payment, confirm a payment, void, …) applied by the
 * server to the latest stored record with `applyInvoiceOp`, so the two sides
 * never overwrite each other's edits. The same pure function runs on the
 * client for an optimistic update.
 *
 * Pure + isomorphic: no React, no browser APIs, no server-only imports.
 *
 * TAX: HeyVacay does not add tax to invoices. Hotel prices already include all
 * taxes and fees, so an invoice total is exactly the sum of its line items.
 */

import { DEFAULT_TIME_ZONE, dayKey } from './dates';

/* ------------------------------------------------------------------ */
/* Terms                                                               */
/* ------------------------------------------------------------------ */

/**
 * Payment terms are PER COMPANY and come from the signed contract. Only
 * HeyVacay staff can change them (Nova → company → Invoices → Payment terms);
 * the server attaches them to every invoice it returns (`companyTerms`) and
 * every due date / late fee is computed from them — nothing is hard-coded.
 *
 * Defaults until staff enter the contract's terms: Net 30, NO late fee.
 */
export type LateFeeInterval = 'none' | 'once' | 'week' | 'month';

export interface InvoiceTerms {
  /** Net N — days from issue to due (booking invoices). */
  dueDays: number;
  /** Late fee as a percent of the invoice total per interval (e.g. 1.5). 0 = none. */
  lateFeePct: number;
  /** How often the late fee is charged: once, per week or per 30 days late. */
  lateFeeInterval: LateFeeInterval;
  /** Days after the due date before any late fee (or collections step) applies. */
  graceDays: number;
  /** Where the terms come from, e.g. "MSA signed 2026-03-02 §4". */
  note?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export const DEFAULT_INVOICE_TERMS: InvoiceTerms = {
  dueDays: 30,
  lateFeePct: 0,
  lateFeeInterval: 'none',
  graceDays: 0,
};

/** @deprecated terms are per company — use DEFAULT_INVOICE_TERMS.dueDays / the company's terms. */
export const INVOICE_DUE_DAYS = DEFAULT_INVOICE_TERMS.dueDays;

const clampNum = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

/** Valid, defaulted terms from anything stored / sent. */
export function normalizeTerms(t?: Partial<InvoiceTerms> | null): InvoiceTerms {
  const d = DEFAULT_INVOICE_TERMS;
  if (!t || typeof t !== 'object') return { ...d };
  const interval: LateFeeInterval = (['none', 'once', 'week', 'month'] as const).includes(
    t.lateFeeInterval as LateFeeInterval
  )
    ? (t.lateFeeInterval as LateFeeInterval)
    : d.lateFeeInterval;
  const pct = Math.round(clampNum(t.lateFeePct, 0, 25, 0) * 100) / 100;
  return {
    dueDays: Math.round(clampNum(t.dueDays, 0, 180, d.dueDays)),
    lateFeePct: interval === 'none' ? 0 : pct,
    lateFeeInterval: pct > 0 ? interval : 'none',
    graceDays: Math.round(clampNum(t.graceDays, 0, 90, d.graceDays)),
    note: t.note ? String(t.note).slice(0, 200) : undefined,
    updatedBy: t.updatedBy ? String(t.updatedBy).slice(0, 120) : undefined,
    updatedAt: t.updatedAt ? String(t.updatedAt).slice(0, 40) : undefined,
  };
}

/** "Net 30". */
export function termsLabel(t?: Partial<InvoiceTerms> | null): string {
  const n = normalizeTerms(t);
  return n.dueDays === 0 ? 'Due on receipt' : `Net ${n.dueDays}`;
}

const intervalWord: Record<LateFeeInterval, string> = { none: '', once: 'one-time', week: 'week', month: '30 days' };

/** "No late fee" · "1.5% per 30 days late, after a 5-day grace period" · "5% one-time late fee". */
export function lateFeeRuleText(t?: Partial<InvoiceTerms> | null): string {
  const n = normalizeTerms(t);
  if (n.lateFeeInterval === 'none' || n.lateFeePct <= 0) return 'No late fee';
  const grace = n.graceDays > 0 ? `, after a ${n.graceDays}-day grace period` : '';
  if (n.lateFeeInterval === 'once') return `${n.lateFeePct}% one-time late fee${grace}`;
  return `${n.lateFeePct}% late fee per ${intervalWord[n.lateFeeInterval]} late${grace}`;
}

/** One sentence for customer-facing copy about late fees. */
export function lateFeeSentence(t?: Partial<InvoiceTerms> | null): string {
  const n = normalizeTerms(t);
  if (n.lateFeeInterval === 'none' || n.lateFeePct <= 0) return 'No late fee applies under your contract.';
  return `Per your contract: ${lateFeeRuleText(n)}.`;
}

/** Shown on invoices instead of a tax line. */
export const TAX_NOTE = 'Taxes included in hotel rates';

export const REMIT = {
  entity: 'HeyVacay, Inc.',
  addressLines: ['806 Rough Hollow Drive', 'Lakeway, TX 78734', 'United States'],
  phone: '888-260-2645',
  email: 'Support@heyvacay.co',
  web: 'heyvacay.co',
  bankName: 'JP Morgan Chase Bank',
  routing: '111000614',
  account: '720790578',
};

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type InvoiceKind = 'period' | 'manual';

export interface InvoiceLineItem {
  id: string;
  /** Hotel / Flight / Car rental / Rail / Travel, or a manual category. */
  category: string;
  description: string;
  traveler?: string;
  department?: string;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;
  nights?: number;
  bookingId?: string;
  quantity: number;
  unitAmount: number;
  /** quantity × unitAmount, rounded to cents. May be negative (credit). */
  amount: number;
}

export interface InvoiceBillTo {
  name: string;
  attn?: string;
  email?: string;
  address?: string;
}

/** Proof of payment the customer uploaded. The file itself is stored
 *  separately (see /api/workspace/invoices?proofId=) to keep invoice records
 *  small; `dataUrl` is only present in transit / in the seed. */
export interface ProofMeta {
  id: string;
  name: string;
  type: string; // image/jpeg, image/png, application/pdf, image/svg+xml
  size: number; // bytes (approx)
  dataUrl?: string;
}

export const PAYMENT_METHODS = ['ACH', 'Wire transfer', 'Check', 'Credit card', 'Other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/**
 * The only way customers may pay invoices today: ACH (direct deposit). Other
 * methods aren't KYC-approved yet. Older records may still show other methods.
 */
export const ACCEPTED_PAYMENT_METHOD: PaymentMethod = 'ACH';
export const ACCEPTED_PAYMENT_LABEL = 'ACH (direct deposit)';

/** "We sent the payment" — submitted by the customer from Enterprise. */
export interface PaymentReport {
  id: string;
  reportedBy: string;
  reportedByEmail?: string;
  reportedAt: string; // ISO timestamp
  method: PaymentMethod;
  memo: string; // memo / reference they put on the payment
  amount: number;
  sentDate: string; // YYYY-MM-DD
  note?: string;
  proof?: ProofMeta;
  status: 'pending' | 'confirmed' | 'rejected';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}

/** "We received the money" — recorded by a HeyVacay admin in Nova. */
export interface PaymentReceipt {
  id: string;
  receivedAt: string; // local date-time "YYYY-MM-DDTHH:mm" when the funds arrived
  amount: number; // exact amount received
  comments: string;
  confirmedBy: string;
  confirmedAt: string; // ISO timestamp it was recorded
  reportId?: string;
  method?: string;
  memo?: string;
}

export interface InvoiceVoid {
  by: string;
  at: string; // ISO
  reasonCode: string;
  reason: string; // preset label
  detail: string; // free text
}

export interface InvoiceAuditEntry {
  at: string; // ISO
  by: string;
  side: 'customer' | 'heyvacay' | 'system';
  action: string;
  detail?: string;
}

export interface SharedInvoice {
  id: string;
  companyId: string;
  kind: InvoiceKind;
  /** YYYY-MM for booking (period) invoices. */
  period?: string;
  periodStart?: string;
  periodEnd?: string;
  number: string;
  billTo: InvoiceBillTo;
  issued: string; // YYYY-MM-DD
  due: string; // YYYY-MM-DD
  terms: string;
  poNumber?: string;
  notes?: string;
  lines: InvoiceLineItem[];
  /** Sum of line amounts. No tax is ever added (see TAX_NOTE). */
  subtotal: number;
  total: number;
  lateFeeWaived?: boolean;
  /** The company's CURRENT payment terms, attached by the server when the
   *  invoice is read. Never stored on the record (the route strips it). */
  companyTerms?: InvoiceTerms;
  reports: PaymentReport[];
  payments: PaymentReceipt[];
  voided?: InvoiceVoid;
  audit: InvoiceAuditEntry[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  rev: number;
}

export interface InvoiceActor {
  name: string;
  side: 'customer' | 'heyvacay' | 'system';
  email?: string;
}

/* ------------------------------------------------------------------ */
/* Money + dates                                                       */
/* ------------------------------------------------------------------ */

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function lineAmount(l: Pick<InvoiceLineItem, 'quantity' | 'unitAmount'>): number {
  return round2((Number(l.quantity) || 0) * (Number(l.unitAmount) || 0));
}

/** Invoice totals — strictly the sum of the lines. No tax. */
export function sumLines(lines: Pick<InvoiceLineItem, 'amount'>[]): number {
  return round2(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0));
}

const DAY = 86400000;

/** Parse YYYY-MM-DD (or a date-time) as a LOCAL calendar day at midnight. */
function localDay(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

/** Today as a calendar day in HeyVacay's billing zone (same on every device). */
function startOfToday(now: number): number {
  return localDay(dayKey(new Date(now), DEFAULT_TIME_ZONE));
}

export function isoDate(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysISO(iso: string, days: number): string {
  return isoDate(localDay(iso) + days * DAY + 12 * 3600 * 1000);
}

/** "2026-10" → "October 2026". */
export function periodLabel(period?: string): string {
  if (!period) return '';
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period;
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/* ------------------------------------------------------------------ */
/* Derived view                                                        */
/* ------------------------------------------------------------------ */

export type InvoiceStatus =
  | 'draft' // period not yet issued (accruing)
  | 'open'
  | 'overdue'
  | 'partial' // some money received, balance remaining
  | 'reported' // customer says they paid — awaiting HeyVacay confirmation
  | 'paid'
  | 'void';

export interface InvoiceView {
  /** The invoice with `due` and `terms` recomputed from the company's terms. */
  inv: SharedInvoice;
  /** The company's payment terms this view was computed with. */
  terms: InvoiceTerms;
  /** Effective due date (YYYY-MM-DD). */
  due: string;
  /** Late-fee intervals charged (weeks, 30-day periods, or 1 for a one-time fee). */
  lateFeePeriods: number;
  status: InvoiceStatus;
  /** Past due with a balance and no pending payment report. Drives red styling. */
  overdue: boolean;
  issuedYet: boolean;
  daysOverdue: number;
  /** Whole/part weeks past due after the grace period (drives collections). */
  weeksLate: number;
  lateFee: number;
  /** total + lateFee */
  amountDue: number;
  /** Sum of confirmed receipts. */
  paid: number;
  /** amountDue − paid (≤ 0 = settled; < 0 = overpaid / credit). */
  balance: number;
  pendingReport?: PaymentReport;
  /** Latest rejected report, if it's the most recent report. */
  rejectedReport?: PaymentReport;
  lastReceipt?: PaymentReceipt;
}

/** Due date under the company's terms: booking (period) invoices are issued
 *  + Net N; a custom invoice keeps the due date staff set when creating it. */
export function effectiveDue(inv: Pick<SharedInvoice, 'kind' | 'issued' | 'due'>, terms: InvoiceTerms): string {
  if (inv.kind === 'period' && /^\d{4}-\d{2}-\d{2}$/.test(inv.issued || '')) return addDaysISO(inv.issued, terms.dueDays);
  return inv.due;
}

/** Late fee owed for `daysLate` days past due (after grace), per the terms. */
export function lateFeeFor(total: number, daysLate: number, terms: InvoiceTerms): { fee: number; periods: number } {
  if (total <= 0 || daysLate <= 0 || terms.lateFeePct <= 0 || terms.lateFeeInterval === 'none') return { fee: 0, periods: 0 };
  const periods =
    terms.lateFeeInterval === 'once' ? 1 : Math.ceil(daysLate / (terms.lateFeeInterval === 'week' ? 7 : 30));
  return { fee: round2(total * (terms.lateFeePct / 100) * periods), periods };
}

/** "2 wk × 1.5%" · "1 mo × 1.5%" (a month = 30 days) · "one-time 5%" — for fee breakdowns. */
export function lateFeeCountLabel(v: Pick<InvoiceView, 'terms' | 'lateFeePeriods'>): string {
  const t = v.terms;
  if (t.lateFeeInterval === 'once') return `one-time ${t.lateFeePct}%`;
  if (t.lateFeeInterval === 'week') return `${v.lateFeePeriods} wk × ${t.lateFeePct}%`;
  if (t.lateFeeInterval === 'month') return `${v.lateFeePeriods} mo × ${t.lateFeePct}%`;
  return 'no late fee';
}

/**
 * Everything the UI needs about an invoice right now, under the company's
 * payment terms (`terms`, else the `companyTerms` the server attached, else
 * Net 30 with no late fee). Late fees accrue from the due date + grace period
 * until money is received — the clock stops at the date a pending payment
 * report says the money was sent, or at the final receipt.
 */
export function viewInvoice(
  inv0: SharedInvoice,
  now: number = Date.now(),
  termsIn?: Partial<InvoiceTerms> | null
): InvoiceView {
  const terms = normalizeTerms(termsIn ?? inv0.companyTerms);
  const due = effectiveDue(inv0, terms);
  const inv: SharedInvoice = due === inv0.due && inv0.kind !== 'period' ? inv0 : { ...inv0, due, terms: inv0.kind === 'period' ? termsLabel(terms) : inv0.terms };
  const today = startOfToday(now);
  const paid = round2((inv.payments ?? []).reduce((s, p) => s + (Number(p.amount) || 0), 0));
  const reports = inv.reports ?? [];
  const pendingReport = [...reports].reverse().find((r) => r.status === 'pending');
  const latest = reports[reports.length - 1];
  const rejectedReport = latest?.status === 'rejected' ? latest : undefined;
  const lastReceipt = (inv.payments ?? [])[(inv.payments ?? []).length - 1];
  const issuedYet = localDay(inv.issued) <= today;

  const total = round2(inv.total);
  const dueDay = localDay(inv.due);

  // Settled on principal alone? Then the clock stopped at the last receipt.
  const settledOnPrincipal = paid >= total - 0.005 && total > 0;
  let clock = today;
  if (pendingReport?.sentDate) clock = Math.min(clock, localDay(pendingReport.sentDate));
  if (settledOnPrincipal && lastReceipt) clock = Math.min(clock, localDay(lastReceipt.receivedAt));

  // Grace days push the start of late fees (and collections) past the due date.
  const daysLateAtClock = Math.max(0, Math.round((clock - dueDay) / DAY) - terms.graceDays);
  const weeksLate = daysLateAtClock > 0 ? Math.ceil(daysLateAtClock / 7) : 0;
  const fee = inv.lateFeeWaived ? { fee: 0, periods: 0 } : lateFeeFor(total, daysLateAtClock, terms);
  const lateFee = fee.fee;
  const amountDue = round2(total + lateFee);
  const balance = round2(amountDue - paid);
  const daysOverdue = Math.max(0, Math.round((today - dueDay) / DAY));

  let status: InvoiceStatus;
  if (inv.voided) status = 'void';
  else if (!issuedYet) status = 'draft';
  else if (balance <= 0.005 && (paid > 0 || amountDue <= 0)) status = 'paid';
  else if (pendingReport) status = 'reported';
  else if (daysOverdue > 0) status = paid > 0 ? 'partial' : 'overdue';
  else status = paid > 0 ? 'partial' : 'open';

  const overdue =
    (status === 'overdue' || status === 'partial') && daysOverdue > 0 && balance > 0.005;

  return {
    inv,
    terms,
    due,
    lateFeePeriods: fee.periods,
    status,
    overdue,
    issuedYet,
    daysOverdue: status === 'paid' || status === 'void' ? 0 : daysOverdue,
    weeksLate,
    lateFee,
    amountDue,
    paid,
    balance,
    pendingReport,
    rejectedReport,
    lastReceipt,
  };
}

/** Newest first: issue date, then number. */
export function sortInvoices<T extends { inv: SharedInvoice } | SharedInvoice>(list: T[]): T[] {
  const get = (x: T) => ('inv' in x ? x.inv : x) as SharedInvoice;
  return [...list].sort((a, b) => {
    const A = get(a);
    const B = get(b);
    if (A.issued !== B.issued) return A.issued < B.issued ? 1 : -1;
    return A.number < B.number ? 1 : -1;
  });
}

/* ------------------------------------------------------------------ */
/* Collections (dunning) — replaces the old per-browser "paid" flags    */
/* ------------------------------------------------------------------ */

export type InvoiceDunningLevel = 'ok' | 'late' | 'card_only' | 'paused';

/**
 * Weeks are counted past the due date + the company's grace days:
 *   • 1–2 weeks late → late fee per the company's terms, if any (still bookable)
 *   • 3 weeks late   → invoiced (ACH) bookings disabled; a card is required
 *   • 4+ weeks late  → new bookings paused until the balance clears
 * Invoices with a payment report awaiting confirmation don't count against the
 * customer (they told us they paid); a rejected report puts it back.
 */
export function invoiceDunning(
  invoices: SharedInvoice[],
  now: number = Date.now()
): { level: InvoiceDunningLevel; weeksLate: number; balance: number } {
  let maxWeeks = 0;
  let balance = 0;
  for (const inv of invoices) {
    const v = viewInvoice(inv, now);
    if (v.status === 'void' || v.status === 'draft' || v.status === 'paid' || v.status === 'reported')
      continue;
    balance += Math.max(0, v.balance);
    if (v.overdue && v.weeksLate > maxWeeks) maxWeeks = v.weeksLate;
  }
  const level: InvoiceDunningLevel =
    maxWeeks >= 4 ? 'paused' : maxWeeks >= 3 ? 'card_only' : maxWeeks >= 1 ? 'late' : 'ok';
  return { level, weeksLate: maxWeeks, balance: round2(balance) };
}

/* ------------------------------------------------------------------ */
/* Who may pay (Enterprise)                                            */
/* ------------------------------------------------------------------ */

/**
 * "Admins with paying power": an admin who is the account owner / super admin,
 * sits in Finance, or was given an explicit per-person full-access grant.
 * Team-manager admins (e.g. a Sales manager) can view invoices but don't get
 * the overdue pop-up and can't report payments. Reps viewing-as never can.
 */
export function canPayInvoices(
  user: { role: string; superAdmin?: boolean; department?: string; fullAccess?: boolean } | null | undefined,
  role: string
): boolean {
  if (!user || role !== 'admin') return false;
  return !!user.superAdmin || user.department === 'Finance' || !!user.fullAccess;
}

/* ------------------------------------------------------------------ */
/* Period (booking) invoices                                           */
/* ------------------------------------------------------------------ */

interface BookingLike {
  id: string;
  type: string;
  title: string;
  detail?: string;
  travelerId: string;
  guestName?: string;
  department?: string;
  startDate: string;
  endDate: string;
  price: number;
  status: string;
  createdAt: string;
  roomType?: string;
  airline?: string;
}

export function bookingCategory(type?: string): string {
  if (type === 'hotel') return 'Hotel';
  if (type === 'flight') return 'Flight';
  if (type === 'car') return 'Car rental';
  if (type === 'train') return 'Rail';
  return 'Travel';
}

/** The monthly invoice period a booking falls into (YYYY-MM of its booking
 *  date, as a calendar day in the company's time zone — see ./dates). */
export function periodKeyOf(iso: string, tz: string = DEFAULT_TIME_ZONE): string {
  return dayKey(iso, tz).slice(0, 7);
}

export const periodInvoiceId = (period: string) => `inv_p_${period}`;

function nightsBetween(a: string, b: string): number {
  const n = Math.round((localDay(b) - localDay(a)) / DAY);
  return n > 0 ? n : 1;
}

/**
 * Build the booking invoices a company SHOULD have from its confirmed bookings:
 * one per calendar month, issued on the 28th, due per the company's terms
 * (default Net 30). Line totals are the booking price exactly — hotel rates
 * already include taxes and fees.
 */
export function buildPeriodInvoices(input: {
  companyId: string;
  bookings: BookingLike[];
  userName: (id: string) => string;
  billTo: InvoiceBillTo;
  nowIso: string;
  terms?: Partial<InvoiceTerms> | null;
  timeZone?: string;
}): SharedInvoice[] {
  const terms = normalizeTerms(input.terms);
  const byPeriod = new Map<string, BookingLike[]>();
  for (const b of input.bookings ?? []) {
    if (b.status !== 'confirmed') continue;
    const k = periodKeyOf(b.createdAt, input.timeZone);
    if (!k) continue;
    byPeriod.set(k, [...(byPeriod.get(k) ?? []), b]);
  }
  return [...byPeriod.entries()].map(([period, list]) => {
    const [y, m] = period.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const issued = `${period}-28`;
    const lines: InvoiceLineItem[] = list
      .slice()
      .sort((a, b) => (a.startDate < b.startDate ? -1 : 1))
      .map((b) => {
        const nights = b.type === 'hotel' ? nightsBetween(b.startDate, b.endDate) : undefined;
        const extra = b.roomType ? ` · ${b.roomType}` : b.airline ? ` · ${b.airline}` : '';
        return {
          id: `li_${b.id}`,
          category: bookingCategory(b.type),
          description: `${b.title}${extra}`,
          traveler: b.guestName || input.userName(b.travelerId),
          department: b.department || undefined,
          startDate: b.startDate,
          endDate: b.endDate,
          nights,
          bookingId: b.id,
          quantity: 1,
          unitAmount: round2(b.price),
          amount: round2(b.price),
        };
      });
    const total = sumLines(lines);
    return {
      id: periodInvoiceId(period),
      companyId: input.companyId,
      kind: 'period' as const,
      period,
      periodStart: `${period}-01`,
      periodEnd: `${period}-${String(lastDay).padStart(2, '0')}`,
      number: `HV-${period.replace('-', '')}`,
      billTo: input.billTo,
      issued,
      due: addDaysISO(issued, terms.dueDays),
      terms: termsLabel(terms),
      lines,
      subtotal: total,
      total,
      reports: [],
      payments: [],
      audit: [
        {
          at: input.nowIso,
          by: 'HeyVacay billing',
          side: 'system' as const,
          action: 'Invoice generated',
          detail: `${lines.length} booking${lines.length === 1 ? '' : 's'} from ${periodLabel(period)}`,
        },
      ],
      createdAt: input.nowIso,
      createdBy: 'HeyVacay billing',
      updatedAt: input.nowIso,
      rev: 1,
    };
  });
}

/** Has anyone acted on this invoice (so its lines must be frozen)? */
export function isTouched(inv: SharedInvoice): boolean {
  return !!inv.voided || (inv.reports ?? []).length > 0 || (inv.payments ?? []).length > 0;
}

export function linesSignature(lines: InvoiceLineItem[]): string {
  return lines.map((l) => `${l.bookingId ?? l.id}:${l.amount}:${l.traveler ?? ''}`).join('|');
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

export const DELETE_REASONS = [
  { code: 'duplicate', label: 'Duplicate invoice' },
  { code: 'error', label: 'Created in error / wrong amounts' },
  { code: 'reissued', label: 'Replaced by a corrected invoice' },
  { code: 'cancelled', label: 'Bookings cancelled or refunded' },
  { code: 'credited', label: 'Credited / settled outside HeyVacay' },
  { code: 'writeoff', label: 'Written off (uncollectable)' },
  { code: 'other', label: 'Other' },
] as const;

export type InvoiceOp =
  | { type: 'create'; invoice: SharedInvoice }
  | { type: 'sync_period'; invoice: SharedInvoice }
  | { type: 'report_payment'; report: PaymentReport }
  | {
      type: 'confirm_payment';
      receipt: PaymentReceipt;
      reportId?: string;
      waiveLateFee?: boolean;
    }
  | { type: 'reject_report'; reportId: string; note: string }
  | { type: 'void'; reasonCode: string; reason: string; detail: string }
  | { type: 'restore'; note?: string }
  | { type: 'waive_late_fee'; waived: boolean };

export class InvoiceOpError extends Error {}

function fail(msg: string): never {
  throw new InvoiceOpError(msg);
}

function stamp(
  inv: SharedInvoice,
  actor: InvoiceActor,
  nowIso: string,
  action: string,
  detail?: string
): SharedInvoice {
  return {
    ...inv,
    audit: [...(inv.audit ?? []), { at: nowIso, by: actor.name, side: actor.side, action, detail }],
    updatedAt: nowIso,
    rev: (inv.rev ?? 0) + 1,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11-30" → "Nov 30, 2026"; "2026-11-30T23:22" → "Nov 30, 2026 11:22 PM" (no TZ shift). */
export function fmtDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso || '');
  if (!m) return iso;
  const day = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
  if (!m[4]) return day;
  const h = Number(m[4]);
  return `${day} ${h % 12 || 12}:${m[5]} ${h >= 12 ? 'PM' : 'AM'}`;
}

const fmt$ = (n: number) =>
  `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Apply one operation to the current stored record. Returns the next record,
 * or `null` when the op is a no-op (e.g. a period sync with nothing to change).
 * Throws InvoiceOpError on invalid input.
 */
export function applyInvoiceOp(
  current: SharedInvoice | null,
  op: InvoiceOp,
  actor: InvoiceActor,
  nowIso: string
): SharedInvoice | null {
  if (op.type === 'create') {
    if (current) fail('An invoice with this id already exists.');
    const lines = (op.invoice.lines ?? []).map((l) => ({ ...l, amount: lineAmount(l) }));
    const total = sumLines(lines);
    return {
      ...op.invoice,
      lines,
      subtotal: total,
      total,
      reports: [],
      payments: [],
      voided: undefined,
      audit: [
        {
          at: nowIso,
          by: actor.name,
          side: actor.side,
          action: 'Invoice created',
          detail: `${lines.length} line item${lines.length === 1 ? '' : 's'} · ${fmt$(total)}`,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      rev: 1,
    };
  }

  if (op.type === 'sync_period') {
    const next = op.invoice;
    if (!current) return { ...next, createdAt: nowIso, updatedAt: nowIso, rev: 1 };
    if (isTouched(current)) return null; // frozen once anyone acted on it
    if (
      linesSignature(current.lines) === linesSignature(next.lines) &&
      current.billTo?.name === next.billTo?.name
    )
      return null;
    return stamp(
      { ...current, lines: next.lines, subtotal: next.subtotal, total: next.total, billTo: next.billTo },
      actor,
      nowIso,
      'Line items refreshed from bookings',
      `${next.lines.length} booking${next.lines.length === 1 ? '' : 's'} · ${fmt$(next.total)}`
    );
  }

  if (!current) fail('Invoice not found.');

  switch (op.type) {
    case 'report_payment': {
      if (current.voided) fail('This invoice was voided.');
      const r = op.report;
      if (!r?.id) fail('Missing report.');
      if (r.method !== ACCEPTED_PAYMENT_METHOD)
        fail('We only accept ACH (direct deposit) payments right now.');
      if (!String(r.memo || '').trim()) fail('Add the memo / reference you used.');
      if (!(Number(r.amount) > 0)) fail('Enter the amount you sent.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.sentDate || '')) fail('Enter the date you sent it.');
      if ((current.reports ?? []).some((x) => x.status === 'pending'))
        fail('A payment report is already awaiting confirmation.');
      const report: PaymentReport = {
        ...r,
        amount: round2(r.amount),
        memo: r.memo.trim(),
        note: r.note?.trim() || undefined,
        status: 'pending',
        reportedAt: nowIso,
      };
      return stamp(
        { ...current, reports: [...(current.reports ?? []), report] },
        actor,
        nowIso,
        'Payment reported',
        `${fmt$(report.amount)} via ${report.method} sent ${fmtDay(report.sentDate)} · memo “${report.memo}”${
          report.proof ? ' · proof attached' : ''
        }`
      );
    }
    case 'confirm_payment': {
      if (current.voided) fail('This invoice was voided.');
      const rc = op.receipt;
      if (!(Number(rc?.amount) > 0)) fail('Enter the exact amount received.');
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rc.receivedAt || ''))
        fail('Enter the date and time the payment was received.');
      if (!String(rc.comments || '').trim()) fail('Add a comment for the record.');
      const reports = (current.reports ?? []).map((r) =>
        r.id === op.reportId || (!op.reportId && r.status === 'pending')
          ? { ...r, status: 'confirmed' as const, reviewedBy: actor.name, reviewedAt: nowIso }
          : r
      );
      const receipt: PaymentReceipt = {
        ...rc,
        amount: round2(rc.amount),
        comments: rc.comments.trim(),
        confirmedBy: actor.name,
        confirmedAt: nowIso,
      };
      const next: SharedInvoice = {
        ...current,
        reports,
        payments: [...(current.payments ?? []), receipt],
        lateFeeWaived: op.waiveLateFee ? true : current.lateFeeWaived,
      };
      const v = viewInvoice(next, Date.parse(nowIso) || Date.now());
      const outcome =
        v.balance > 0.005
          ? `partial — ${fmt$(v.balance)} still due`
          : v.balance < -0.005
            ? `overpaid by ${fmt$(-v.balance)}`
            : 'paid in full';
      return stamp(
        next,
        actor,
        nowIso,
        'Payment confirmed',
        `${fmt$(receipt.amount)} received ${fmtDay(receipt.receivedAt)} · ${outcome}${
          op.waiveLateFee ? ' · late fee waived' : ''
        } · “${receipt.comments}”`
      );
    }
    case 'reject_report': {
      const note = String(op.note || '').trim();
      if (!note) fail('Tell the customer why the payment could not be matched.');
      const found = (current.reports ?? []).find((r) => r.id === op.reportId);
      if (!found) fail('Payment report not found.');
      return stamp(
        {
          ...current,
          reports: current.reports.map((r) =>
            r.id === op.reportId
              ? { ...r, status: 'rejected' as const, reviewedBy: actor.name, reviewedAt: nowIso, reviewNote: note }
              : r
          ),
        },
        actor,
        nowIso,
        'Payment report not matched',
        note
      );
    }
    case 'void': {
      if (current.voided) fail('Already deleted.');
      const detail = String(op.detail || '').trim();
      if (!op.reasonCode || !op.reason) fail('Choose a reason.');
      if (detail.length < 3) fail('Add a short explanation.');
      return stamp(
        {
          ...current,
          voided: { by: actor.name, at: nowIso, reasonCode: op.reasonCode, reason: op.reason, detail },
        },
        actor,
        nowIso,
        'Invoice deleted',
        `${op.reason} — ${detail}`
      );
    }
    case 'restore': {
      if (!current.voided) return null;
      return stamp({ ...current, voided: undefined }, actor, nowIso, 'Invoice restored', op.note);
    }
    case 'waive_late_fee': {
      return stamp(
        { ...current, lateFeeWaived: op.waived },
        actor,
        nowIso,
        op.waived ? 'Late fee waived' : 'Late fee reinstated'
      );
    }
  }
  return null;
}

/** Next manual invoice number for a company, e.g. "INV-0004". */
export function nextManualNumber(existing: SharedInvoice[]): string {
  const max = existing.reduce((m, i) => {
    const n = /^INV-(\d+)$/.exec(i.number)?.[1];
    return n ? Math.max(m, Number(n)) : m;
  }, 0);
  return `INV-${String(max + 1).padStart(4, '0')}`;
}

/** Billing-period / coverage label for headers ("October 2026", or the issue month). */
export function invoiceCoverage(inv: SharedInvoice): string {
  if (inv.kind === 'period' && inv.period) return periodLabel(inv.period);
  return 'Custom invoice';
}
