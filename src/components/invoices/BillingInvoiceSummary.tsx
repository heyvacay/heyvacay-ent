'use client';

import Link from 'next/link';
import { cn } from '@/components/app/ui';
import { Receipt } from '@/components/icons';
import { money2 } from '@/lib/format';
import { useEnterpriseInvoices } from './useEnterpriseInvoices';

/** Billing page: a compact invoice status strip linking to the Invoice Center. */
export function BillingInvoiceSummary() {
  const { views, ready } = useEnterpriseInvoices({ pollMs: 15000 });
  if (!ready || views.length === 0) return null;
  const issued = views.filter((v) => v.status !== 'draft');
  const overdue = issued.filter((v) => v.overdue);
  const reported = issued.filter((v) => v.status === 'reported');
  const open = issued.filter((v) => v.status !== 'paid' && v.status !== 'reported');
  const balance = open.reduce((s, v) => s + Math.max(0, v.balance), 0);
  const overdueAmt = overdue.reduce((s, v) => s + Math.max(0, v.balance), 0);

  return (
    <Link
      href="/app/invoices"
      className={cn(
        'mb-6 flex flex-col gap-2 rounded-2xl border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between',
        overdue.length
          ? 'border-red-200 bg-red-50 hover:bg-red-100/70'
          : 'border-brand/30 bg-brand/5 hover:bg-brand/10'
      )}
    >
      <span className="flex items-center gap-3">
        <span
          className={cn(
            'grid h-10 w-10 shrink-0 place-items-center rounded-xl',
            overdue.length ? 'bg-red-600 text-white' : 'bg-brand/15 text-brand-dark'
          )}
        >
          <Receipt className="h-5 w-5" />
        </span>
        <span>
          <span className={cn('block text-sm font-bold', overdue.length ? 'text-red-700' : 'text-slate-900')}>
            {overdue.length
              ? `${overdue.length} overdue invoice${overdue.length === 1 ? '' : 's'} · ${money2(overdueAmt)} past due`
              : balance > 0
                ? `${money2(balance)} open across ${open.length} invoice${open.length === 1 ? '' : 's'}`
                : 'All invoices are paid'}
          </span>
          <span className={cn('block text-xs', overdue.length ? 'text-red-700/80 dark:text-red-300/90' : 'text-slate-500')}>
            {reported.length
              ? `${reported.length} payment${reported.length === 1 ? '' : 's'} reported — awaiting HeyVacay confirmation. `
              : ''}
            View, download PDFs and report payments in your Invoice Center.
          </span>
        </span>
      </span>
      <span className={cn('text-sm font-semibold', overdue.length ? 'text-red-700' : 'text-brand-dark')}>
        Open Invoice Center →
      </span>
    </Link>
  );
}
