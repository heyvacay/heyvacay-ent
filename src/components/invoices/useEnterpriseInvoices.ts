'use client';

import { useCallback, useMemo } from 'react';
import { useStore } from '@/lib/store';
import {
  enterpriseSeedAllowed,
  useCompanyInvoices,
  usePeriodInvoiceSync,
} from '@/lib/invoiceSync';
import {
  canPayInvoices,
  sortInvoices,
  viewInvoice,
  type InvoiceBillTo,
  type InvoiceView,
} from '@/lib/sharedInvoices';

/**
 * Enterprise-side access to the company's shared invoices: live list (from the
 * shared server store), derived views, who may pay, and booking-invoice
 * materialization when Net 30 is active.
 */
export function useEnterpriseInvoices(opts: { pollMs?: number; enabled?: boolean } = {}) {
  const { state, activeUser, role, viewingAs } = useStore();
  const companyId = state.company.id;
  const kyc = state.billing?.netKyc;
  const kycNet30 = state.billing?.mode === 'net30' && kyc?.status === 'approved';
  const enabled = opts.enabled ?? true;

  const seed = useMemo(() => (typeof window === 'undefined' ? true : enterpriseSeedAllowed()), []);
  const { invoices, ready, error, refresh, terms } = useCompanyInvoices(companyId, {
    enabled,
    pollMs: opts.pollMs ?? 5000,
    seed,
  });

  // Invoices already being issued = Net 30 is set up (KYC done when invoicing
  // was arranged), even if this workspace has no KYC record.
  const net30 = kycNet30 || invoices.some((i) => !i.voided);

  const billTo: InvoiceBillTo = useMemo(
    () => ({
      name: kyc?.fields?.legalName || state.company.name,
      attn: kyc?.fields?.signerName || undefined,
      email: kyc?.fields?.billingEmail || kyc?.ownerEmail || undefined,
      address: kyc?.fields?.billingAddress || undefined,
    }),
    [kyc, state.company.name]
  );
  const userName = useCallback(
    (id: string) => state.users.find((u) => u.id === id)?.name ?? 'Traveler',
    [state.users]
  );

  // Booking invoices are generated from confirmed bookings once Net 30 is live.
  // Only admins run it (idempotent; the server keeps a single copy).
  usePeriodInvoiceSync({
    companyId,
    // Automatic monthly invoices only for an approved Net 30 (see net30 note).
    enabled: enabled && kycNet30 && role === 'admin',
    ready,
    invoices,
    bookings: state.bookings,
    userName,
    billTo,
    terms,
  });

  const views: InvoiceView[] = useMemo(() => {
    const now = Date.now();
    return sortInvoices(invoices.filter((i) => !i.voided).map((i) => viewInvoice(i, now)));
  }, [invoices]);

  const canPay = canPayInvoices(activeUser, role) && !viewingAs;

  return {
    companyId,
    views,
    ready,
    error,
    refresh,
    net30,
    canPay,
    viewingAs,
    user: { name: activeUser.name, email: activeUser.email },
    companyName: state.company.name,
  };
}
