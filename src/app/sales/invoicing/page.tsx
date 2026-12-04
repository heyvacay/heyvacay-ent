'use client';

import { useEffect, useMemo, useState } from 'react';
import { useCrm } from '@/lib/crmStore';
import { Badge, Button, Card, Field, Input, PageHeader, cn } from '@/components/app/ui';
import { money2 } from '@/lib/format';
import { Shield, Check } from '@/components/icons';
import type { AppState, KycStatus, Net30Kyc } from '@/lib/types';
import { readAccountState, crmSendKyc, crmSetKycStatus } from '@/lib/crmInvoicing';
import { fetchWorkspace } from '@/lib/workspaceSync';
import { useInvoicesForCompanies } from '@/lib/invoiceSync';
import { viewInvoice, type InvoiceBillTo, type SharedInvoice } from '@/lib/sharedInvoices';
import { NovaInvoicesPanel } from '@/components/sales/invoices/NovaInvoicesPanel';

const KYC_LABEL: Record<KycStatus, string> = {
  sent: 'Sent',
  received: 'Received',
  in_review: 'In review',
  needs_attention: 'Needs attention',
  approved: 'Approved',
  denied: 'Denied',
};
const KYC_COLOR: Record<KycStatus, 'slate' | 'amber' | 'green' | 'red' | 'brand'> = {
  sent: 'slate',
  received: 'brand',
  in_review: 'amber',
  needs_attention: 'amber',
  approved: 'green',
  denied: 'red',
};

/** Per-company AR rollup from the shared invoices. */
function rollup(list: SharedInvoice[], now: number) {
  let outstanding = 0;
  let overdue = 0;
  let overdueCount = 0;
  let reported = 0;
  let collected = 0;
  for (const inv of list) {
    const v = viewInvoice(inv, now);
    if (v.status === 'void' || v.status === 'draft') continue;
    collected += v.paid;
    if (v.status === 'paid') continue;
    if (v.status === 'reported') {
      reported += 1;
      continue;
    }
    outstanding += Math.max(0, v.balance);
    if (v.overdue) {
      overdue += Math.max(0, v.balance);
      overdueCount += 1;
    }
  }
  return { outstanding, overdue, overdueCount, reported, collected };
}

/* --------------------------------- page --------------------------------- */

export default function CrmInvoicingPage() {
  const { companies, currentRep } = useCrm();
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // ?company=<id> (e.g. from Nova's global search) preselects that account.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('company');
    if (id) setSelectedId(id);
  }, []);
  const [reviewNote, setReviewNote] = useState('');
  // Bump to re-read the (KYC) account state after a write.
  const [refresh, setRefresh] = useState(0);
  const bump = () => setRefresh((n) => n + 1);
  // localStorage reads must only run on the client (avoid hydration mismatch).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Re-read when a customer updates their KYC from inside the account (same tab
  // dispatches hv-view-as-change; another tab fires 'storage'), or when the rep
  // returns to this tab — so an approval/submission on either side reflects live.
  useEffect(() => {
    const refresh = () => setRefresh((n) => n + 1);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('storage', refresh);
    window.addEventListener('hv-view-as-change', refresh);
    window.addEventListener('hv-account-change', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('hv-view-as-change', refresh);
      window.removeEventListener('hv-account-change', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Companies that have (or can have) a workspace — leads have none yet.
  const workspaceCompanies = useMemo(
    () => companies.filter((c) => c.status === 'onboarding' || c.status === 'active'),
    [companies]
  );
  const ids = useMemo(() => workspaceCompanies.map((c) => c.id), [workspaceCompanies]);
  const { byCompany } = useInvoicesForCompanies(ids, 8000);

  // Shared (server) workspace copies, for KYC + bookings on devices that never
  // opened the account locally.
  const [remote, setRemote] = useState<Record<string, AppState>>({});

  const rows = useMemo(() => {
    if (!mounted) return [];
    const q = query.trim().toLowerCase();
    const now = Date.now();
    return workspaceCompanies
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.domain.toLowerCase().includes(q))
      .map((c) => {
        // The database copy is the truth; this browser's cache is only a placeholder.
        const st = remote[c.id] ?? readAccountState(c.id) ?? null;
        const kyc = st?.billing?.netKyc ?? null;
        // Invoices already being issued means Net 30 is set up — KYC is on file
        // even if this workspace has no KYC record (e.g. set up before the flow).
        const invoicesActive = (byCompany[c.id] ?? []).some((i) => !i.voided);
        const net30 = kyc?.status === 'approved' || invoicesActive;
        return { company: c, state: st, kyc, net30, invoicesActive, ar: rollup(byCompany[c.id] ?? [], now) };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceCompanies, query, refresh, mounted, byCompany, remote]);

  const selected = rows.find((r) => r.company.id === selectedId) ?? rows[0] ?? null;
  const selId = selected?.company.id;

  // Every listed company's KYC / billing comes from the database, refreshed on
  // focus and every 15 s so a change on the customer's side shows up here.
  const idsKey = ids.join(',');
  useEffect(() => {
    let live = true;
    const load = () => {
      for (const id of ids) {
        void fetchWorkspace(id).then((w) => {
          if (live && w?.state) setRemote((m) => ({ ...m, [id]: w.state }));
        });
      }
    };
    load();
    const t = setInterval(load, 15000);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener('focus', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, refresh]);

  // Bill-to block for the selected company, enriched from approved KYC fields.
  const selBillTo: InvoiceBillTo | null = useMemo(() => {
    if (!selected) return null;
    const f = selected.state?.billing?.netKyc?.fields;
    return {
      name: f?.legalName || selected.company.name,
      email: f?.billingEmail || undefined,
      address: f?.billingAddress || undefined,
      attn: f?.signerName || undefined,
    };
  }, [selected]);

  // Portfolio-wide AR summary.
  const ar = useMemo(() => {
    const t = { outstanding: 0, overdue: 0, reported: 0, collected: 0, net30: 0 };
    for (const r of rows) {
      if (r.net30) t.net30 += 1;
      t.outstanding += r.ar.outstanding;
      t.overdue += r.ar.overdue;
      t.reported += r.ar.reported;
      t.collected += r.ar.collected;
    }
    return t;
  }, [rows]);

  const sendKyc = async () => {
    if (!selected) return;
    const id = selected.company.id;
    setSelectedId(id);
    const next = await crmSendKyc(id, { name: selected.company.name, domain: selected.company.domain }, currentRep);
    if (next) setRemote((m) => ({ ...m, [id]: next }));
    bump();
  };
  const setStatus = async (status: KycStatus, comment?: string) => {
    if (!selected) return;
    const id = selected.company.id;
    const next = await crmSetKycStatus(id, status, currentRep, comment);
    if (next) setRemote((m) => ({ ...m, [id]: next }));
    setReviewNote('');
    bump();
  };

  return (
    <div>
      <PageHeader
        title="Invoicing"
        subtitle="Every company's invoices, live with their Invoice Center — confirm payments, chase overdue balances, issue custom invoices."
      />

      {/* AR summary */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Outstanding" value={money2(ar.outstanding)} sub="Open across all accounts" />
        <Tile
          label="Overdue"
          value={money2(ar.overdue)}
          sub="Past the due date"
          tone={ar.overdue > 0 ? 'red' : undefined}
        />
        <Tile
          label="Payments to confirm"
          value={String(ar.reported)}
          sub="Customer reports payment sent"
          tone={ar.reported > 0 ? 'cyan' : undefined}
        />
        <Tile label="Collected" value={money2(ar.collected)} sub={`${ar.net30} on Net 30`} />
      </div>

      <div className="grid gap-6 2xl:grid-cols-[280px_1fr]">
        {/* company list */}
        <div>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search companies…"
            className="mb-3"
          />
          <div className="grid gap-1.5 sm:grid-cols-2 2xl:grid-cols-1">
            {rows.length === 0 && (
              <Card>
                <p className="text-sm text-slate-500">No companies with a workspace yet.</p>
              </Card>
            )}
            {rows.map((r) => {
              const active = selected?.company.id === r.company.id;
              return (
                <button
                  key={r.company.id}
                  onClick={() => setSelectedId(r.company.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl border p-3 text-left transition',
                    active
                      ? 'border-brand bg-brand/5'
                      : r.ar.overdue > 0
                        ? 'border-red-200 bg-white hover:border-red-300'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                  )}
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-slate-100 text-xs font-semibold text-slate-500">
                    {r.company.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.company.logoUrl} alt="" className="h-full w-full object-contain" />
                    ) : (
                      r.company.name.slice(0, 2).toUpperCase()
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-800">{r.company.name}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {r.net30 ? (
                        <Badge color="green">Net 30</Badge>
                      ) : r.kyc ? (
                        <Badge color={KYC_COLOR[r.kyc.status]}>{KYC_LABEL[r.kyc.status]}</Badge>
                      ) : (
                        <span className="text-[11px] text-slate-400">No KYC</span>
                      )}
                      {r.ar.reported > 0 && (
                        <span className="rounded-full bg-cyan-50 px-1.5 py-0.5 text-[10px] font-bold text-cyan-700 ring-1 ring-inset ring-cyan-600/20">
                          {r.ar.reported} to confirm
                        </span>
                      )}
                      {r.ar.overdue > 0 ? (
                        <span className="text-[11px] font-semibold text-red-600">{money2(r.ar.overdue)} overdue</span>
                      ) : r.ar.outstanding > 0 ? (
                        <span className="text-[11px] font-medium text-amber-600">{money2(r.ar.outstanding)} due</span>
                      ) : null}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* detail */}
        <div className="min-w-0 space-y-6">
          {!selected || !selBillTo ? (
            <Card>
              <p className="text-sm text-slate-500">Select a company to manage its Net 30 and invoices.</p>
            </Card>
          ) : (
            <>
              <NovaInvoicesPanel
                key={selected.company.id}
                companyId={selected.company.id}
                companyName={selected.company.name}
                billTo={selBillTo}
                accountState={selected.state}
              />
              <KycPanel
                companyName={selected.company.name}
                kyc={selected.kyc}
                invoicesActive={selected.invoicesActive}
                hasAccount={!!selected.state}
                reviewNote={reviewNote}
                setReviewNote={setReviewNote}
                onSend={sendKyc}
                onSetStatus={setStatus}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'red' | 'cyan' }) {
  return (
    <Card
      className={cn(
        tone === 'red' && 'border-red-200 bg-red-50',
        tone === 'cyan' && 'ring-1 ring-cyan-200 dark:ring-cyan-500/30'
      )}
    >
      <p className={cn('text-xs font-semibold uppercase tracking-wide', tone === 'red' ? 'text-red-600' : 'text-slate-400')}>
        {label}
      </p>
      <p
        className={cn(
          'mt-2 font-display text-2xl font-extrabold tabular-nums',
          tone === 'red' ? 'text-red-600' : tone === 'cyan' ? 'text-cyan-700 dark:text-cyan-300' : 'text-slate-900'
        )}
      >
        {value}
      </p>
      <p className={cn('mt-1 text-sm', tone === 'red' ? 'text-red-600' : 'text-slate-500')}>{sub}</p>
    </Card>
  );
}

/* --------------------------------- KYC panel --------------------------------- */

function KycPanel({
  companyName,
  kyc,
  invoicesActive,
  hasAccount,
  reviewNote,
  setReviewNote,
  onSend,
  onSetStatus,
}: {
  companyName: string;
  kyc: Net30Kyc | null;
  invoicesActive: boolean;
  hasAccount: boolean;
  reviewNote: string;
  setReviewNote: (v: string) => void;
  onSend: () => void;
  onSetStatus: (status: KycStatus, comment?: string) => void;
}) {
  const f = kyc?.fields;
  return (
    <Card>
      <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-bold text-slate-900 dark:text-white">
        <Shield className="h-5 w-5 text-brand-dark" /> Net 30 / KYC
        {kyc?.status === 'approved' || (invoicesActive && !kyc) ? (
          <Badge color="green">Active</Badge>
        ) : (
          kyc && <Badge color={KYC_COLOR[kyc.status]}>{KYC_LABEL[kyc.status]}</Badge>
        )}
      </h2>

      {invoicesActive && (!kyc || kyc.status === 'sent') ? (
        <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          <p className="font-medium">
            <Check className="mr-1 inline h-4 w-4" /> Net 30 is active — {companyName} is already being invoiced.
          </p>
          <p className="mt-1 text-xs text-emerald-700/80 dark:text-emerald-300/80">
            Nothing to set up. KYC was completed when invoicing was arranged
            {kyc?.status === 'sent' ? '; the extra application that was sent can be ignored' : ''}.
          </p>
        </div>
      ) : !kyc ? (
        <div>
          <p className="mb-3 text-sm text-slate-500">
            {companyName} isn&apos;t on Net 30 yet. Send the KYC application to the account owner —
            they complete it (or you can on their behalf inside the account), then review and approve
            it here.
          </p>
          <Button onClick={onSend}>
            <Shield className="h-4 w-4" /> Send KYC application
          </Button>
          {!hasAccount && (
            <p className="mt-2 text-xs text-slate-400">
              This provisions {companyName}&apos;s workspace if it doesn&apos;t exist yet.
            </p>
          )}
        </div>
      ) : kyc.status === 'sent' ? (
        <div className="rounded-xl bg-brand/5 p-3 text-sm text-slate-600 dark:text-slate-300">
          KYC sent to {kyc.ownerName} ({kyc.ownerEmail}) on {kyc.sentAt}. It shows here for review
          once submitted — or complete it on their behalf from inside the account (Billing → Net 30).
        </div>
      ) : kyc.status === 'approved' ? (
        <div className="rounded-xl bg-emerald-50 p-3 text-sm font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
          <Check className="mr-1 inline h-4 w-4" /> Approved — Net 30 is active. Invoices below.
        </div>
      ) : kyc.status === 'denied' ? (
        <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
          Declined{kyc.reviewComment ? `: ${kyc.reviewComment}` : '.'} You can send a fresh KYC to
          restart.
        </div>
      ) : (
        /* received / in_review / needs_attention → reviewer workspace */
        <div className="space-y-3">
          {f && (
            <div className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
              <p className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                Submitted {kyc.submittedAt} by {kyc.ownerName}
              </p>
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {(
                  [
                    ['Legal entity', f.legalName],
                    ['Tax ID / EIN', f.taxId],
                    ['Owner SSN', f.ssn ? `•••-••-${f.ssn.replace(/\D/g, '').slice(-4)}` : '—'],
                    ['Billing email', f.billingEmail],
                    ['Billing address', f.billingAddress],
                    ['Signer', `${f.signerName}${f.signerTitle ? `, ${f.signerTitle}` : ''}`],
                    ['Signature', f.signatureName ? `✍ ${f.signatureName}` : '—'],
                  ] as [string, string][]
                ).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2 text-xs">
                    <dt className="text-slate-400">{k}</dt>
                    <dd className="text-right font-medium text-slate-700 dark:text-slate-200">{v || '—'}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          {kyc.ownerResponse && (
            <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600 dark:bg-white/5 dark:text-slate-300">
              <span className="font-semibold">Owner reply:</span> {kyc.ownerResponse}
            </p>
          )}
          <Field label="Note to the account (required for “Needs attention”)">
            <Input
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              placeholder="e.g. The SSN doesn’t match the signer — please re-check."
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            {kyc.status !== 'in_review' && (
              <Button variant="outline" onClick={() => onSetStatus('in_review')}>
                Mark in review
              </Button>
            )}
            <Button
              variant="outline"
              disabled={!reviewNote.trim()}
              onClick={() => reviewNote.trim() && onSetStatus('needs_attention', reviewNote.trim())}
            >
              Needs attention
            </Button>
            <Button variant="outline" onClick={() => onSetStatus('denied', reviewNote.trim() || undefined)}>
              Deny
            </Button>
            <Button onClick={() => onSetStatus('approved')}>
              <Check className="h-4 w-4" /> Approve &amp; activate Net 30
            </Button>
          </div>
        </div>
      )}

      {kyc?.history && kyc.history.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-slate-400">
            Review history ({kyc.history.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {kyc.history
              .slice()
              .reverse()
              .map((h, i) => (
                <li key={i} className="text-xs text-slate-500">
                  <span className="font-medium">{KYC_LABEL[h.status]}</span> · {h.by} · {h.at}
                  {h.comment ? ` — ${h.comment}` : ''}
                </li>
              ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

