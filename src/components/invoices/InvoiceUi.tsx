'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Badge, cn } from '@/components/app/ui';
import { money2, shortDate } from '@/lib/format';
import { fetchProof } from '@/lib/invoiceSync';
import { validateProofDataUrl } from '@/lib/files/proofFile';
import {
  lateFeeCountLabel,
  lateFeeRuleText,
  REMIT,
  TAX_NOTE,
  invoiceCoverage,
  type InvoiceView,
  type ProofMeta,
  type SharedInvoice,
} from '@/lib/sharedInvoices';

export type Audience = 'customer' | 'heyvacay';

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

export function statusMeta(
  v: InvoiceView,
  audience: Audience
): { label: string; color: 'green' | 'amber' | 'slate' | 'brand' | 'red' } {
  switch (v.status) {
    case 'draft':
      return { label: 'Accruing', color: 'slate' };
    case 'open':
      return { label: 'Open', color: 'amber' };
    case 'overdue':
      return { label: `Overdue · ${v.daysOverdue}d`, color: 'red' };
    case 'partial':
      return v.overdue
        ? { label: `Partially paid · ${v.daysOverdue}d overdue`, color: 'red' }
        : { label: 'Partially paid', color: 'amber' };
    case 'reported':
      return audience === 'customer'
        ? { label: 'Payment reported — awaiting confirmation', color: 'brand' }
        : { label: 'Customer reports payment sent', color: 'brand' };
    case 'paid':
      return { label: 'Paid', color: 'green' };
    case 'void':
      return { label: 'Deleted', color: 'slate' };
  }
}

export function StatusBadge({ v, audience, short }: { v: InvoiceView; audience: Audience; short?: boolean }) {
  const m = statusMeta(v, audience);
  if (short && v.status === 'reported') m.label = 'Payment reported';
  if (short && v.status === 'partial') m.label = v.overdue ? 'Partial · overdue' : 'Partially paid';
  if (short && v.status === 'overdue') m.label = 'Overdue';
  return (
    <Badge color={m.color}>
      {v.status === 'reported' && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-500" />}
      {v.overdue && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
      {m.label}
    </Badge>
  );
}

export function longDate(iso?: string): string {
  if (!iso) return '—';
  const [d, t] = iso.split('T');
  if (!t) return shortDate(d);
  const [h, m] = t.split(':').map(Number);
  if (Number.isNaN(h)) return shortDate(d);
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${shortDate(d)}, ${h % 12 || 12}:${String(m || 0).padStart(2, '0')} ${ap}`;
}

/** ISO timestamp → local "Nov 29, 2026, 4:48 PM". */
export function stampLabel(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/* ------------------------------------------------------------------ */
/* Modal shell                                                         */
/* ------------------------------------------------------------------ */

export function Modal({
  onClose,
  title,
  subtitle,
  icon,
  tone = 'brand',
  children,
  footer,
  size = 'md',
}: {
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  tone?: 'brand' | 'red' | 'green' | 'slate';
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const toneCls = {
    brand: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300',
    red: 'bg-red-50 text-red-600',
    green: 'bg-emerald-50 text-emerald-600',
    slate: 'bg-slate-100 text-slate-500',
  }[tone];
  const width = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center overflow-hidden bg-slate-900/50 p-3 backdrop-blur-[2px] sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={cn(
          // Header and footer stay put; only the body scrolls, so the action
          // buttons are always on screen (no cropped footer on laptop screens).
          'relative my-auto flex max-h-[calc(100dvh-1.5rem)] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl sm:max-h-[calc(100dvh-3rem)]',
          width
        )}
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-slate-200 px-5 py-4 sm:px-6">
          {icon && (
            <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', toneCls)}>{icon}</span>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold leading-tight text-slate-900">{title}</h2>
            {subtitle && <div className="mt-0.5 text-sm text-slate-500">{subtitle}</div>}
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="-mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">{children}</div>
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 sm:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

export function KV({ k, v, strong }: { k: ReactNode; v: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5 text-sm">
      <dt className="text-slate-500">{k}</dt>
      <dd className={cn('text-right tabular-nums text-slate-800', strong ? 'font-bold' : 'font-medium')}>{v}</dd>
    </div>
  );
}

export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{children}</p>
  );
}

const textareaCls =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/20';

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(textareaCls, props.className)} />;
}

/** Money summary used in modals: total, late fee, received, balance. */
export function BalanceSummary({ v }: { v: InvoiceView }) {
  return (
    <dl className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
      <KV k="Invoice total" v={money2(v.inv.total)} />
      {v.lateFee > 0 && (
        <KV
          k={<span className="text-red-600">Late fee ({lateFeeCountLabel(v)})</span>}
          v={<span className="text-red-600">{money2(v.lateFee)}</span>}
        />
      )}
      {v.inv.lateFeeWaived && <KV k="Late fee" v={<span className="text-emerald-600">Waived</span>} />}
      {v.paid > 0 && <KV k="Received so far" v={<span className="text-emerald-600">−{money2(v.paid)}</span>} />}
      <div className="mt-1.5 border-t border-slate-200 pt-1.5">
        <KV
          k={<span className="font-semibold text-slate-700">Balance due</span>}
          v={<span className={v.overdue ? 'text-red-600' : ''}>{money2(Math.max(0, v.balance))}</span>}
          strong
        />
      </div>
    </dl>
  );
}

/* ------------------------------------------------------------------ */
/* Proof of payment preview                                            */
/* ------------------------------------------------------------------ */

/** Same-origin URL that serves a stored proof as a sandboxed, non-executable
 *  file (see /api/workspace/invoices?raw=1). PDFs always download. */
function proofFileUrl(companyId: string, proofId: string, download = false): string {
  const q = new URLSearchParams({ companyId, proofId, raw: '1' });
  if (download) q.set('download', '1');
  return `/api/workspace/invoices?${q.toString()}`;
}

export function ProofPreview({
  companyId,
  proof,
  compact,
}: {
  companyId: string;
  proof: ProofMeta;
  compact?: boolean;
}) {
  // Only ever render a validated PDF/PNG/JPEG/WebP data URL (never SVG/HTML).
  const [url, setUrl] = useState<string | null>(
    proof.dataUrl ? validateProofDataUrl(proof.dataUrl)?.dataUrl ?? null : null
  );
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (url) return;
    let live = true;
    void fetchProof(companyId, proof.id).then((u) => {
      if (!live) return;
      const safe = u ? validateProofDataUrl(u) : null;
      if (safe) setUrl(safe.dataUrl);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [companyId, proof.id, url]);

  // Decide from the validated bytes, not the (client-supplied) metadata type.
  const realType = url ? validateProofDataUrl(url)?.type ?? null : null;
  const isImage = realType ? realType.startsWith('image/') : proof.type.startsWith('image/');
  const open = () => {
    if (!url) return;
    if (isImage) {
      setZoom(true);
      return;
    }
    // PDFs are served by the API as an attachment (nosniff + sandbox CSP).
    window.open(proofFileUrl(companyId, proof.id, true), '_blank', 'noopener,noreferrer');
  };
  const kb = Math.max(1, Math.round(proof.size / 1024));

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-2.5">
      <button
        type="button"
        onClick={open}
        className={cn(
          'grid shrink-0 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50',
          compact ? 'h-12 w-16' : 'h-16 w-24'
        )}
        title="Open proof of payment"
      >
        {url && isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="Proof of payment" className="h-full w-full object-cover" />
        ) : (
          <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
            {failed ? 'n/a' : proof.type === 'application/pdf' ? 'PDF' : '…'}
          </span>
        )}
      </button>
      <div className="min-w-[9rem] flex-1">
        <p className="truncate text-sm font-medium text-slate-800">{proof.name}</p>
        <p className="text-xs text-slate-400">
          {failed ? 'File unavailable' : `${isImage ? 'Image' : 'PDF'} · ${kb} KB`}
        </p>
      </div>
      {url && (
        <div className="flex shrink-0 gap-1.5">
          <button
            type="button"
            onClick={open}
            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-brand-dark hover:bg-brand/10"
          >
            View
          </button>
          <a
            href={proofFileUrl(companyId, proof.id, true)}
            download={proof.name.replace(/[\\/]/g, '_')}
            rel="noopener noreferrer"
            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-100"
          >
            Download
          </a>
        </div>
      )}
      {zoom && url && (
        <div
          className="fixed inset-0 z-[90] grid place-items-center bg-slate-900/80 p-6"
          onClick={() => setZoom(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="Proof of payment" className="max-h-[88vh] max-w-full rounded-xl bg-white shadow-2xl" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Invoice document (HTML preview, always light like paper)            */
/* ------------------------------------------------------------------ */

export function InvoiceSheet({ v }: { v: InvoiceView }) {
  const inv = v.inv;
  const tone =
    v.status === 'paid'
      ? 'bg-[#059669]'
      : v.overdue
        ? 'bg-[#dc2626]'
        : v.status === 'void'
          ? 'bg-[#64748b]'
          : 'bg-[#0a1426]';
  return (
    <div
      className="overflow-hidden rounded-xl border border-[#e2e8f0] bg-[#ffffff] text-[#0f172a] shadow-sm"
      style={{ colorScheme: 'light' }}
    >
      <div className="flex items-start justify-between gap-4 bg-[#0a1426] px-6 py-5">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/assets/svg/heyvacay-logo.svg" alt="HeyVacay" className="h-7 w-auto brightness-0 invert" />
          <p className="mt-1.5 text-[11px] text-[#b4c4d6]">Corporate travel &amp; expense</p>
        </div>
        <div className="text-right">
          <p className="font-display text-2xl font-extrabold tracking-tight text-[#ffffff]">INVOICE</p>
          <p className="text-sm font-bold text-[#22d3ee]">{inv.number}</p>
        </div>
      </div>
      <div className="h-[3px] bg-[#10c3d4]" />

      <div className="grid gap-5 px-6 pt-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_13.5rem]">
        <div className="text-xs leading-relaxed text-[#475569]">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#94a3b8]">From</p>
          <p className="mt-1 text-sm font-bold text-[#0f172a]">{REMIT.entity}</p>
          {REMIT.addressLines.map((l) => (
            <p key={l}>{l}</p>
          ))}
          <p>{REMIT.email}</p>
        </div>
        <div className="text-xs leading-relaxed text-[#475569]">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#94a3b8]">Bill to</p>
          <p className="mt-1 text-sm font-bold text-[#0f172a]">{inv.billTo?.name}</p>
          {inv.billTo?.attn && <p>Attn: {inv.billTo.attn}</p>}
          {inv.billTo?.address && <p className="whitespace-pre-line">{inv.billTo.address}</p>}
          {inv.billTo?.email && <p>{inv.billTo.email}</p>}
        </div>
        <dl className="space-y-1 rounded-lg bg-[#f8fafc] p-3 text-xs">
          {(
            [
              [inv.kind === 'period' ? 'Billing period' : 'Type', invoiceCoverage(inv)],
              ['Issued', shortDate(inv.issued)],
              ['Due', shortDate(inv.due)],
              ['Terms', inv.terms],
              ['Late fee', lateFeeRuleText(v.terms)],
              ...(inv.poNumber ? [['PO', inv.poNumber]] : []),
            ] as [string, string][]
          ).map(([k, val]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-[#64748b]">{k}</dt>
              <dd className="text-right font-semibold text-[#0f172a]">{val}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className={cn('mx-6 mt-5 flex items-center justify-between rounded-lg px-4 py-3 text-[#ffffff]', tone)}>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide">
            {v.status === 'paid' ? 'Paid in full' : v.status === 'void' ? 'Void' : 'Amount due'}
          </p>
          <p className="text-xs text-[#e2e8f0]">
            {v.status === 'paid'
              ? `Received ${money2(v.paid)}`
              : v.overdue
                ? `${v.daysOverdue} day${v.daysOverdue === 1 ? '' : 's'} past due`
                : `Due by ${shortDate(inv.due)}`}
          </p>
        </div>
        <p className="font-display text-2xl font-extrabold tabular-nums">
          {money2(v.status === 'paid' ? v.paid : v.status === 'void' ? 0 : Math.max(0, v.balance))}
        </p>
      </div>

      <div className="mt-5 overflow-x-auto px-6">
        <table className="w-full min-w-[480px] border-collapse text-left text-sm">
          <thead>
            <tr className="bg-[#f1f5f9] text-[10px] uppercase tracking-wide text-[#64748b]">
              <th className="w-8 px-2 py-2 text-center font-bold">#</th>
              <th className="px-2 py-2 font-bold">Description</th>
              <th className="w-28 px-2 py-2 font-bold">Category</th>
              <th className="w-28 px-2 py-2 text-right font-bold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {inv.lines.map((l, i) => {
              const detail = [
                l.traveler,
                l.department,
                l.startDate ? (l.endDate && l.endDate !== l.startDate ? `${shortDate(l.startDate)} – ${shortDate(l.endDate)}` : shortDate(l.startDate)) : '',
                l.nights ? `${l.nights} night${l.nights === 1 ? '' : 's'}` : '',
                l.quantity !== 1 ? `${l.quantity} × ${money2(l.unitAmount)}` : '',
              ].filter(Boolean);
              return (
                <tr key={l.id} className={cn('border-b border-[#eef2f6] align-top', i % 2 === 1 && 'bg-[#f8fafc]')}>
                  <td className="px-2 py-2.5 text-center text-xs text-[#94a3b8]">{i + 1}</td>
                  <td className="px-2 py-2.5">
                    <p className="font-semibold text-[#0f172a]">{l.description}</p>
                    {detail.length > 0 && <p className="mt-0.5 text-xs text-[#64748b]">{detail.join(' · ')}</p>}
                  </td>
                  <td className="px-2 py-2.5 text-xs text-[#475569]">{l.category}</td>
                  <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-[#0f172a]">{money2(l.amount)}</td>
                </tr>
              );
            })}
            {inv.lines.length === 0 && (
              <tr>
                <td colSpan={4} className="px-2 py-6 text-center text-sm text-[#94a3b8]">
                  No line items.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 px-6 pb-6 pt-4 sm:grid-cols-[1fr_17rem]">
        <p className="text-xs leading-relaxed text-[#64748b]">
          <span className="font-semibold text-[#475569]">{TAX_NOTE}.</span> Hotel prices already include all
          applicable taxes and fees, so the total is the sum of your bookings — HeyVacay adds no tax.
          {inv.notes && (
            <>
              <br />
              <span className="mt-2 block text-[#475569]">{inv.notes}</span>
            </>
          )}
        </p>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-[#64748b]">Subtotal</dt>
            <dd className="font-medium tabular-nums">{money2(inv.subtotal)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-[#64748b]">Taxes &amp; fees</dt>
            <dd className="text-xs text-[#64748b]">Included in hotel rates</dd>
          </div>
          {v.lateFee > 0 && (
            <div className="flex justify-between text-[#dc2626]">
              <dt>Late fee ({lateFeeCountLabel(v)})</dt>
              <dd className="font-medium tabular-nums">{money2(v.lateFee)}</dd>
            </div>
          )}
          <div className="flex justify-between border-t-2 border-[#0f172a] pt-1.5 font-display text-base font-extrabold">
            <dt>Total</dt>
            <dd className="tabular-nums">{money2(v.amountDue)}</dd>
          </div>
          {(inv.payments ?? []).map((p) => (
            <div key={p.id} className="flex justify-between text-xs text-[#059669]">
              <dt>Received {longDate(p.receivedAt)}</dt>
              <dd className="font-semibold tabular-nums">−{money2(p.amount)}</dd>
            </div>
          ))}
          <div
            className={cn(
              'flex justify-between rounded-md px-2 py-1 font-bold',
              v.overdue ? 'bg-[#fef2f2] text-[#dc2626]' : v.balance <= 0.005 ? 'bg-[#ecfdf5] text-[#059669]' : 'bg-[#f1f5f9]'
            )}
          >
            <dt>{v.balance < -0.005 ? 'Credit' : 'Balance due'}</dt>
            <dd className="tabular-nums">{money2(v.status === 'void' ? 0 : Math.abs(v.balance) < 0.005 ? 0 : Math.abs(v.balance))}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity timeline                                                   */
/* ------------------------------------------------------------------ */

export function ActivityTimeline({ inv }: { inv: SharedInvoice }) {
  const items = [...(inv.audit ?? [])].reverse();
  if (!items.length) return null;
  return (
    <ol className="relative space-y-3 border-l border-slate-200 pl-4">
      {items.map((a, i) => (
        <li key={i} className="relative">
          <span
            className={cn(
              'absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ring-4 ring-white dark:ring-[#16223c]',
              a.side === 'customer' ? 'bg-cyan-500' : a.side === 'heyvacay' ? 'bg-slate-700 dark:bg-slate-300' : 'bg-slate-300'
            )}
          />
          <p className="text-sm font-medium text-slate-800">
            {a.action}
            <span className="font-normal text-slate-400">
              {' '}
              · {a.by}
              {a.side === 'customer' ? ' (customer)' : a.side === 'heyvacay' ? ' (HeyVacay)' : ''}
            </span>
          </p>
          {a.detail && <p className="text-xs text-slate-500">{a.detail}</p>}
          <p className="text-[11px] text-slate-400">{stampLabel(a.at)}</p>
        </li>
      ))}
    </ol>
  );
}
