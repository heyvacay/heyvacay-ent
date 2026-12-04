/**
 * Invoiced-billing collections state. Computed from the company's SHARED
 * invoices (see `invoiceDunning` in sharedInvoices.ts and `useInvoiceDunning`
 * in invoiceSync.ts) so the customer app and Nova always agree:
 *   • 1–2 weeks late → late fee per the company's contract terms, if any (still bookable)
 *   • 3 weeks late   → invoiced (ACH) bookings disabled; a card is required
 *   • 4+ weeks late  → new bookings paused until the balance clears
 * Invoices are itemized at booking prices — no tax is added (hotel rates
 * already include taxes and fees).
 */
export type DunningLevel = 'ok' | 'late' | 'card_only' | 'paused';

export interface DunningState {
  level: DunningLevel;
  weeksLate: number;
  /** Outstanding balance across all unpaid, issued invoices (incl. late fees). */
  balance: number;
}

export {
  DEFAULT_INVOICE_TERMS,
  INVOICE_DUE_DAYS,
  periodKeyOf as invoicePeriodKey,
} from './sharedInvoices';
