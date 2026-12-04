'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button, Card, PageHeader, cn } from '@/components/app/ui';
import { Check, Receipt, Shield } from '@/components/icons';
import { money2, shortDate } from '@/lib/format';
import { downloadInvoicePdf } from '@/lib/invoicePdf';
import { REMIT, TAX_NOTE, invoiceCoverage, lateFeeSentence, type InvoiceView } from '@/lib/sharedInvoices';
import { useEnterpriseInvoices } from '@/components/invoices/useEnterpriseInvoices';
import { StatusBadge, longDate } from '@/components/invoices/InvoiceUi';
import { InvoiceDetailModal } from '@/components/invoices/InvoiceDetailModal';
import { ReportPaymentModal } from '@/components/invoices/ReportPaymentModal';

type Filter = 'all' | 'due' | 'paid';

export default function InvoicesPage() {
  const { companyId, views, ready, error, net30, canPay, viewingAs, user } = useEnterpriseInvoices();
  const [filter, setFilter] = useState<Filter>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [payId, setPayId] = useState<string | null>(null);
  const [deepLink, setDeepLink] = useState<{ pay?: string; invoice?: string } | null>(null);

  // Deep links from the overdue pop-up: /app/invoices?pay=<id> or ?invoice=<id>.
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const pay = q.get('pay') || undefined;
      const invoice = q.get('invoice') || undefined;
      if (pay || invoice) setDeepLink({ pay, invoice });
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    if (!deepLink || !ready) return;
    if (deepLink.pay && views.some((v) => v.inv.id === deepLink.pay)) {
      const v = views.find((x) => x.inv.id === deepLink.pay)!;
      if (canPay && v.status !== 'paid' && v.status !== 'reported') setPayId(deepLink.pay);
      else setDetailId(deepLink.pay);
    } else if (deepLink.invoice && views.some((v) => v.inv.id === deepLink.invoice)) {
      setDetailId(deepLink.invoice);
    }
    setDeepLink(null);
    try {
      window.history.replaceState(null, '', '/app/invoices');
    } catch {
      /* ignore */
    }
  }, [deepLink, ready, views, canPay]);

  const stats = useMemo(() => {
    let outstanding = 0;
    let overdue = 0;
    let overdueCount = 0;
    let reported = 0;
    let reportedCount = 0;
    let paid = 0;
    for (const v of views) {
      if (v.status === 'draft') continue;
      paid += v.paid;
      if (v.status === 'paid') continue;
      if (v.status === 'reported') {
        reported += v.pendingReport?.amount ?? v.balance;
        reportedCount += 1;
        continue;
      }
      outstanding += Math.max(0, v.balance);
      if (v.overdue) {
        overdue += Math.max(0, v.balance);
        overdueCount += 1;
      }
    }
    return { outstanding, overdue, overdueCount, reported, reportedCount, paid };
  }, [views]);

  const shown = views.filter((v) =>
    filter === 'all' ? true : filter === 'paid' ? v.status === 'paid' : v.status !== 'paid'
  );
  const overdueList = views.filter((v) => v.overdue);
  const rejected = views.filter((v) => v.rejectedReport && !v.pendingReport && v.status !== 'paid');
  const detail = views.find((v) => v.inv.id === detailId) ?? null;
  const paying = views.find((v) => v.inv.id === payId) ?? null;

  if (!net30 && ready && views.length === 0) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Invoice Center" subtitle="Invoiced (Net 30) billing." />
        <Card>
          <p className="text-sm text-slate-500">
            Your Invoice Center opens once Net 30 is approved — or as soon as HeyVacay issues you an
            invoice. Finish your KYC on the{' '}
            <Link href="/app/billing" className="font-medium text-brand-dark hover:underline">
              Billing &amp; payments
            </Link>{' '}
            page.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Invoice Center"
        subtitle="Every invoice from HeyVacay, itemized by booking. Download a PDF, pay by bank transfer, and tell us when it's sent."
      />

      {overdueList.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-red-600 text-sm font-bold text-white">
              !
            </span>
            <div>
              <p className="font-semibold text-red-700">
                {overdueList.length} overdue invoice{overdueList.length === 1 ? '' : 's'} ·{' '}
                {money2(stats.overdue)} past due
              </p>
              <p className="text-sm text-red-700/80 dark:text-red-300/90">
                {lateFeeSentence(overdueList[0]?.terms)}
                {net30 &&
                  ' At 3 weeks, invoiced bookings switch to card-only; at 4 weeks new bookings pause until the balance clears.'}
              </p>
            </div>
          </div>
          {canPay && overdueList.length === 1 && (
            <Button className="shrink-0" onClick={() => setPayId(overdueList[0].inv.id)}>
              <Check className="h-4 w-4" /> I&apos;ve paid it
            </Button>
          )}
        </div>
      )}

      {rejected.map((v) => (
        <div key={v.inv.id} className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p className="font-semibold">
            We couldn&apos;t match your payment for {v.inv.number}.
          </p>
          <p className="mt-0.5">
            {v.rejectedReport?.reviewedBy}: “{v.rejectedReport?.reviewNote}”
          </p>
          {canPay && (
            <button
              onClick={() => setPayId(v.inv.id)}
              className="mt-2 text-sm font-semibold text-red-700 underline underline-offset-2"
            >
              Report the payment again
            </button>
          )}
        </div>
      ))}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Balance due" value={money2(stats.outstanding)} sub="Open invoices, incl. late fees" />
        <Stat
          label="Overdue"
          value={money2(stats.overdue)}
          sub={stats.overdueCount ? `${stats.overdueCount} invoice${stats.overdueCount === 1 ? '' : 's'} past due` : 'Nothing past due'}
          danger={stats.overdue > 0}
        />
        <Stat
          label="Awaiting confirmation"
          value={money2(stats.reported)}
          sub={stats.reportedCount ? `${stats.reportedCount} payment${stats.reportedCount === 1 ? '' : 's'} reported` : 'No pending reports'}
          info={stats.reportedCount > 0}
        />
        <Stat label="Paid to date" value={money2(stats.paid)} sub="Confirmed by HeyVacay" />
      </div>

      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 sm:px-6">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            <Receipt className="h-5 w-5 text-brand-dark" /> Invoices
          </h2>
          <div className="flex rounded-lg border border-slate-200 p-0.5 text-xs font-semibold">
            {(
              [
                ['all', 'All'],
                ['due', 'Open'],
                ['paid', 'Paid'],
              ] as [Filter, string][]
            ).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setFilter(k)}
                className={cn(
                  'rounded-md px-3 py-1.5 transition-colors',
                  filter === k ? 'bg-brand text-navy-deep' : 'text-slate-500 hover:text-slate-700'
                )}
              >
                {l}
              </button>
            ))}
          </div>
        </div>

        {!ready && views.length === 0 ? (
          <div className="space-y-2 p-6">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-slate-100" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-slate-500">
            {filter === 'paid' ? 'No paid invoices yet.' : 'Nothing due right now. 🎉'}
          </p>
        ) : (
          <ul>
            {shown.map((v) => (
              <InvoiceRow
                key={v.inv.id}
                v={v}
                canPay={canPay}
                onOpen={() => setDetailId(v.inv.id)}
                onPay={() => setPayId(v.inv.id)}
              />
            ))}
          </ul>
        )}
        {error && (
          <p className="border-t border-slate-100 px-6 py-2 text-xs text-amber-600">
            Showing the last saved copy — reconnecting to HeyVacay…
          </p>
        )}
      </Card>

      {!canPay && (
        <p className="text-center text-xs text-slate-400">
          {viewingAs
            ? 'Viewing as the account manager — payments are confirmed from Nova.'
            : 'Only the account owner, super admins and Finance can report payments.'}
        </p>
      )}

      <Card>
        <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-slate-900">
          <Shield className="h-5 w-5 text-brand-dark" /> How to pay
        </h2>
        <div className="grid gap-5 text-sm sm:grid-cols-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">ACH (direct deposit) — the only method we accept</p>
            <dl className="mt-1.5 space-y-0.5 text-slate-600">
              <Row k="Beneficiary" v={REMIT.entity} />
              <Row k="Bank" v={REMIT.bankName} />
              <Row k="Routing (ABA)" v={REMIT.routing} />
              <Row k="Account" v={REMIT.account} />
            </dl>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Memo</p>
            <p className="mt-1.5 text-slate-600">
              Put the invoice number (e.g. <span className="font-mono font-semibold text-slate-800">{views[0]?.inv.number ?? 'HV-202611'}</span>)
              in the memo, then click <span className="font-semibold">I&apos;ve paid</span> and attach your
              confirmation so we can match it the same day.
            </p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Remit to</p>
            <p className="mt-1.5 text-slate-600">
              {REMIT.entity}
              <br />
              {REMIT.addressLines[0]}, {REMIT.addressLines[1]}
              <br />
              {REMIT.phone} · {REMIT.email}
            </p>
          </div>
        </div>
        <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-400">
          {TAX_NOTE} — hotel prices include all taxes and fees, so each invoice total is the sum of its
          bookings. HeyVacay adds no tax.
        </p>
      </Card>

      {detail && (
        <InvoiceDetailModal
          companyId={companyId}
          view={detail}
          audience="customer"
          onClose={() => setDetailId(null)}
          actions={
            canPay && detail.status !== 'paid' && detail.status !== 'reported' && detail.status !== 'draft' ? (
              <Button
                onClick={() => {
                  setDetailId(null);
                  setPayId(detail.inv.id);
                }}
              >
                <Check className="h-4 w-4" /> I&apos;ve paid
              </Button>
            ) : null
          }
        />
      )}
      {paying && (
        <ReportPaymentModal companyId={companyId} view={paying} user={user} onClose={() => setPayId(null)} />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  danger,
  info,
}: {
  label: string;
  value: string;
  sub: string;
  danger?: boolean;
  info?: boolean;
}) {
  return (
    <Card
      className={cn(
        danger && 'border-red-200 bg-red-50 ring-1 ring-red-200',
        info && 'ring-1 ring-cyan-200 dark:ring-cyan-500/30'
      )}
    >
      <p className={cn('text-xs font-semibold uppercase tracking-wide', danger ? 'text-red-600' : 'text-slate-400')}>
        {label}
      </p>
      <p
        className={cn(
          'mt-2 font-display text-2xl font-extrabold tabular-nums',
          danger ? 'text-red-600' : info ? 'text-cyan-700 dark:text-cyan-300' : 'text-slate-900'
        )}
      >
        {value}
      </p>
      <p className={cn('mt-1 text-sm', danger ? 'text-red-600' : 'text-slate-500')}>{sub}</p>
    </Card>
  );
}

function InvoiceRow({
  v,
  canPay,
  onOpen,
  onPay,
}: {
  v: InvoiceView;
  canPay: boolean;
  onOpen: () => void;
  onPay: () => void;
}) {
  const inv = v.inv;
  const payable = canPay && (v.status === 'open' || v.status === 'overdue' || v.status === 'partial');
  return (
    <li
      className={cn(
        'relative flex flex-col gap-3 border-b border-slate-100 px-5 py-4 transition-colors last:border-b-0 sm:flex-row sm:items-center sm:px-6',
        v.overdue ? 'bg-red-50/70 hover:bg-red-50 dark:bg-red-500/10' : 'hover:bg-slate-50'
      )}
    >
      {v.overdue && <span className="absolute inset-y-0 left-0 w-1 bg-red-500" />}
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('font-display font-bold', v.overdue ? 'text-red-700' : 'text-slate-900')}>
            {inv.number}
          </span>
          <StatusBadge v={v} audience="customer" />
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          {invoiceCoverage(inv)} · {inv.lines.length} item{inv.lines.length === 1 ? '' : 's'} · issued{' '}
          {shortDate(inv.issued)} ·{' '}
          <span className={cn(v.overdue && 'font-semibold text-red-600')}>
            {v.status === 'paid'
              ? `paid ${v.lastReceipt ? shortDate(v.lastReceipt.receivedAt.slice(0, 10)) : ''}`
              : v.overdue
                ? `${v.daysOverdue} day${v.daysOverdue === 1 ? '' : 's'} overdue (due ${shortDate(inv.due)})`
                : v.status === 'draft'
                  ? `issues ${shortDate(inv.issued)}`
                  : `due ${shortDate(inv.due)}`}
          </span>
        </p>
        {v.pendingReport && (
          <p className="mt-1 text-xs text-cyan-700 dark:text-cyan-300">
            You reported {money2(v.pendingReport.amount)} sent {shortDate(v.pendingReport.sentDate)} · memo “
            {v.pendingReport.memo}” — HeyVacay is confirming.
          </p>
        )}
        {v.status === 'paid' && v.lastReceipt && (
          <p className="mt-1 text-xs text-emerald-700">
            Receipt: {money2(v.paid)} received {longDate(v.lastReceipt.receivedAt)} · confirmed by HeyVacay
          </p>
        )}
      </button>

      <div className="flex items-center justify-between gap-4 sm:justify-end">
        <div className="text-right">
          <p
            className={cn(
              'font-display text-lg font-bold tabular-nums',
              v.overdue ? 'text-red-600' : v.status === 'paid' ? 'text-slate-400' : 'text-slate-900'
            )}
          >
            {money2(v.status === 'paid' ? v.paid : Math.max(0, v.balance))}
          </p>
          <p className="text-[11px] text-slate-400">
            {v.lateFee > 0 ? (
              <span className="text-red-600">incl. {money2(v.lateFee)} late fee</span>
            ) : v.paid > 0 && v.status !== 'paid' ? (
              `${money2(v.paid)} received`
            ) : v.status === 'paid' ? (
              'paid'
            ) : (
              'balance'
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={() => downloadInvoicePdf(inv)}>
            PDF
          </Button>
          {payable ? (
            <Button size="sm" variant={v.overdue ? 'danger' : 'primary'} onClick={onPay}>
              I&apos;ve paid
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={onOpen}>
              View
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-slate-400">{k}</dt>
      <dd className="font-medium text-slate-700">{v}</dd>
    </div>
  );
}

