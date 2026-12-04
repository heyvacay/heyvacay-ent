/**
 * Money correctness: foreign-currency expenses, per-company invoice terms and
 * the customer-side invoice write guard.  Run: npm run test:money
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEED } from '../src/lib/seed';
import type { ExpenseDraftData, FxRate } from '../src/lib/types';
import { decideAutoApproval, draftToExpense, emptyDraftData, reconcile, submitBlockers } from '../src/lib/expenseRules';
import { expenseAmountLabel, fallbackRate } from '../src/lib/fx';
import {
  applyInvoiceOp,
  buildPeriodInvoices,
  lateFeeCountLabel,
  normalizeTerms,
  viewInvoice,
  type SharedInvoice,
} from '../src/lib/sharedInvoices';
import { customerChangeViolation, guardInvoiceOp } from '../src/lib/invoiceGuard';

/* ================================================================== */
/* Foreign currency                                                    */
/* ================================================================== */

const draft = (p: Partial<ExpenseDraftData>): ExpenseDraftData => ({
  ...emptyDraftData('2026-11-20'),
  merchant: 'Ichiran Shibuya',
  category: 'Meals',
  hasReceipt: true,
  ...p,
});

const LIVE_JPY: FxRate = { from: 'JPY', to: 'USD', rate: 0.0068, source: 'open.er-api.com', asOf: '2026-11-20T00:00:00Z', estimated: false };

test('a ¥12,000 receipt is recorded as ¥12,000 ≈ $81.20, not $12,000', () => {
  const e = draftToExpense(draft({ amount: '12000', currency: 'JPY' }), 'u_marcus', 'x', 'USD');
  assert.equal(e.currency, 'JPY');
  assert.equal(e.originalAmount, 12000);
  assert.equal(e.amount, 81.2);
  assert.equal(e.fx?.estimated, true);
  assert.equal(expenseAmountLabel(e, 'USD'), '¥12,000 (≈ $81.20)');
});

test('a live rate is used when the draft has one for the right pair', () => {
  const e = draftToExpense(draft({ amount: '12000', currency: 'JPY', fx: LIVE_JPY }), 'u_marcus', 'x', 'USD');
  assert.equal(e.amount, 81.6);
  assert.equal(e.fx?.estimated, false);
  // A rate for another pair is ignored (falls back to the estimate).
  const wrong = draftToExpense(draft({ amount: '12000', currency: 'JPY', fx: { ...LIVE_JPY, from: 'EUR' } }), 'u', 'x', 'USD');
  assert.equal(wrong.fx?.estimated, true);
});

test('home-currency expenses are unchanged', () => {
  const e = draftToExpense(draft({ amount: '42.5', currency: 'USD' }), 'u', 'x', 'USD');
  assert.equal(e.amount, 42.5);
  assert.equal(e.currency, undefined);
  assert.equal(e.originalAmount, undefined);
});

test('estimated foreign conversions never auto-approve; live ones may', () => {
  const state = SEED; // auto-approve on, up to $75 with a receipt
  const est = draftToExpense(draft({ amount: '5000', currency: 'JPY' }), 'u_marcus', 'x', 'USD');
  assert.ok(est.amount > 0 && est.amount < 75);
  const d1 = decideAutoApproval(est, state);
  assert.equal(d1.approval, null);
  assert.ok(d1.why.some((w) => /estimated rate/.test(w)), d1.why.join(' | '));

  const live = draftToExpense(draft({ amount: '5000', currency: 'JPY', fx: LIVE_JPY }), 'u_marcus', 'x', 'USD');
  const d2 = decideAutoApproval(live, state);
  assert.ok(d2.approval, d2.why.join(' | '));
});

test('an unknown currency blocks submit instead of guessing', () => {
  const e = draftToExpense(draft({ amount: '100', currency: 'XYZ' }), 'u', 'x', 'USD');
  assert.equal(e.amount, 0);
  assert.equal(e.fx, undefined);
  assert.ok(submitBlockers(e, SEED, { manual: true }).some((b) => /can’t convert XYZ/.test(b)));
  assert.equal(decideAutoApproval(e, SEED).approval, null);
});

test('itemized foreign receipts reconcile in the receipt currency', () => {
  const e = draftToExpense(
    draft({
      amount: '12000',
      currency: 'JPY',
      itemize: true,
      lineItems: [
        { id: 'a', description: 'Ramen', quantity: 2, unitPrice: 5000, total: 10000 },
        { id: 'b', description: 'Beer', quantity: 1, unitPrice: 2000, total: 2000 },
      ],
    }),
    'u',
    'x',
    'USD'
  );
  assert.equal(reconcile(e).ok, true);
  assert.equal(fallbackRate('JPY', 'USD')?.estimated, true);
});

/* ================================================================== */
/* Invoice terms                                                       */
/* ================================================================== */

const NOW = Date.parse('2026-12-04T18:00:00Z');

function periodInvoice(over: Partial<SharedInvoice> = {}): SharedInvoice {
  return {
    id: 'inv_p_2026-09',
    companyId: 'co_x',
    kind: 'period',
    period: '2026-09',
    number: 'HV-202609',
    billTo: { name: 'Acme' },
    issued: '2026-09-28',
    due: '2026-10-08', // old hard-coded Net 10
    terms: 'Net 10',
    lines: [{ id: 'l1', category: 'Hotel', description: 'Hotel', quantity: 1, unitAmount: 11300, amount: 11300 }],
    subtotal: 11300,
    total: 11300,
    reports: [],
    payments: [],
    audit: [],
    createdAt: '2026-09-28T00:00:00Z',
    createdBy: 'HeyVacay billing',
    updatedAt: '2026-09-28T00:00:00Z',
    rev: 1,
    ...over,
  };
}

test('default terms: Net 30 and NO late fee, recomputed for existing invoices', () => {
  const v = viewInvoice(periodInvoice(), NOW);
  assert.equal(v.due, '2026-10-28');
  assert.equal(v.inv.due, '2026-10-28');
  assert.equal(v.inv.terms, 'Net 30');
  assert.equal(v.overdue, true);
  assert.equal(v.lateFee, 0);
  assert.equal(v.amountDue, 11300);
});

test('staff-entered contract terms drive the late fee (1.5% per 30 days, 5 grace days)', () => {
  const terms = normalizeTerms({ dueDays: 30, lateFeePct: 1.5, lateFeeInterval: 'month', graceDays: 5 });
  // Due Oct 28, grace to Nov 2 → 32 days late on Dec 4 → 2 periods.
  const v = viewInvoice(periodInvoice({ companyTerms: terms }), NOW);
  assert.equal(v.lateFeePeriods, 2);
  assert.equal(v.lateFee, 339);
  assert.equal(lateFeeCountLabel(v), '2 mo × 1.5%');
  // Waived → no fee.
  assert.equal(viewInvoice(periodInvoice({ companyTerms: terms, lateFeeWaived: true }), NOW).lateFee, 0);
});

test('custom (manual) invoices keep the due date staff set', () => {
  const v = viewInvoice(periodInvoice({ kind: 'manual', due: '2026-11-15', terms: 'Net 14' }), NOW);
  assert.equal(v.due, '2026-11-15');
  assert.equal(v.inv.terms, 'Net 14');
});

test('new booking invoices are built with the company terms', () => {
  const [inv] = buildPeriodInvoices({
    companyId: 'co_x',
    bookings: [
      { id: 'b1', type: 'hotel', title: 'Hotel', travelerId: 'u1', startDate: '2026-11-03', endDate: '2026-11-05', price: 500, status: 'confirmed', createdAt: '2026-11-01T02:00:00.000Z' },
    ],
    userName: () => 'Pat',
    billTo: { name: 'Acme' },
    nowIso: '2026-11-20T00:00:00Z',
    terms: { dueDays: 45 },
  });
  // 1 Nov 02:00 UTC is still 31 Oct in the company's (Central) zone.
  assert.equal(inv.period, '2026-10');
  assert.equal(inv.terms, 'Net 45');
  assert.equal(inv.due, '2026-12-12');
});

/* ================================================================== */
/* Customer invoice writes                                             */
/* ================================================================== */

const customer = { name: 'Nadia', email: 'nadia@acme.co' };

test('customers can only report a payment; staff ops are refused', () => {
  const current = periodInvoice();
  for (const op of [
    { type: 'confirm_payment', receipt: { id: 'r', receivedAt: '2026-12-01T10:00', amount: 11300, comments: 'x', confirmedBy: '', confirmedAt: '' } },
    { type: 'void', reasonCode: 'other', reason: 'Other', detail: 'nope' },
    { type: 'waive_late_fee', waived: true },
    { type: 'create', invoice: current },
  ] as const) {
    const g = guardInvoiceOp({ role: 'customer', op: op as never, current, actor: customer });
    assert.equal(g.ok, false, op.type);
  }
  const ok = guardInvoiceOp({ role: 'staff', op: { type: 'waive_late_fee', waived: true }, current, actor: { name: 'Danil' } });
  assert.equal(ok.ok, true);
});

test('a customer payment report is stripped to customer fields and stays pending', () => {
  const current = periodInvoice();
  const g = guardInvoiceOp({
    role: 'customer',
    current,
    actor: customer,
    op: {
      type: 'report_payment',
      report: {
        id: 'rep1', reportedBy: 'x', reportedAt: '', method: 'ACH', memo: 'HV-202609', amount: 11300,
        sentDate: '2026-12-01', status: 'confirmed', reviewedBy: 'Me', reviewNote: 'all good',
      },
    },
  });
  assert.ok(g.ok);
  if (!g.ok || g.value.type !== 'report_payment') return;
  assert.equal(g.value.report.status, 'pending');
  assert.equal(g.value.report.reviewedBy, undefined);
  const next = applyInvoiceOp(current, g.value, { ...customer, side: 'customer' }, '2026-12-04T18:00:00Z');
  assert.equal(customerChangeViolation({ op: g.value, current, next }), null);
  assert.equal(viewInvoice(next!, NOW).status, 'reported');
});

test('customer writes that change amounts, lines, terms, fees or payments are rejected', () => {
  const current = periodInvoice();
  const op = { type: 'report_payment' as const, report: { id: 'r', reportedBy: '', reportedAt: '', method: 'ACH' as const, memo: 'm', amount: 1, sentDate: '2026-12-01', status: 'pending' as const } };
  const tampered: Partial<SharedInvoice>[] = [
    { total: 1, subtotal: 1 },
    { lines: [] },
    { due: '2027-06-01' },
    { terms: 'Net 365' },
    { lateFeeWaived: true },
    { payments: [{ id: 'p', receivedAt: '2026-12-01T00:00', amount: 11300, comments: '', confirmedBy: 'me', confirmedAt: '' }] },
  ];
  for (const t of tampered) {
    const next = { ...current, ...t };
    assert.ok(customerChangeViolation({ op, current, next }), JSON.stringify(t));
  }
});

test('a customer period sync is replaced by the server’s rebuilt invoice', () => {
  const rebuilt = periodInvoice({ due: '2026-10-28', terms: 'Net 30' });
  const forged = periodInvoice({ lines: [], total: 0, subtotal: 0, lateFeeWaived: true, payments: [{ id: 'p', receivedAt: '', amount: 9, comments: '', confirmedBy: '', confirmedAt: '' }] });
  const g = guardInvoiceOp({ role: 'customer', op: { type: 'sync_period', invoice: forged }, current: null, actor: customer, rebuilt });
  assert.ok(g.ok);
  if (!g.ok || g.value.type !== 'sync_period') return;
  assert.equal(g.value.invoice.total, 11300);
  assert.deepEqual(g.value.invoice.payments, []);
  assert.equal(g.value.invoice.lateFeeWaived, undefined);
  // Without a server copy (no bookings on file) a customer can't create one.
  const none = guardInvoiceOp({ role: 'customer', op: { type: 'sync_period', invoice: forged }, current: null, actor: customer, rebuilt: null });
  assert.equal(none.ok, false);
});
