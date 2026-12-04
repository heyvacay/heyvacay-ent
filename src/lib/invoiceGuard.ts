/**
 * Field-level write rules for shared invoices (called by
 * /api/workspace/invoices before and after an operation is applied).
 *
 * Who may change what:
 *   • HeyVacay staff (Nova): everything — create, confirm/reject payments,
 *     void/restore, waive late fees, and the company's payment terms.
 *   • The customer (Enterprise): only customer actions — report a payment
 *     ("I've paid", with proof), and let the app materialize monthly booking
 *     invoices, which the SERVER rebuilds from the company's stored bookings
 *     and terms (whatever lines/amounts/dates the browser sent are ignored).
 *     Amounts, line items, terms, due dates, status→paid, fees, waivers and
 *     receipts can never be changed from the customer side.
 *
 * Authentication (who the caller is) is decided by the route; this module only
 * enforces what a caller of each role may change, comparing the result against
 * the stored record.
 *
 * Pure + isomorphic (no server-only imports) so it can be unit-tested.
 */

import {
  ACCEPTED_PAYMENT_METHOD,
  normalizeTerms,
  type InvoiceBillTo,
  type InvoiceOp,
  type InvoiceTerms,
  type PaymentReport,
  type SharedInvoice,
} from './sharedInvoices';

export type InvoiceCallerRole = 'staff' | 'customer';

export type GuardResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const deny = (error: string, status = 403): { ok: false; status: number; error: string } => ({
  ok: false,
  status,
  error,
});

/** Operations a customer may send at all. */
export const CUSTOMER_INVOICE_OPS = new Set<InvoiceOp['type']>(['report_payment', 'sync_period']);

const str = (v: unknown, max: number) => (v == null ? '' : String(v)).slice(0, max);

/** Only the fields a customer may fill in on a payment report. */
export function sanitizeCustomerReport(r: Partial<PaymentReport> | undefined, actor: { name: string; email?: string }): PaymentReport {
  const proof = r?.proof
    ? {
        id: str(r.proof.id, 80),
        name: str(r.proof.name, 160),
        type: str(r.proof.type, 60),
        size: Number(r.proof.size) || 0,
        dataUrl: r.proof.dataUrl ? String(r.proof.dataUrl) : undefined,
      }
    : undefined;
  return {
    id: str(r?.id, 80) || `rep_${Date.now().toString(36)}`,
    reportedBy: actor.name,
    reportedByEmail: actor.email,
    reportedAt: '', // set by applyInvoiceOp
    method: (r?.method ?? ACCEPTED_PAYMENT_METHOD) as PaymentReport['method'],
    memo: str(r?.memo, 200),
    amount: Number(r?.amount) || 0,
    sentDate: str(r?.sentDate, 10),
    note: r?.note ? str(r.note, 1000) : undefined,
    proof,
    status: 'pending',
  };
}

function sanitizeBillTo(b: Partial<InvoiceBillTo> | undefined, fallback: InvoiceBillTo): InvoiceBillTo {
  if (!b || typeof b !== 'object') return fallback;
  return {
    name: str(b.name, 200) || fallback.name,
    attn: b.attn ? str(b.attn, 200) : undefined,
    email: b.email ? str(b.email, 200) : undefined,
    address: b.address ? str(b.address, 500) : undefined,
  };
}

/**
 * Check (and rewrite) an operation BEFORE it is applied.
 *  - `rebuilt` is the server's own version of a booking (period) invoice,
 *    built from the stored bookings + company terms; required for a customer
 *    `sync_period` (null → refused).
 */
export function guardInvoiceOp(input: {
  role: InvoiceCallerRole;
  op: InvoiceOp;
  current: SharedInvoice | null;
  actor: { name: string; email?: string };
  rebuilt?: SharedInvoice | null;
}): GuardResult<InvoiceOp> {
  const { role, op, current, actor, rebuilt } = input;
  if (role === 'staff') return { ok: true, value: op };
  if (!CUSTOMER_INVOICE_OPS.has(op.type)) return deny('Only HeyVacay can make that change to an invoice.');

  if (op.type === 'report_payment') {
    if (!current) return deny('Invoice not found.', 404);
    return { ok: true, value: { type: 'report_payment', report: sanitizeCustomerReport(op.report, actor) } };
  }

  // sync_period — never trust the browser's lines, totals, dates or terms.
  if (op.type === 'sync_period') {
    if (!rebuilt) return deny('There are no confirmed bookings on file for that period yet.', 409);
    if (current && current.kind !== 'period') return deny('Only HeyVacay can change that invoice.');
    const billTo = sanitizeBillTo(op.invoice?.billTo, rebuilt.billTo);
    return { ok: true, value: { type: 'sync_period', invoice: { ...rebuilt, billTo } } };
  }
  return deny('Only HeyVacay can make that change to an invoice.');
}

/** Fields only HeyVacay may change. Compared stored → next for customer writes. */
const PROTECTED: (keyof SharedInvoice)[] = [
  'id',
  'companyId',
  'kind',
  'period',
  'periodStart',
  'periodEnd',
  'number',
  'issued',
  'due',
  'terms',
  'poNumber',
  'notes',
  'lines',
  'subtotal',
  'total',
  'lateFeeWaived',
  'payments',
  'voided',
  'createdBy',
];

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Check the RESULT of a customer write against the stored record. Returns an
 * error message when a protected field changed, else null. For a booking-period
 * sync the protected fields must equal the server's rebuilt invoice.
 */
export function customerChangeViolation(input: {
  op: InvoiceOp;
  current: SharedInvoice | null;
  next: SharedInvoice | null;
  rebuilt?: SharedInvoice | null;
}): string | null {
  const { op, current, next, rebuilt } = input;
  if (!next) return null; // no-op
  if (op.type === 'sync_period') {
    if (!rebuilt) return 'Booking invoices are generated by HeyVacay.';
    for (const k of ['lines', 'subtotal', 'total'] as const) {
      if (!same(next[k], rebuilt[k])) return `Invoice ${k} must match the bookings on file.`;
    }
    if (current) {
      for (const k of ['issued', 'due', 'terms', 'number', 'kind', 'period', 'payments', 'voided', 'lateFeeWaived', 'reports'] as const) {
        if (!same(next[k], current[k])) return `Only HeyVacay can change an invoice's ${k}.`;
      }
    } else if ((next.payments ?? []).length || (next.reports ?? []).length || next.voided || next.lateFeeWaived) {
      return 'A new booking invoice cannot carry payments or waivers.';
    }
    return null;
  }
  if (!current) return 'Invoice not found.';
  for (const k of PROTECTED) {
    if (!same(next[k], current[k])) return `Only HeyVacay can change an invoice's ${String(k)}.`;
  }
  // Reports: the existing ones are untouched; at most one new, pending report.
  const before = current.reports ?? [];
  const after = next.reports ?? [];
  if (after.length < before.length || after.length > before.length + 1) return 'Payment reports can only be added.';
  for (let i = 0; i < before.length; i++) {
    if (!same(before[i], after[i])) return 'Only HeyVacay can review a payment report.';
  }
  const added = after[before.length];
  if (added && added.status !== 'pending') return 'A payment report starts as pending.';
  if (added && (added.reviewedBy || added.reviewedAt || added.reviewNote)) return 'Only HeyVacay can review a payment report.';
  return null;
}

/** Validate staff-entered payment terms (throws nothing; clamps). */
export function sanitizeTerms(t: Partial<InvoiceTerms> | undefined, by: string, nowIso: string): InvoiceTerms {
  return { ...normalizeTerms(t), updatedBy: by.slice(0, 120), updatedAt: nowIso };
}

/** Strip server-attached / derived fields before a record is stored. */
export function storable(inv: SharedInvoice): SharedInvoice {
  const { companyTerms: _drop, ...rest } = inv;
  void _drop;
  return rest as SharedInvoice;
}
