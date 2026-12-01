'use client';

import { MoneyInput } from '@/components/app/MoneyInput';
import { useState } from 'react';
import { Button, Field, Input, cn } from '@/components/app/ui';
import { Check } from '@/components/icons';
import { money2, todayISO, uid } from '@/lib/format';
import { runInvoiceOp } from '@/lib/invoiceSync';
import { round2, type InvoiceView } from '@/lib/sharedInvoices';
import { BalanceSummary, FormError, Modal, TextArea } from '@/components/invoices/InvoiceUi';
import { ReportCard } from '@/components/invoices/InvoiceDetailModal';

function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Nova: record money HeyVacay actually received. Requires the date + time the
 * funds arrived, the exact amount, and a comment. Handles partial payments
 * (balance stays open) and overpayments (held as credit). The customer's
 * Invoice Center flips to Paid — with these receipt details — within seconds.
 */
export function ConfirmPaymentModal({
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
  const report = view.pendingReport;
  const [date, setDate] = useState(todayISO());
  const [time, setTime] = useState(nowHHMM());
  const [amount, setAmount] = useState(String(round2(report?.amount ?? Math.max(0, view.balance))));
  const [comments, setComments] = useState('');
  const [waive, setWaive] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const amt = Number(amount) || 0;
  const due = round2(view.balance - (waive ? view.lateFee : 0));
  const after = round2(due - amt);
  const differsFromReport = report && Math.abs(report.amount - amt) > 0.005;
  const ready = !!date && !!time && amt > 0 && comments.trim().length > 0;

  const submit = async () => {
    if (!date || !time) return setError('Enter the date and time the payment arrived.');
    if (`${date}T${time}` > `${todayISO()}T23:59`) return setError("The received date can't be in the future.");
    if (!(amt > 0)) return setError('Enter the exact amount received.');
    if (!comments.trim()) return setError('Add a comment for the record (e.g. where it was matched).');
    setSaving(true);
    setError('');
    const res = await runInvoiceOp(
      companyId,
      view.inv.id,
      {
        type: 'confirm_payment',
        reportId: report?.id,
        waiveLateFee: waive || undefined,
        receipt: {
          id: uid('pay'),
          receivedAt: `${date}T${time}`,
          amount: round2(amt),
          comments: comments.trim(),
          confirmedBy: rep,
          confirmedAt: new Date().toISOString(),
          reportId: report?.id,
          method: report?.method,
          memo: report?.memo,
        },
      },
      { name: rep, side: 'heyvacay' }
    );
    setSaving(false);
    if (!res.ok) return setError(res.error);
    onClose();
  };

  return (
    <Modal
      onClose={onClose}
      size="lg"
      tone="green"
      icon={<Check className="h-5 w-5" />}
      title={`Confirm payment · ${view.inv.number}`}
      subtitle={`${view.inv.billTo?.name ?? ''} · balance ${money2(Math.max(0, view.balance))}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready || saving}>
            <Check className="h-4 w-4" /> {saving ? 'Saving…' : after > 0.005 ? 'Record partial payment' : 'Confirm payment'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="space-y-4">
          {report ? (
            <ReportCard companyId={companyId} report={report} audience="heyvacay" />
          ) : (
            <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-500">
              No payment report from the customer — recording a payment received directly (e.g.
              an ACH deposit that arrived without a heads-up).
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <Field label="Date received">
              <Input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Time received">
              <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Exact amount received (USD)">
                <MoneyInput
                  decimals
                  value={amount === '' ? '' : Number(amount)}
                  onValueChange={(n) => setAmount(n === undefined ? '' : String(n))}
                />
              </Field>
            </div>
          </div>
          {differsFromReport && (
            <p className="-mt-2 text-xs text-amber-600">
              Differs from the customer&apos;s reported {money2(report!.amount)} by{' '}
              {money2(Math.abs(report!.amount - amt))}.
            </p>
          )}
          <Field label="Comments">
            <TextArea
              rows={3}
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              placeholder="e.g. ACH matched in Chase at 2:14 PM, memo correct. Bank fee of $15 deducted by sender."
            />
          </Field>
          {view.lateFee > 0 && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm">
              <input
                type="checkbox"
                checked={waive}
                onChange={(e) => setWaive(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#10c3d4]"
              />
              <span>
                <span className="font-medium text-slate-800">Waive the {money2(view.lateFee)} late fee</span>
                <span className="block text-xs text-slate-500">
                  E.g. the customer arranged payment in advance. Logged in the invoice history.
                </span>
              </span>
            </label>
          )}
          <FormError>{error}</FormError>
        </div>
        <aside className="space-y-3">
          <BalanceSummary v={view} />
          <div
            className={cn(
              'rounded-xl border p-3 text-sm',
              amt <= 0
                ? 'border-slate-200 bg-slate-50 text-slate-500'
                : after > 0.005
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : after < -0.005
                    ? 'border-cyan-200 bg-cyan-50 text-cyan-800 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-200'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700'
            )}
          >
            <p className="text-xs font-semibold uppercase tracking-wide opacity-80">After this payment</p>
            <p className="mt-1 font-display text-xl font-extrabold tabular-nums">
              {amt <= 0 ? '—' : after > 0.005 ? money2(after) : after < -0.005 ? `+${money2(-after)}` : 'Paid in full'}
            </p>
            <p className="text-xs">
              {amt <= 0
                ? 'Enter the amount received.'
                : after > 0.005
                  ? 'Partial payment — this balance stays open (and overdue if past due).'
                  : after < -0.005
                    ? 'Overpayment — recorded as a credit on this invoice.'
                    : 'The invoice will be marked Paid for the customer.'}
            </p>
          </div>
        </aside>
      </div>
    </Modal>
  );
}

/** Nova: the reported payment can't be found — tell the customer why. */
export function RejectReportModal({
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
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const report = view.pendingReport;
  if (!report) return null;
  const submit = async () => {
    if (!note.trim()) return setError('Tell the customer what to check.');
    setSaving(true);
    const res = await runInvoiceOp(
      companyId,
      view.inv.id,
      { type: 'reject_report', reportId: report.id, note: note.trim() },
      { name: rep, side: 'heyvacay' }
    );
    setSaving(false);
    if (!res.ok) return setError(res.error);
    onClose();
  };
  return (
    <Modal
      onClose={onClose}
      size="sm"
      tone="red"
      title="Payment not found"
      subtitle={`${view.inv.number} · reported ${money2(report.amount)} via ${report.method}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={submit} disabled={!note.trim() || saving}>
            Send to customer
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        The invoice goes back to unpaid and the customer sees this note in their Invoice Center, so
        they can check with their bank and report it again.
      </p>
      <TextArea
        rows={3}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="e.g. No ACH deposit with memo INV-0003 has arrived as of today — can you send the trace number?"
      />
      <FormError>{error}</FormError>
    </Modal>
  );
}
