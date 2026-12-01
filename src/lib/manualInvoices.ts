'use client';

/**
 * Custom (on-demand) invoices composed in Nova — any time, for any amount —
 * with line items for charges that don't come from a booking (airline change
 * fees, hotel incidentals, support/service charges, …).
 *
 * They are now ordinary records in the SHARED invoice store (kind: 'manual'),
 * so the customer sees them in their Invoice Center too. This module keeps the
 * line categories and migrates invoices an older build saved only in this
 * browser (`hv_crm_manual_invoices_<companyId>`) into the shared store.
 *
 * No tax: totals are the sum of the lines (hotel rates already include taxes).
 */

import { runInvoiceOp } from './invoiceSync';
import {
  addDaysISO,
  lineAmount,
  type InvoiceBillTo,
  type SharedInvoice,
} from './sharedInvoices';

export const LINE_CATEGORIES = [
  'Travel booking',
  'Airline incurred charges',
  'Hotel incurred charges',
  'Support charges',
  'Service fee',
  'Discount',
  'Other',
] as const;

export type LineCategory = (typeof LINE_CATEGORIES)[number];

interface LegacyManualInvoice {
  id: string;
  companyId: string;
  number: string;
  billTo: string;
  issued: string;
  due: string;
  items: { id: string; category: string; description: string; quantity: number; unitAmount: number }[];
  notes?: string;
  poNumber?: string;
  paid: boolean;
  createdBy: string;
  createdAt: string;
}

const legacyKey = (companyId: string) => `hv_crm_manual_invoices_${companyId}`;

/**
 * One-time move of locally-saved custom invoices into the shared store. Tax that
 * an old build added is dropped (totals = sum of lines). Returns how many moved.
 */
export async function migrateLegacyManualInvoices(
  companyId: string,
  existing: SharedInvoice[],
  billTo: InvoiceBillTo,
  actor: string
): Promise<number> {
  let list: LegacyManualInvoice[] = [];
  try {
    const raw = localStorage.getItem(legacyKey(companyId));
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    list = Array.isArray(parsed) ? parsed : [];
  } catch {
    return 0;
  }
  let moved = 0;
  for (const m of list) {
    const id = `inv_m_${m.id}`;
    if (existing.some((x) => x.id === id)) continue;
    const lines = (m.items ?? []).map((it) => ({
      id: it.id,
      category: it.category,
      description: it.description || it.category,
      quantity: Number(it.quantity) || 0,
      unitAmount: Number(it.unitAmount) || 0,
      amount: lineAmount(it),
    }));
    const termDays = Math.max(
      0,
      Math.round((new Date(m.due).getTime() - new Date(m.issued).getTime()) / 86400000)
    );
    const inv: SharedInvoice = {
      id,
      companyId,
      kind: 'manual',
      number: m.number,
      billTo: { ...billTo, name: m.billTo || billTo.name },
      issued: m.issued,
      due: m.due || addDaysISO(m.issued, 30),
      terms: `Net ${termDays}`,
      poNumber: m.poNumber,
      notes: m.notes,
      lines,
      subtotal: 0,
      total: 0,
      reports: [],
      payments: [],
      audit: [],
      createdAt: m.createdAt,
      createdBy: m.createdBy,
      updatedAt: m.createdAt,
      rev: 0,
    };
    const res = await runInvoiceOp(companyId, id, { type: 'create', invoice: inv }, {
      name: m.createdBy || actor,
      side: 'heyvacay',
    });
    if (res.ok) {
      moved += 1;
      if (m.paid) {
        await runInvoiceOp(
          companyId,
          id,
          {
            type: 'confirm_payment',
            receipt: {
              id: `pay_${m.id}`,
              receivedAt: `${m.issued}T12:00`,
              amount: res.invoice?.total ?? 0,
              comments: 'Marked paid before shared invoices (migrated).',
              confirmedBy: actor,
              confirmedAt: new Date().toISOString(),
            },
          },
          { name: actor, side: 'heyvacay' }
        );
      }
    }
  }
  try {
    localStorage.removeItem(legacyKey(companyId));
  } catch {
    /* ignore */
  }
  return moved;
}
