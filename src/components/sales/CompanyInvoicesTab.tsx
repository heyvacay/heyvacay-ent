'use client';

import { useEffect, useMemo, useState } from 'react';
import { readAccountState } from '@/lib/crmInvoicing';
import { fetchWorkspace } from '@/lib/workspaceSync';
import type { AppState } from '@/lib/types';
import type { InvoiceBillTo } from '@/lib/sharedInvoices';
import { NovaInvoicesPanel } from './invoices/NovaInvoicesPanel';

/** Nova → company → Invoices: the company's shared invoices, live. */
export function CompanyInvoicesTab({ companyId, companyName }: { companyId: string; companyName: string }) {
  const [state, setState] = useState<AppState | null>(null);
  useEffect(() => {
    setState(readAccountState(companyId));
    let live = true;
    void fetchWorkspace(companyId).then((w) => {
      if (live && w?.state) setState(w.state);
    });
    return () => {
      live = false;
    };
  }, [companyId]);

  const billTo: InvoiceBillTo = useMemo(() => {
    const f = state?.billing?.netKyc?.fields;
    return {
      name: f?.legalName || companyName,
      email: f?.billingEmail || undefined,
      address: f?.billingAddress || undefined,
      attn: f?.signerName || undefined,
    };
  }, [state, companyName]);

  return <NovaInvoicesPanel companyId={companyId} companyName={companyName} billTo={billTo} accountState={state} />;
}
