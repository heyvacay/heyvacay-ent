'use client';

import { useState } from 'react';
import { Button, Field, cn } from '@/components/app/ui';
import { money2 } from '@/lib/format';
import { runInvoiceOp } from '@/lib/invoiceSync';
import { DELETE_REASONS, type InvoiceView } from '@/lib/sharedInvoices';
import { FormError, Modal, TextArea } from '@/components/invoices/InvoiceUi';

/**
 * Nova: delete an invoice. A reason is required (preset + explanation). It's a
 * SOFT delete — the record stays in the shared store with who/when/why, shows
 * under "Deleted invoices" in Nova (restorable), and disappears from the
 * customer's Invoice Center and from collections/late-fee calculations.
 */
export function DeleteInvoiceModal({
  companyId,
  view,
  rep,
  onClose,
}: {
  companyId: string;
  view: InvoiceView;
  rep: string;
  onClose: () => void;
}) {
  const [code, setCode] = useState<string>('');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const reason = DELETE_REASONS.find((r) => r.code === code);
  const ready = !!reason && detail.trim().length >= 3;

  const submit = async () => {
    if (!reason) return setError('Choose a reason.');
    if (detail.trim().length < 3) return setError('Add a short explanation for the audit log.');
    setSaving(true);
    const res = await runInvoiceOp(
      companyId,
      view.inv.id,
      { type: 'void', reasonCode: reason.code, reason: reason.label, detail: detail.trim() },
      { name: rep, side: 'heyvacay' }
    );
    setSaving(false);
    if (!res.ok) return setError(res.error);
    onClose();
  };

  return (
    <Modal
      onClose={onClose}
      tone="red"
      icon={
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path d="M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      }
      title={`Delete ${view.inv.number}?`}
      subtitle={`${view.inv.billTo?.name ?? ''} · ${money2(view.inv.total)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={submit} disabled={!ready || saving}>
            {saving ? 'Deleting…' : 'Delete invoice'}
          </Button>
        </>
      }
    >
      {(view.paid > 0 || view.pendingReport) && (
        <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {view.paid > 0
            ? `${money2(view.paid)} has already been received on this invoice.`
            : 'The customer has reported a payment on this invoice that is still awaiting confirmation.'}{' '}
          Make sure that&apos;s handled before deleting.
        </p>
      )}
      <p className="mb-2 text-sm font-medium text-slate-700">Why is it being deleted?</p>
      <div className="grid gap-2 sm:grid-cols-2 [&>*]:min-w-0">
        {DELETE_REASONS.map((r) => (
          <button
            key={r.code}
            type="button"
            onClick={() => setCode(r.code)}
            className={cn(
              'rounded-xl border px-3 py-2.5 text-left text-sm transition-colors',
              code === r.code
                ? 'border-red-300 bg-red-50 font-semibold text-red-700 ring-1 ring-red-200 dark:border-red-400/60 dark:ring-red-500/30'
                : 'border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
            )}
          >
            {r.label}
          </button>
        ))}
      </div>
      <div className="mt-4">
        <Field label="Explanation (saved to the audit log)">
          <TextArea
            rows={3}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder={
              code === 'duplicate'
                ? 'e.g. Same charges were billed on INV-0004.'
                : 'What happened, and anything the next person should know.'
            }
          />
        </Field>
      </div>
      <p className="mt-3 text-xs text-slate-400">
        The invoice is removed from the customer&apos;s Invoice Center and from late-fee / collections
        calculations. It stays in Nova under “Deleted invoices” with who, when and why — and can be
        restored.
      </p>
      <FormError>{error}</FormError>
    </Modal>
  );
}
