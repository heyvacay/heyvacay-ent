'use client';

import { useEffect, useState } from 'react';
import { Button, Field, Input, Select } from '@/components/app/ui';
import { saveInvoiceTerms } from '@/lib/invoiceSync';
import {
  DEFAULT_INVOICE_TERMS,
  lateFeeRuleText,
  normalizeTerms,
  termsLabel,
  type InvoiceTerms,
  type LateFeeInterval,
} from '@/lib/sharedInvoices';
import { shortDate } from '@/lib/format';

/**
 * Nova: the company's invoice payment terms, taken from its signed contract.
 * Only HeyVacay admins can edit them (the server also refuses customer
 * sessions). Every invoice's due date and late fee — in Nova and in the
 * customer's Invoice Center — is recomputed from these terms.
 */
export function InvoiceTermsCard({
  companyId,
  terms: termsIn,
  rep,
  canEdit,
}: {
  companyId: string;
  terms: InvoiceTerms | undefined;
  rep: string;
  canEdit: boolean;
}) {
  const terms = normalizeTerms(termsIn ?? DEFAULT_INVOICE_TERMS);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(terms);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = JSON.stringify(terms);
  useEffect(() => {
    if (!editing) setDraft(JSON.parse(key) as InvoiceTerms);
  }, [key, editing]);

  const save = async () => {
    setBusy(true);
    setError('');
    const res = await saveInvoiceTerms(companyId, draft, { name: rep, side: 'heyvacay' });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setEditing(false);
  };

  return (
    <div className="border-b border-slate-200 px-5 py-3" data-testid="invoice-terms">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-semibold text-slate-800">Payment terms:</span>{' '}
          <span className="text-slate-700">
            {termsLabel(terms)} · {lateFeeRuleText(terms)}
            {terms.graceDays > 0 && terms.lateFeePct === 0 ? ` · ${terms.graceDays}-day grace period` : ''}
          </span>
          <span className="block text-[11px] text-slate-400">
            {terms.updatedAt
              ? `From the contract${terms.note ? ` (${terms.note})` : ''} · set by ${terms.updatedBy ?? 'HeyVacay'} ${shortDate(terms.updatedAt.slice(0, 10))}`
              : terms.note
                ? terms.note
                : 'Defaults (Net 30, no late fee) until the contract’s terms are entered.'}
          </span>
        </div>
        {canEdit && !editing && (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit terms
          </Button>
        )}
      </div>
      {editing && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Due (Net days)">
            <Input
              type="number"
              min={0}
              max={180}
              value={draft.dueDays}
              onChange={(e) => setDraft({ ...draft, dueDays: Number(e.target.value) })}
            />
          </Field>
          <Field label="Late fee %">
            <Input
              type="number"
              min={0}
              max={25}
              step="0.1"
              value={draft.lateFeePct}
              onChange={(e) => setDraft({ ...draft, lateFeePct: Number(e.target.value) })}
            />
          </Field>
          <Field label="Charged">
            <Select
              value={draft.lateFeeInterval}
              onChange={(e) => setDraft({ ...draft, lateFeeInterval: e.target.value as LateFeeInterval })}
            >
              <option value="none">No late fee</option>
              <option value="once">Once</option>
              <option value="week">Per week late</option>
              <option value="month">Per 30 days late</option>
            </Select>
          </Field>
          <Field label="Grace days">
            <Input
              type="number"
              min={0}
              max={90}
              value={draft.graceDays}
              onChange={(e) => setDraft({ ...draft, graceDays: Number(e.target.value) })}
            />
          </Field>
          <Field label="Contract reference">
            <Input
              value={draft.note ?? ''}
              placeholder="MSA §4, signed 2026-03-02"
              onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            />
          </Field>
          <p className="text-xs text-slate-500 sm:col-span-2 lg:col-span-3">
            Preview: {termsLabel(draft)} · {lateFeeRuleText(draft)}. Applies to every open invoice for this
            company right away.
          </p>
          <div className="flex items-center justify-end gap-2 sm:col-span-2">
            {error && <span className="text-xs font-medium text-red-600">{error}</span>}
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save terms'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
