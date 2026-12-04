'use client';

import { MoneyInput } from '@/components/app/MoneyInput';
import { useMemo, useState } from 'react';
import { Button, Field, Input, Select } from '@/components/app/ui';
import { Receipt } from '@/components/icons';
import { money2, todayISO, uid } from '@/lib/format';
import { LINE_CATEGORIES, type LineCategory } from '@/lib/manualInvoices';
import { runInvoiceOp } from '@/lib/invoiceSync';
import {
  TAX_NOTE,
  addDaysISO,
  lineAmount,
  nextManualNumber,
  sumLines,
  type InvoiceBillTo,
  type InvoiceLineItem,
  type SharedInvoice,
} from '@/lib/sharedInvoices';
import { FormError, Modal, TextArea } from '@/components/invoices/InvoiceUi';

type Draft = { id: string; category: LineCategory; description: string; quantity: number; unitAmount: number; src?: InvoiceLineItem };

const newLine = (category: LineCategory = 'Support charges'): Draft => ({
  id: uid('li'),
  category,
  description: '',
  quantity: 1,
  unitAmount: 0,
});

/**
 * Nova: compose a custom invoice (any amount, custom line items) straight into
 * the shared store — it appears in the customer's Invoice Center immediately.
 * No tax field: hotel rates already include taxes and fees.
 */
export function InvoiceComposer({
  companyId,
  companyName,
  billTo: defaultBillTo,
  existing,
  createdBy,
  dueDays = 30,
  onClose,
  onCreated,
}: {
  companyId: string;
  companyName: string;
  billTo: InvoiceBillTo;
  existing: SharedInvoice[];
  createdBy: string;
  /** The company's Net N (default due date = issue date + N). */
  dueDays?: number;
  onClose: () => void;
  onCreated: (inv: SharedInvoice) => void;
}) {
  const today = todayISO();
  const [billName, setBillName] = useState(defaultBillTo.name || companyName);
  const [poNumber, setPoNumber] = useState('');
  const [issued, setIssued] = useState(today);
  const [due, setDue] = useState(addDaysISO(today, dueDays));
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<Draft[]>([newLine()]);
  const [pull, setPull] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const periodInvoices = existing.filter((i) => i.kind === 'period' && !i.voided);
  const total = useMemo(() => sumLines(items.map((l) => ({ amount: lineAmount(l) }))), [items]);

  const setItem = (id: string, patch: Partial<Draft>) =>
    setItems((list) => list.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  const pullBookings = (id: string) => {
    setPull('');
    const src = periodInvoices.find((i) => i.id === id);
    if (!src) return;
    const lines: Draft[] = src.lines.map((l) => ({
      id: uid('li'),
      category: 'Travel booking',
      description: `${l.traveler ? `${l.traveler} — ` : ''}${l.description}`,
      quantity: 1,
      unitAmount: l.amount,
      src: l,
    }));
    setItems((list) => {
      const base = list.length === 1 && !list[0].description && list[0].unitAmount === 0 ? [] : list;
      return [...base, ...lines];
    });
  };

  const create = async () => {
    if (!billName.trim()) return setError('Add who the invoice is billed to.');
    if (!items.length) return setError('Add at least one line item.');
    if (due < issued) return setError('The due date is before the issue date.');
    setSaving(true);
    setError('');
    const termDays = Math.max(0, Math.round((new Date(due).getTime() - new Date(issued).getTime()) / 86400000));
    const lines: InvoiceLineItem[] = items.map((l) => ({
      ...(l.src
        ? {
            traveler: l.src.traveler,
            department: l.src.department,
            startDate: l.src.startDate,
            endDate: l.src.endDate,
            nights: l.src.nights,
            bookingId: l.src.bookingId,
          }
        : {}),
      id: l.id,
      category: l.category,
      description: l.description.trim() || l.category,
      quantity: Number(l.quantity) || 0,
      unitAmount: Number(l.unitAmount) || 0,
      amount: lineAmount(l),
    }));
    const now = new Date().toISOString();
    const inv: SharedInvoice = {
      id: uid('inv_m'),
      companyId,
      kind: 'manual',
      number: nextManualNumber(existing),
      billTo: { ...defaultBillTo, name: billName.trim() },
      issued,
      due,
      terms: `Net ${termDays}`,
      poNumber: poNumber.trim() || undefined,
      notes: notes.trim() || undefined,
      lines,
      subtotal: 0,
      total: 0,
      reports: [],
      payments: [],
      audit: [],
      createdAt: now,
      createdBy,
      updatedAt: now,
      rev: 0,
    };
    const res = await runInvoiceOp(companyId, inv.id, { type: 'create', invoice: inv }, { name: createdBy, side: 'heyvacay' });
    setSaving(false);
    if (!res.ok) return setError(res.error);
    onCreated(res.invoice ?? inv);
  };

  return (
    <Modal
      onClose={onClose}
      size="lg"
      icon={<Receipt className="h-5 w-5" />}
      title="New invoice"
      subtitle={
        <>
          For <span className="font-medium text-slate-700">{companyName}</span> — shows in their Invoice
          Center as soon as you create it.
        </>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={create} disabled={saving || !billName.trim() || !items.length}>
            <Receipt className="h-4 w-4" /> {saving ? 'Creating…' : 'Create invoice'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
        <Field label="Bill to">
          <Input value={billName} onChange={(e) => setBillName(e.target.value)} placeholder="Company legal name" />
        </Field>
        <Field label="PO number (optional)">
          <Input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} placeholder="e.g. PO-4821" />
        </Field>
        <Field label="Issue date">
          <Input type="date" value={issued} onChange={(e) => setIssued(e.target.value)} />
        </Field>
        <Field label="Due date">
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
      </div>

      <div className="mt-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-slate-700">Line items</p>
          {periodInvoices.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-slate-400">
              Pull in bookings from
              <Select value={pull} onChange={(e) => pullBookings(e.target.value)} className="w-auto py-1 text-xs">
                <option value="">Choose invoice…</option>
                {periodInvoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.number} · {money2(i.total)}
                  </option>
                ))}
              </Select>
            </label>
          )}
        </div>
        <div className="space-y-2">
          {items.map((l) => (
            <div
              key={l.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-xl border border-slate-200 p-2.5 sm:grid-cols-[12.5rem_1fr_4rem_6.5rem_5.5rem_auto] sm:items-center"
            >
              <Select
                value={l.category}
                onChange={(e) => setItem(l.id, { category: e.target.value as LineCategory })}
                className="col-span-2 py-2 text-sm sm:col-span-1"
              >
                {LINE_CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
              <Input
                value={l.description}
                onChange={(e) => setItem(l.id, { description: e.target.value })}
                placeholder="Description"
                className="col-span-2 py-2 sm:col-span-1"
              />
              <Input
                type="number"
                value={l.quantity}
                onChange={(e) => setItem(l.id, { quantity: Number(e.target.value) })}
                className="py-2 text-right"
                title="Quantity"
                aria-label="Quantity"
              />
              <MoneyInput
                decimals
                value={l.unitAmount}
                onValueChange={(n) => setItem(l.id, { unitAmount: n ?? 0 })}
                className="py-2 text-right"
                title="Unit amount (USD)"
                aria-label="Unit amount"
              />
              <span className="text-right text-sm font-semibold tabular-nums text-slate-700">
                {money2(lineAmount(l))}
              </span>
              <button
                onClick={() => setItems((list) => list.filter((x) => x.id !== l.id))}
                className="justify-self-end rounded-lg px-2 py-1 text-slate-300 hover:bg-red-50 hover:text-red-500"
                title="Remove line"
                aria-label="Remove line"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <button
          onClick={() => setItems((list) => [...list, newLine()])}
          className="mt-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-sm font-medium text-slate-500 hover:border-brand hover:text-brand-dark"
        >
          + Add line item
        </button>
      </div>

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,1fr)_15rem]">
        <Field label="Notes (optional, printed on the invoice)">
          <TextArea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Airline change fees for the Q3 roadshow."
          />
        </Field>
        <div className="self-end rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-500">Subtotal</span>
            <span className="font-medium tabular-nums">{money2(total)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-slate-500">Taxes &amp; fees</span>
            <span className="text-slate-400">Included in hotel rates</span>
          </div>
          <div className="mt-1.5 flex justify-between border-t border-slate-200 pt-1.5 font-display text-base font-bold text-slate-900">
            <span>Total</span>
            <span className="tabular-nums">{money2(total)}</span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">{TAX_NOTE} — no tax is added.</p>
        </div>
      </div>
      <FormError>{error}</FormError>
    </Modal>
  );
}
