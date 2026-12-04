'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useCrm } from '@/lib/crmStore';
import { isCrmAdmin } from '@/lib/crm';
import { Button, Card, cn } from '@/components/app/ui';
import { Receipt } from '@/components/icons';
import { money2, shortDate } from '@/lib/format';
import { downloadInvoicePdf } from '@/lib/invoicePdf';
import { useCompanyInvoices, usePeriodInvoiceSync, runInvoiceOp } from '@/lib/invoiceSync';
import { migrateLegacyManualInvoices } from '@/lib/manualInvoices';
import {
  invoiceCoverage,
  sortInvoices,
  viewInvoice,
  type InvoiceBillTo,
  type InvoiceView,
} from '@/lib/sharedInvoices';
import type { AppState } from '@/lib/types';
import { ProofPreview, StatusBadge, stampLabel } from '@/components/invoices/InvoiceUi';
import { InvoiceDetailModal } from '@/components/invoices/InvoiceDetailModal';
import { ConfirmPaymentModal, RejectReportModal } from './ConfirmPaymentModal';
import { DeleteInvoiceModal } from './DeleteInvoiceModal';
import { InvoiceComposer } from './InvoiceComposer';
import { InvoiceTermsCard } from './InvoiceTermsCard';

const migrated = new Set<string>();

type Dialog =
  | { kind: 'detail'; id: string }
  | { kind: 'confirm'; id: string }
  | { kind: 'reject'; id: string }
  | { kind: 'delete'; id: string }
  | { kind: 'compose' }
  | null;

/**
 * Nova's view of ONE company's shared invoices — the same records the customer
 * sees in their Invoice Center. Live (polls every few seconds + on focus), with
 * "customer reports payment sent" called out, payment confirmation, rejection,
 * soft delete with a required reason, restore, and custom invoices.
 */
export function NovaInvoicesPanel({
  companyId,
  companyName,
  billTo,
  accountState,
}: {
  companyId: string;
  companyName: string;
  billTo: InvoiceBillTo;
  accountState?: AppState | null;
}) {
  const { currentRep, viewerRole } = useCrm();
  const admin = isCrmAdmin(viewerRole);
  const { invoices, ready, error, terms } = useCompanyInvoices(companyId, { pollMs: 4000 });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const [flash, setFlash] = useState('');

  // Approved KYC — or invoices already being issued (Net 30 set up before the
  // in-app KYC flow existed) — means Net 30 is live (no "set up KYC" prompt).
  // Automatic monthly booking invoices still only run for an approved Net 30,
  // so an account invoiced by hand never gets duplicate period invoices.
  const kycApproved = accountState?.billing?.netKyc?.status === 'approved';
  const net30 = kycApproved || invoices.some((i) => !i.voided);
  const userName = useCallback(
    (id: string) => accountState?.users.find((u) => u.id === id)?.name ?? 'Traveler',
    [accountState]
  );
  usePeriodInvoiceSync({
    companyId,
    enabled: kycApproved,
    ready,
    invoices,
    bookings: accountState?.bookings,
    userName,
    billTo,
    terms,
  });

  useEffect(() => {
    if (!ready || migrated.has(companyId)) return;
    migrated.add(companyId);
    void migrateLegacyManualInvoices(companyId, invoices, billTo, currentRep);
  }, [ready, companyId, invoices, billTo, currentRep]);

  const views = useMemo(() => {
    const now = Date.now();
    return sortInvoices(invoices.map((i) => viewInvoice(i, now)));
  }, [invoices]);
  const active = views.filter((v) => v.status !== 'void');
  const deleted = views.filter((v) => v.status === 'void');
  const reported = active.filter((v) => v.status === 'reported');
  const find = (id: string) => views.find((v) => v.inv.id === id) ?? null;

  const say = (m: string) => {
    setFlash(m);
    setTimeout(() => setFlash(''), 3500);
  };

  const dv = dialog && 'id' in dialog ? find(dialog.id) : null;

  return (
    <Card pad={false} className="@container">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            <Receipt className="h-5 w-5 text-brand-dark" /> Invoices
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                error ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
              )}
              title="Shared with the customer's Invoice Center"
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', error ? 'bg-amber-500' : 'animate-pulse bg-emerald-500')} />
              {error ? 'Reconnecting' : 'Live with customer'}
            </span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Same records {companyName} sees in Enterprise → Invoices.{' '}
            {kycApproved
              ? 'Booking invoices are generated every 30 days.'
              : net30
                ? 'Invoices for this account are issued here in Nova.'
                : 'Booking invoices start once Net 30 is approved.'}
          </p>
        </div>
        <Button size="sm" onClick={() => setDialog({ kind: 'compose' })}>
          + New invoice
        </Button>
      </div>

      <InvoiceTermsCard companyId={companyId} terms={terms} rep={currentRep} canEdit={admin} />

      {flash && (
        <p className="border-b border-emerald-100 bg-emerald-50 px-5 py-2 text-sm font-medium text-emerald-700">{flash}</p>
      )}

      {reported.length > 0 && (
        <div className="space-y-2 border-b border-cyan-100 bg-cyan-50/60 px-5 py-4 dark:border-cyan-500/20 dark:bg-cyan-500/10">
          <p className="flex items-center gap-2 text-sm font-bold text-cyan-800 dark:text-cyan-200">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-500" />
            Customer reports payment sent — {reported.length} awaiting confirmation
          </p>
          {reported.map((v) => {
            const r = v.pendingReport!;
            return (
              <div
                key={v.inv.id}
                className="rounded-xl border border-cyan-200 bg-white p-3 dark:border-cyan-500/30"
              >
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-[14rem] flex-1 text-sm">
                    <p className="font-semibold text-slate-800">
                      {v.inv.number} · {money2(r.amount)} by {r.method}
                      <span className="font-normal text-slate-500"> · sent {shortDate(r.sentDate)}</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      Memo <span className="font-mono font-semibold text-slate-700">“{r.memo}”</span> · reported by{' '}
                      {r.reportedBy} · {stampLabel(r.reportedAt)}
                      {Math.abs(r.amount - v.balance) > 0.005 && (
                        <span className="text-amber-600"> · balance is {money2(v.balance)}</span>
                      )}
                    </p>
                    {r.note && <p className="mt-0.5 text-xs italic text-slate-500">“{r.note}”</p>}
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'reject', id: v.inv.id })} disabled={!admin}>
                      Not found
                    </Button>
                    <Button size="sm" onClick={() => setDialog({ kind: 'confirm', id: v.inv.id })} disabled={!admin}>
                      Confirm payment
                    </Button>
                  </div>
                </div>
                {r.proof && (
                  <div className="mt-2.5 max-w-md">
                    <ProofPreview companyId={companyId} proof={r.proof} compact />
                  </div>
                )}
              </div>
            );
          })}
          {!admin && <p className="text-xs text-cyan-800/70 dark:text-cyan-200/70">Only Nova admins can confirm payments.</p>}
        </div>
      )}

      {!ready && invoices.length === 0 ? (
        <div className="space-y-2 p-5">
          {[0, 1].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded-lg bg-slate-100" />
          ))}
        </div>
      ) : active.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-slate-500">
          No invoices yet. Create a custom invoice any time — booking invoices appear automatically once
          Net 30 is live.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-400">
                <th className="py-2 pl-5 pr-2 font-semibold">Invoice</th>
                <th className="px-2 py-2 font-semibold">Due</th>
                <th className="px-2 py-2 text-right font-semibold">Balance</th>
                <th className="px-2 py-2 font-semibold">Status</th>
                <th className="py-2 pl-2 pr-5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {active.map((v) => (
                <Row
                  key={v.inv.id}
                  v={v}
                  admin={admin}
                  onView={() => setDialog({ kind: 'detail', id: v.inv.id })}
                  onConfirm={() => setDialog({ kind: 'confirm', id: v.inv.id })}
                  onDelete={() => setDialog({ kind: 'delete', id: v.inv.id })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {deleted.length > 0 && (
        <div className="border-t border-slate-200 px-5 py-3">
          <button
            onClick={() => setShowDeleted((s) => !s)}
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700"
          >
            <span className={cn('transition-transform', showDeleted && 'rotate-90')}>▸</span>
            Deleted invoices ({deleted.length}) · audit trail
          </button>
          {showDeleted && (
            <ul className="mt-3 space-y-2">
              {deleted.map((v) => (
                <li
                  key={v.inv.id}
                  className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-semibold text-slate-700">
                      <span className="line-through decoration-slate-400">{v.inv.number}</span>
                      <span className="font-normal text-slate-400"> · {money2(v.inv.total)} · {invoiceCoverage(v.inv)}</span>
                    </p>
                    <p className="text-xs text-slate-600">
                      <span className="font-semibold">{v.inv.voided?.reason}</span> — {v.inv.voided?.detail}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Deleted by {v.inv.voided?.by} · {stampLabel(v.inv.voided?.at)}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'detail', id: v.inv.id })}>
                      View
                    </Button>
                    {admin && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          const res = await runInvoiceOp(
                            companyId,
                            v.inv.id,
                            { type: 'restore', note: 'Restored from Nova' },
                            { name: currentRep, side: 'heyvacay' }
                          );
                          if (res.ok) say(`${v.inv.number} restored — it's back in the customer's Invoice Center.`);
                        }}
                      >
                        Restore
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {dialog?.kind === 'detail' && dv && (
        <InvoiceDetailModal
          companyId={companyId}
          view={dv}
          audience="heyvacay"
          onClose={() => setDialog(null)}
          reportActions={
            admin ? (
              <>
                <Button size="sm" onClick={() => setDialog({ kind: 'confirm', id: dv.inv.id })}>
                  Confirm payment
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'reject', id: dv.inv.id })}>
                  Not found
                </Button>
              </>
            ) : null
          }
          actions={
            admin && dv.status !== 'void' ? (
              <>
                <Button variant="danger" onClick={() => setDialog({ kind: 'delete', id: dv.inv.id })}>
                  Delete…
                </Button>
                {dv.status !== 'paid' && (
                  <Button onClick={() => setDialog({ kind: 'confirm', id: dv.inv.id })}>Record payment</Button>
                )}
              </>
            ) : null
          }
        />
      )}
      {dialog?.kind === 'confirm' && dv && (
        <ConfirmPaymentModal
          companyId={companyId}
          view={dv}
          rep={currentRep}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'reject' && dv && (
        <RejectReportModal companyId={companyId} view={dv} rep={currentRep} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'delete' && dv && (
        <DeleteInvoiceModal
          companyId={companyId}
          view={dv}
          rep={currentRep}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'compose' && (
        <InvoiceComposer
          companyId={companyId}
          companyName={companyName}
          billTo={billTo}
          existing={invoices}
          createdBy={currentRep}
          dueDays={terms?.dueDays}
          onClose={() => setDialog(null)}
          onCreated={(inv) => {
            setDialog({ kind: 'detail', id: inv.id });
            say(`${inv.number} created — it's now in ${companyName}'s Invoice Center.`);
          }}
        />
      )}
    </Card>
  );
}

function Row({
  v,
  admin,
  onView,
  onConfirm,
  onDelete,
}: {
  v: InvoiceView;
  admin: boolean;
  onView: () => void;
  onConfirm: () => void;
  onDelete: () => void;
}) {
  const inv = v.inv;
  return (
    <tr
      className={cn(
        'border-b border-slate-100 align-middle transition-colors',
        v.overdue ? 'bg-red-50/70 hover:bg-red-50 dark:bg-red-500/10' : 'hover:bg-slate-50'
      )}
    >
      <td className={cn('py-2.5 pl-5 pr-2', v.overdue && 'border-l-4 border-l-red-500 pl-4')}>
        <button onClick={onView} className="group text-left" title="Open invoice">
          <span className={cn('whitespace-nowrap font-semibold group-hover:underline', v.overdue ? 'text-red-700' : 'text-slate-800')}>{inv.number}</span>
          <span className="block whitespace-nowrap text-[11px] text-slate-400">
            {invoiceCoverage(inv)} · {inv.lines.length} item{inv.lines.length === 1 ? '' : 's'}
          </span>
        </button>
      </td>
      <td className={cn('whitespace-nowrap px-2 py-2.5', v.overdue ? 'font-semibold text-red-600' : 'text-slate-600')}>
        {shortDate(inv.due)}
        {v.overdue ? (
          <span className="block text-[11px] font-medium">{v.daysOverdue}d overdue</span>
        ) : (
          <span className="hidden text-[11px] text-slate-400 @3xl:block">issued {shortDate(inv.issued)}</span>
        )}
      </td>
      <td
        className={cn(
          'px-2 py-2.5 text-right tabular-nums',
          v.overdue ? 'text-red-600' : v.status === 'paid' ? 'text-emerald-600' : 'text-slate-800'
        )}
      >
        <span className="whitespace-nowrap font-semibold">
          {v.status === 'paid'
            ? v.balance < -0.005
              ? `+${money2(-v.balance)} credit`
              : 'Paid'
            : money2(Math.max(0, v.balance))}
        </span>
        <span className="block whitespace-nowrap text-[11px] font-normal text-slate-400">of {money2(v.amountDue)}</span>
        {v.lateFee > 0 && (
          <span className="block whitespace-nowrap text-[11px] font-normal text-red-600">incl. {money2(v.lateFee)} late fee</span>
        )}
        {v.paid > 0 && v.status !== 'paid' && (
          <span className="block whitespace-nowrap text-[11px] font-normal text-emerald-600">{money2(v.paid)} received</span>
        )}
      </td>
      <td className="whitespace-nowrap px-2 py-2.5">
        <StatusBadge v={v} audience="heyvacay" short />
      </td>
      <td className="py-2.5 pl-2 pr-5">
        <div className="flex justify-end gap-1 whitespace-nowrap">
          <Button size="sm" variant="ghost" onClick={() => downloadInvoicePdf(inv)} className="hidden @3xl:inline-flex">
            PDF
          </Button>
          {v.status !== 'paid' && v.status !== 'draft' && (
            <Button size="sm" variant="outline" onClick={onConfirm} disabled={!admin}>
              {v.status === 'reported' ? 'Confirm' : 'Mark paid'}
            </Button>
          )}
          <button
            onClick={onDelete}
            disabled={!admin}
            className="grid h-8 w-8 place-items-center rounded-lg text-slate-300 hover:bg-red-50 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
            title={admin ? 'Delete invoice' : 'Only Nova admins can delete invoices'}
            aria-label="Delete invoice"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <path d="M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </td>
    </tr>
  );
}
