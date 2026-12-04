'use client';

import type { ReactNode } from 'react';
import { Button, cn } from '@/components/app/ui';
import { Receipt } from '@/components/icons';
import { money2, shortDate } from '@/lib/format';
import { downloadInvoicePdf } from '@/lib/invoicePdf';
import { invoiceCoverage, lateFeeCountLabel, lateFeeRuleText, type InvoiceView, type PaymentReport } from '@/lib/sharedInvoices';
import {
  ActivityTimeline,
  BalanceSummary,
  InvoiceSheet,
  Modal,
  ProofPreview,
  StatusBadge,
  longDate,
  stampLabel,
  type Audience,
} from './InvoiceUi';

/** One payment report (customer → HeyVacay), with its proof. */
export function ReportCard({
  companyId,
  report,
  audience,
  children,
}: {
  companyId: string;
  report: PaymentReport;
  audience: Audience;
  children?: ReactNode;
}) {
  const tone =
    report.status === 'pending'
      ? 'border-cyan-200 bg-cyan-50/60 dark:border-cyan-500/30 dark:bg-cyan-500/10'
      : report.status === 'rejected'
        ? 'border-red-200 bg-red-50'
        : 'border-slate-200 bg-slate-50';
  return (
    <div className={cn('min-w-0 rounded-xl border p-3', tone)}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-slate-800">
          {report.status === 'pending'
            ? audience === 'heyvacay'
              ? 'Customer reports payment sent'
              : 'You reported a payment'
            : report.status === 'rejected'
              ? 'Payment could not be matched'
              : 'Reported payment — confirmed'}
        </p>
        <p className="text-xs text-slate-400">{stampLabel(report.reportedAt)}</p>
      </div>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs [&_dd]:break-words">
        <div>
          <dt className="text-slate-400">Amount sent</dt>
          <dd className="font-semibold tabular-nums text-slate-800">{money2(report.amount)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Method · date sent</dt>
          <dd className="font-medium text-slate-700">
            {report.method} · {shortDate(report.sentDate)}
          </dd>
        </div>
        <div className="col-span-2">
          <dt className="text-slate-400">Memo / reference</dt>
          <dd className="break-all font-mono text-[13px] font-semibold text-slate-800">{report.memo}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-slate-400">Reported by</dt>
          <dd className="font-medium text-slate-700">
            {report.reportedBy}
            {report.reportedByEmail ? ` · ${report.reportedByEmail}` : ''}
          </dd>
        </div>
      </dl>
      {report.note && (
        <p className="mt-2 break-words rounded-lg bg-white/70 px-2.5 py-1.5 text-xs italic text-slate-600 dark:bg-white/5">
          “{report.note}”
        </p>
      )}
      {report.proof && (
        <div className="mt-2.5">
          <ProofPreview companyId={companyId} proof={report.proof} compact />
        </div>
      )}
      {report.status === 'rejected' && report.reviewNote && (
        <p className="mt-2 text-xs text-red-700">
          <span className="font-semibold">{report.reviewedBy}:</span> {report.reviewNote}
        </p>
      )}
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

/**
 * Full invoice view for either side: the paper-style document, the balance,
 * payment reports + proof, receipts, and the audit trail. Side-specific actions
 * go in `actions` (footer) and `reportActions` (on a pending report).
 */
export function InvoiceDetailModal({
  companyId,
  view,
  audience,
  onClose,
  actions,
  reportActions,
  banner,
}: {
  companyId: string;
  view: InvoiceView;
  audience: Audience;
  onClose: () => void;
  actions?: ReactNode;
  reportActions?: ReactNode;
  banner?: ReactNode;
}) {
  const inv = view.inv;
  const reports = [...(inv.reports ?? [])].reverse();
  const receipts = [...(inv.payments ?? [])].reverse();

  return (
    <Modal
      onClose={onClose}
      size="xl"
      icon={<Receipt className="h-5 w-5" />}
      tone={view.overdue ? 'red' : view.status === 'paid' ? 'green' : 'brand'}
      title={
        <span className="flex flex-wrap items-center gap-2">
          {inv.number} <StatusBadge v={view} audience={audience} />
        </span>
      }
      subtitle={`${invoiceCoverage(inv)} · issued ${shortDate(inv.issued)} · due ${shortDate(inv.due)}`}
      footer={
        <>
          <Button variant="outline" onClick={() => downloadInvoicePdf(inv)}>
            Download PDF
          </Button>
          {actions}
        </>
      }
    >
      {banner}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <InvoiceSheet v={view} />
        <aside className="space-y-4">
          {view.overdue && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <p className="font-semibold">
                {view.daysOverdue} day{view.daysOverdue === 1 ? '' : 's'} overdue
              </p>
              <p className="text-xs">
                {view.lateFee > 0
                  ? `Late fee so far ${money2(view.lateFee)} (${lateFeeCountLabel(view)}).`
                  : `${lateFeeRuleText(view.terms)}.`}{' '}
                Was due {shortDate(inv.due)}.
              </p>
            </div>
          )}
          {inv.voided && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="font-semibold text-slate-700">Deleted · {inv.voided.reason}</p>
              <p className="mt-0.5 text-xs text-slate-500">{inv.voided.detail}</p>
              <p className="mt-1 text-[11px] text-slate-400">
                {inv.voided.by} · {stampLabel(inv.voided.at)}
              </p>
            </div>
          )}
          <BalanceSummary v={view} />

          {reports.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Payment reports</h3>
              <div className="space-y-2">
                {reports.map((r) => (
                  <ReportCard key={r.id} companyId={companyId} report={r} audience={audience}>
                    {r.status === 'pending' ? reportActions : null}
                  </ReportCard>
                ))}
              </div>
            </section>
          )}

          {receipts.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                {audience === 'customer' ? 'Receipts' : 'Payments received'}
              </h3>
              <div className="space-y-2">
                {receipts.map((p) => (
                  <div key={p.id} className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold text-emerald-700">{money2(p.amount)} received</p>
                      <p className="text-xs text-emerald-700/80">{longDate(p.receivedAt)}</p>
                    </div>
                    {(p.method || p.memo) && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        {[p.method, p.memo ? `memo “${p.memo}”` : ''].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    {p.comments && <p className="mt-1 text-xs text-slate-600">{p.comments}</p>}
                    <p className="mt-1 text-[11px] text-slate-400">
                      Confirmed by {p.confirmedBy} · {stampLabel(p.confirmedAt)}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Activity</h3>
            <ActivityTimeline inv={inv} />
          </section>
        </aside>
      </div>
    </Modal>
  );
}
