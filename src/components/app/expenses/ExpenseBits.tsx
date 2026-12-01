'use client';

import { useEffect, type ReactNode } from 'react';
import { Badge, cn } from '@/components/app/ui';
import { Check, Shield, Sparkles } from '@/components/icons';
import type { Expense, ExpensePreApproval } from '@/lib/types';
import { LOW_CONFIDENCE } from '@/lib/expenseRules';

/* ---------------- status ---------------- */

export function ExpenseStatusBadge({ e }: { e: Pick<Expense, 'status' | 'autoApproved'> }) {
  if (e.status === 'approved' && e.autoApproved)
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-brand/15 px-2.5 py-0.5 text-xs font-semibold text-cyan-700 ring-1 ring-inset ring-brand/40 dark:text-cyan-300">
        <Sparkles className="h-3 w-3" /> Auto-approved
      </span>
    );
  if (e.status === 'approved') return <Badge color="green">Approved</Badge>;
  if (e.status === 'reimbursed') return <Badge color="brand">Reimbursed</Badge>;
  if (e.status === 'rejected') return <Badge color="red">Rejected</Badge>;
  return <Badge color="amber">Awaiting review</Badge>;
}

/** The "why was this auto-approved" callout, shown to employee and manager. */
export function AutoApprovedNote({
  e,
  className,
  compact,
}: {
  e: Pick<Expense, 'autoApproved'>;
  className?: string;
  compact?: boolean;
}) {
  if (!e.autoApproved) return null;
  const pa = e.autoApproved.kind === 'pre_approval';
  if (compact)
    return (
      <p className={cn('text-xs font-medium text-cyan-700 dark:text-cyan-300', className)}>
        <Sparkles className="mr-1 inline h-3 w-3 align-[-2px]" />
        Auto-approved · {e.autoApproved.rule}
      </p>
    );
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-xl border border-brand/30 bg-brand/10 p-3 text-sm',
        className
      )}
    >
      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark dark:text-brand" />
      <div>
        <p className="font-semibold text-slate-900">
          Auto-approved {pa ? 'from a pre-approval' : 'by company policy'}
        </p>
        <p className="text-slate-600">{e.autoApproved.rule}</p>
        <p className="mt-0.5 text-xs text-slate-400">
          No manager action was needed —{' '}
          {pa
            ? 'it matched a request the manager approved in advance.'
            : 'it met every rule your company set for automatic approval.'}
        </p>
      </div>
    </div>
  );
}

export function PolicyPill({ status, notes }: { status: 'in' | 'warn' | 'out'; notes?: string[] }) {
  if (status === 'in')
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
        <Check className="h-3 w-3" /> In policy
      </span>
    );
  return (
    <span
      className={cn(
        'inline-flex items-start gap-1 text-xs font-semibold',
        status === 'out' ? 'text-red-600' : 'text-amber-600'
      )}
    >
      <Shield className="mt-px h-3 w-3 shrink-0" />
      <span>
        {status === 'out' ? 'Out of policy' : 'Policy flag'}
        {notes?.length ? <span className="font-normal"> — {notes.join('; ')}</span> : null}
      </span>
    </span>
  );
}

export function PreApprovalStatusBadge({ p }: { p: ExpensePreApproval }) {
  if (p.status === 'approved' && p.usedByExpenseId) return <Badge color="slate">Used</Badge>;
  if (p.status === 'approved') return <Badge color="green">Approved</Badge>;
  if (p.status === 'declined') return <Badge color="red">Declined</Badge>;
  if (p.status === 'cancelled') return <Badge color="slate">Cancelled</Badge>;
  if (p.status === 'revoked') return <Badge color="red">Revoked</Badge>;
  return <Badge color="amber">Awaiting manager</Badge>;
}

/* ---------------- explanations ---------------- */

/** An employee's explanation — always red, wherever it's shown. */
export function RedExplanation({ text, className }: { text?: string; className?: string }) {
  if (!text?.trim()) return null;
  return (
    <p className={cn('text-sm font-medium italic text-red-600', className)}>
      <span className="not-italic font-semibold">Explanation: </span>
      {text}
    </p>
  );
}

export function ConfidenceChip({ confidence }: { confidence?: number }) {
  if (confidence == null || confidence >= LOW_CONFIDENCE) return null;
  return (
    <span
      title={`The scanner was ${Math.round(confidence * 100)}% sure about this line — please double-check it against the receipt.`}
      className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-600/20"
    >
      Check · {Math.round(confidence * 100)}%
    </span>
  );
}

/* ---------------- autosave indicator ---------------- */

export function SavedIndicator({ state, at }: { state: 'idle' | 'saving' | 'saved'; at?: string }) {
  if (state === 'idle') return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium',
        state === 'saving' ? 'text-slate-400' : 'text-emerald-600'
      )}
      aria-live="polite"
    >
      {state === 'saving' ? (
        <>
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-slate-500" />
          Saving…
        </>
      ) : (
        <>
          <Check className="h-3.5 w-3.5" /> Saved
          {at && <span className="font-normal text-slate-400">· {timeAgo(at)}</span>}
        </>
      )}
    </span>
  );
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/* ---------------- overlays ---------------- */

/** Right-side drawer on desktop, full-height sheet on mobile. */
export function Drawer({
  open,
  onClose,
  title,
  headerExtra,
  footer,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'flex h-full w-full flex-col bg-white shadow-2xl sm:rounded-l-2xl',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-2xl'
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-6">
          <div className="min-w-0">
            <h2 className="truncate font-display text-lg font-bold text-slate-900">{title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {headerExtra}
            <button
              onClick={onClose}
              aria-label="Close"
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              ✕
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">{children}</div>
        {footer && <div className="border-t border-slate-100 bg-white px-4 py-3 sm:px-6">{footer}</div>}
      </div>
    </div>
  );
}

/** Centered modal (bottom sheet on mobile). */
export function Modal({
  onClose,
  title,
  children,
  footer,
  size = 'md',
}: {
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl',
          size === 'sm' ? 'sm:max-w-sm' : size === 'lg' ? 'sm:max-w-2xl' : 'sm:max-w-lg'
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="font-display text-lg font-bold text-slate-900">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            ✕
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-slate-100 px-5 py-4">{footer}</div>}
      </div>
    </div>
  );
}

/** Plain textarea styled like the kit's inputs. */
export function TextArea({
  value,
  onChange,
  placeholder,
  rows = 3,
  tone = 'default',
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  tone?: 'default' | 'red';
  autoFocus?: boolean;
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      autoFocus={autoFocus}
      className={cn(
        'w-full rounded-lg border bg-white px-3 py-2 text-sm outline-none focus:ring-2',
        tone === 'red'
          ? 'border-red-200 text-red-600 placeholder:text-red-300 focus:border-red-400 focus:ring-red-200 dark:border-red-500/40'
          : 'border-slate-300 text-slate-900 focus:border-brand focus:ring-brand/25'
      )}
    />
  );
}
