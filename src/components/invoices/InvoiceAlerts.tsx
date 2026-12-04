'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStore } from '@/lib/store';
import { useCompanyInvoices } from '@/lib/invoiceSync';
import { lateFeeCountLabel, lateFeeSentence, viewInvoice } from '@/lib/sharedInvoices';
import { Button } from '@/components/app/ui';
import { money2, shortDate } from '@/lib/format';
import { useEnterpriseInvoices } from './useEnterpriseInvoices';
import { Modal } from './InvoiceUi';
import { ReportPaymentModal } from './ReportPaymentModal';

const seenKey = (companyId: string, userId: string) => `hv_inv_overdue_seen_${companyId}_${userId}`;

/**
 * Mounted once in the Enterprise shell. Keeps the company's booking invoices
 * materialized and — for admins with paying power (owner / super admin /
 * Finance / per-person full access) — pops up a list of OVERDUE invoices the
 * moment they open the account. "Remind me later" hides it for this browser
 * session only; it comes back next session while anything is still overdue.
 */
export function InvoiceAlerts({ suppressed }: { suppressed?: boolean }) {
  const { state, activeUser, role } = useStore();
  const { companyId, views, canPay, user, net30 } = useEnterpriseInvoices({
    pollMs: 20000,
    enabled: role === 'admin',
  });
  const router = useRouter();
  const [dismissed, setDismissed] = useState(true);
  const [payId, setPayId] = useState<string | null>(null);

  useEffect(() => {
    try {
      setDismissed(sessionStorage.getItem(seenKey(companyId, activeUser.id)) === '1');
    } catch {
      setDismissed(false);
    }
  }, [companyId, activeUser.id]);

  const overdue = useMemo(() => views.filter((v) => v.overdue), [views]);
  const total = overdue.reduce((s, v) => s + Math.max(0, v.balance), 0);
  const fees = overdue.reduce((s, v) => s + v.lateFee, 0);
  const worst = overdue.reduce((m, v) => Math.max(m, v.weeksLate), 0);
  // Late fees follow the company's contract terms (attached by the server).
  const feeLine = lateFeeSentence(overdue[0]?.terms ?? views[0]?.terms);

  const setupOpen =
    role === 'admin' && !!state.company.setup?.required && !state.company.setup?.completedAt;
  const blocked = suppressed || setupOpen || !activeUser.homeCity?.trim();

  const dismiss = () => {
    try {
      sessionStorage.setItem(seenKey(companyId, activeUser.id), '1');
    } catch {
      /* ignore */
    }
    setDismissed(true);
  };

  const paying = views.find((v) => v.inv.id === payId) ?? null;
  if (paying) {
    return (
      <ReportPaymentModal
        companyId={companyId}
        view={paying}
        user={user}
        onClose={() => setPayId(null)}
      />
    );
  }
  if (!canPay || blocked || dismissed || overdue.length === 0) return null;

  return (
    <Modal
      onClose={dismiss}
      size="lg"
      tone="red"
      icon={
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
          <path d="M12 8v5m0 3.5v.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      }
      title={
        <span className="text-red-700">
          {overdue.length === 1 ? 'You have an overdue invoice' : `You have ${overdue.length} overdue invoices`}
        </span>
      }
      subtitle={
        <>
          <span className="font-semibold text-red-600">{money2(total)}</span> past due
          {fees > 0 ? ` (incl. ${money2(fees)} in late fees)` : ''} for {state.company.name}.
        </>
      }
      footer={
        <>
          <Button variant="ghost" onClick={dismiss}>
            Remind me later
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              dismiss();
              router.push('/app/invoices');
            }}
          >
            Open Invoice Center
          </Button>
        </>
      }
    >
      <ul className="divide-y divide-red-100 overflow-hidden rounded-xl border border-red-200 dark:divide-red-500/20 dark:border-red-500/30">
        {overdue.map((v) => (
          <li
            key={v.inv.id}
            className="flex flex-col gap-3 bg-red-50/60 px-4 py-3 sm:flex-row sm:items-center dark:bg-red-500/10"
          >
            <div className="min-w-0 flex-1">
              <p className="font-display font-bold text-red-700">
                {v.inv.number}
                <span className="ml-2 rounded-full bg-red-600 px-2 py-0.5 align-middle text-[11px] font-bold text-white">
                  {v.daysOverdue} day{v.daysOverdue === 1 ? '' : 's'} overdue
                </span>
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Due {shortDate(v.inv.due)} ·{' '}
                {v.lateFee > 0 ? `late fee ${money2(v.lateFee)} (${lateFeeCountLabel(v)})` : 'no late fee'}
                {v.paid > 0 ? ` · ${money2(v.paid)} already received` : ''}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <p className="font-display text-lg font-extrabold tabular-nums text-red-600">
                {money2(Math.max(0, v.balance))}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  dismiss();
                  router.push(`/app/invoices?invoice=${encodeURIComponent(v.inv.id)}`);
                }}
              >
                Pay
              </Button>
              <Button size="sm" variant="danger" onClick={() => setPayId(v.inv.id)}>
                I&apos;ve paid
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm text-slate-600">
        {!net30
          ? feeLine
          : worst >= 4
            ? 'New bookings are paused until the balance is cleared.'
            : worst >= 3
              ? 'Invoiced (ACH) bookings are disabled — travelers need a card until this is cleared.'
              : `${feeLine} At 3 weeks past due invoiced bookings switch to card-only, and at 4 weeks new bookings pause.`}{' '}
        Already sent it? Click <span className="font-semibold">I&apos;ve paid</span> and attach your
        confirmation — we&apos;ll stop the clock from the day you sent it.
      </p>
    </Modal>
  );
}

/** Red count of overdue invoices next to "Invoices" in the sidebar (admins). */
export function InvoiceNavBadge() {
  const { state, role } = useStore();
  const { invoices } = useCompanyInvoices(state.company.id, {
    enabled: role === 'admin',
    pollMs: 30000,
  });
  const count = useMemo(() => {
    const now = Date.now();
    return invoices.filter((i) => !i.voided && viewInvoice(i, now).overdue).length;
  }, [invoices]);
  if (!count) return null;
  return (
    <span
      className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white"
      title={`${count} overdue invoice${count === 1 ? '' : 's'}`}
    >
      {count}
    </span>
  );
}
