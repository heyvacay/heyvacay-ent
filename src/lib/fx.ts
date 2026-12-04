/**
 * Foreign-currency expenses.
 *
 * A receipt in another currency is recorded with BOTH amounts:
 *   • `originalAmount` + `currency` — exactly what the receipt says (¥12,000),
 *   • `amount` — converted to the company currency (≈ $81.20), which is what
 *     budgets, reports, policies, reimbursement and accounting use,
 *   • `fx` — the rate used, where it came from and whether it is a live market
 *     rate or a built-in ESTIMATE.
 *
 * Live rates come from /api/fx (server, with a timeout); when no live source is
 * reachable we fall back to the approximate table below and flag the result as
 * estimated. An estimated (or missing) conversion is never auto-approved — a
 * manager reviews it (see decideAutoApproval in expenseRules.ts).
 *
 * Pure + isomorphic.
 */

import type { Expense, FxRate } from './types';

/**
 * Approximate units of each currency per 1 USD (mid-market, rounded). Only
 * used when no live rate is available, and always flagged as an estimate.
 */
export const FALLBACK_PER_USD: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 147.78,
  CAD: 1.37,
  AUD: 1.52,
  NZD: 1.66,
  CHF: 0.88,
  CNY: 7.2,
  HKD: 7.8,
  SGD: 1.34,
  INR: 83.5,
  KRW: 1370,
  MXN: 18.0,
  BRL: 5.4,
  SEK: 10.6,
  NOK: 10.7,
  DKK: 6.85,
  PLN: 3.95,
  CZK: 23.0,
  HUF: 360,
  ZAR: 18.4,
  AED: 3.6725,
  SAR: 3.75,
  ILS: 3.7,
  TRY: 34.0,
  THB: 35.5,
  TWD: 32.0,
  PHP: 57.0,
  IDR: 16000,
  MYR: 4.6,
  VND: 25000,
};

export const FALLBACK_SOURCE = 'built-in table';
/** Date the fallback table was last reviewed. */
export const FALLBACK_AS_OF = '2026-01-01';

/** The currencies offered in the expense form. */
export const COMMON_CURRENCIES = Object.keys(FALLBACK_PER_USD);

export const normCurrency = (c?: string | null) => String(c || '').trim().toUpperCase();

/** Approximate rate from the built-in table (estimated), or null if unknown. */
export function fallbackRate(from: string, to: string): FxRate | null {
  const f = normCurrency(from);
  const t = normCurrency(to);
  const pf = FALLBACK_PER_USD[f];
  const pt = FALLBACK_PER_USD[t];
  if (!pf || !pt) return null;
  return {
    from: f,
    to: t,
    rate: f === t ? 1 : pt / pf,
    source: FALLBACK_SOURCE,
    asOf: FALLBACK_AS_OF,
    estimated: f !== t,
  };
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Convert an amount with a rate, rounded to cents of the target currency. */
export function convertAmount(amount: number, fx: Pick<FxRate, 'rate'>): number {
  return r2((Number(amount) || 0) * fx.rate);
}

/** Currency format with the currency's own decimals (¥12,000 · $81.20 · €9.50). */
export function formatMoney(n: number, currency = 'USD'): string {
  const c = normCurrency(currency) || 'USD';
  try {
    return (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: c });
  } catch {
    return `${c} ${(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
}

/** Is this expense in a currency other than the company's? */
export function isForeignExpense(
  e: Pick<Expense, 'currency' | 'originalAmount'>,
  companyCurrency = 'USD'
): boolean {
  const c = normCurrency(e.currency);
  return !!c && c !== normCurrency(companyCurrency || 'USD');
}

/** The receipt-currency total (falls back to amount for home-currency expenses). */
export function receiptTotal(e: Pick<Expense, 'amount' | 'currency' | 'originalAmount'>, companyCurrency = 'USD'): number {
  return isForeignExpense(e, companyCurrency) && e.originalAmount != null ? e.originalAmount : e.amount;
}

/** Units of company currency per unit of receipt currency (1 for home currency). */
export function receiptToCompanyRate(e: Pick<Expense, 'currency' | 'originalAmount' | 'fx'>, companyCurrency = 'USD'): number {
  if (!isForeignExpense(e, companyCurrency)) return 1;
  return e.fx?.rate && Number.isFinite(e.fx.rate) && e.fx.rate > 0 ? e.fx.rate : NaN;
}

/**
 * Why a foreign-currency expense can't be auto-approved, or null if it can.
 * Only a LIVE rate allows it; estimated or missing rates go to a manager.
 */
export function fxReviewReason(
  e: Pick<Expense, 'currency' | 'originalAmount' | 'fx'>,
  companyCurrency = 'USD'
): string | null {
  if (!isForeignExpense(e, companyCurrency)) return null;
  const c = normCurrency(e.currency);
  if (!e.fx || !(e.fx.rate > 0)) return `No exchange rate for ${c} — a manager must confirm the amount.`;
  if (e.fx.estimated) return `${c} was converted at an estimated rate — a manager must confirm the amount.`;
  return null;
}

/**
 * "¥12,000 (≈ $81.20)" for foreign-currency expenses, "$81.20" otherwise.
 * `estimatedMark` adds "est." when the rate is an estimate.
 */
export function expenseAmountLabel(
  e: Pick<Expense, 'amount' | 'currency' | 'originalAmount' | 'fx'>,
  companyCurrency = 'USD',
  opts: { estimatedMark?: boolean } = {}
): string {
  const home = formatMoney(e.amount, companyCurrency);
  if (!isForeignExpense(e, companyCurrency) || e.originalAmount == null) return home;
  const est = opts.estimatedMark && e.fx?.estimated ? ' est.' : '';
  return `${formatMoney(e.originalAmount, e.currency)} (≈ ${home}${est})`;
}

/** "1 JPY = 0.00677 USD · built-in table (estimate)" — for tooltips / review. */
export function fxRateLabel(fx: FxRate): string {
  const digits = fx.rate >= 1 ? 4 : 6;
  return `1 ${fx.from} = ${fx.rate.toLocaleString('en-US', { maximumSignificantDigits: digits })} ${fx.to} · ${fx.source}${
    fx.estimated ? ' (estimate)' : ''
  }`;
}

/** Tooltip for an amount cell: the rate used, or undefined for home currency. */
export function fxAmountTitle(e: Pick<Expense, 'currency' | 'originalAmount' | 'fx'>): string | undefined {
  return e.fx && e.originalAmount != null ? fxRateLabel(e.fx) : undefined;
}
