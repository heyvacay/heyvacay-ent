'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Avatar, Badge, Button, Card, Field, Input, Select, cn } from '@/components/app/ui';
import { Calendar, Check, Shield, Sparkles } from '@/components/icons';
import { addDays, dateRange, money, money2, todayISO } from '@/lib/format';
import type { ExpenseCategory, ExpensePreApproval } from '@/lib/types';
import { EXPENSE_CATEGORIES, expenseRef, parseAmount, preApprovalRef, round2 } from '@/lib/expenseRules';
import { Modal, PreApprovalStatusBadge, TextArea, timeAgo } from './ExpenseBits';
import { useExpenseScope } from './useExpenseScope';

/** Pending pre-approvals the signed-in admin can decide. */
export function usePendingPreApprovals(): ExpensePreApproval[] {
  const { state } = useStore();
  const { isAdmin, canReview } = useExpenseScope();
  return useMemo(
    () =>
      isAdmin
        ? (state.expensePreApprovals ?? []).filter(
            (p) => p.status === 'pending' && state.users.some((u) => u.id === p.userId) && canReview(p.userId)
          )
        : [],
    // canReview is derived from the same inputs as isAdmin/users
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAdmin, state.expensePreApprovals, state.users]
  );
}

/* ---------------- employee: request ---------------- */

export function PreApprovalRequestModal({ onClose }: { onClose: () => void }) {
  const { requestPreApproval, expenseSettings } = useStore();
  const tol = expenseSettings.autoApprove.tolerancePct;
  const [f, setF] = useState({
    category: 'Meals' as ExpenseCategory,
    description: '',
    merchant: '',
    city: '',
    estimate: '',
    startDate: todayISO(),
    endDate: addDays(todayISO(), 7),
    reason: '',
  });
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const estimate = round2(parseAmount(f.estimate));
  const errors = [
    !f.description.trim() && 'What is it for?',
    !(estimate > 0) && 'Add your estimated amount.',
    f.endDate < f.startDate && 'The end date is before the start date.',
    !f.reason.trim() && 'Tell your manager why it’s needed.',
  ].filter(Boolean) as string[];

  const send = () => {
    setTried(true);
    if (errors.length) return;
    const id = requestPreApproval({
      category: f.category,
      description: f.description.trim(),
      merchant: f.merchant.trim() || undefined,
      city: f.city.trim() || undefined,
      estimate,
      startDate: f.startDate,
      endDate: f.endDate,
      reason: f.reason.trim(),
    });
    setDone(id);
  };

  if (done)
    return (
      <Modal onClose={onClose} title="Request sent" size="sm">
        <div className="py-2 text-center">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-emerald-50 text-emerald-600">
            <Check className="h-6 w-6" />
          </span>
          <p className="mt-3 font-semibold text-slate-900">
            Pre-approval #{preApprovalRef({ id: done })} sent
          </p>
          <p className="mt-1 text-sm text-slate-500">
            Your manager will review it. Once approved, submit the expense as usual — if it matches, it’s
            approved instantly.
          </p>
          <Button className="mt-4 w-full" onClick={onClose}>
            Done
          </Button>
        </div>
      </Modal>
    );

  return (
    <Modal
      onClose={onClose}
      title="Request pre-approval"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send}>Send to manager</Button>
        </div>
      }
    >
      <p className="mb-4 text-sm text-slate-500">
        Not sure an expense will be approved? Ask first. If your manager approves, a matching expense is
        approved automatically when you submit it.
      </p>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field label="Category">
          <Select
            value={f.category}
            onChange={(e) => setF({ ...f, category: e.target.value as ExpenseCategory })}
          >
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <Field label="Estimated amount">
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">
              $
            </span>
            <Input
              inputMode="decimal"
              value={f.estimate}
              onChange={(e) => setF({ ...f, estimate: e.target.value.replace(/[^0-9.,]/g, '') })}
              placeholder="0.00"
              className="pl-7"
            />
          </div>
        </Field>
        <div className="sm:col-span-2">
          <Field label="What is it for?">
            <Input
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              placeholder="Team dinner with the Globex buying committee"
            />
          </Field>
        </div>
        <Field label="Merchant (optional)">
          <Input
            value={f.merchant}
            onChange={(e) => setF({ ...f, merchant: e.target.value })}
            placeholder="Gramercy Tavern"
          />
        </Field>
        <Field label="City (optional)">
          <Input
            value={f.city}
            onChange={(e) => setF({ ...f, city: e.target.value })}
            placeholder="New York"
          />
        </Field>
        <Field label="From">
          <Input
            type="date"
            value={f.startDate}
            onChange={(e) => setF({ ...f, startDate: e.target.value })}
          />
        </Field>
        <Field label="To">
          <Input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} />
        </Field>
        <div className="sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">Why is it needed?</span>
          <TextArea
            value={f.reason}
            onChange={(reason) => setF({ ...f, reason })}
            placeholder="Context your manager needs to say yes."
          />
        </div>
      </div>
      {estimate > 0 && (
        <div className="mt-4 flex items-start gap-2 rounded-xl bg-brand/10 p-3 text-xs text-slate-600">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark dark:text-brand" />
          <span>
            <span className="font-semibold text-slate-800">How matching works:</span> a{' '}
            {f.category.toLowerCase()} expense you submit dated {dateRange(f.startDate, f.endDate)} for up to{' '}
            <span className="font-semibold">{money2(round2(estimate * (1 + tol / 100)))}</span> (your estimate
            + {tol}%) is approved automatically and linked to this request.
          </span>
        </div>
      )}
      {tried && errors.length > 0 && (
        <p className="mt-3 text-sm font-medium text-red-600">{errors.join(' ')}</p>
      )}
    </Modal>
  );
}

/* ---------------- shared card ---------------- */

function PreApprovalSummary({ p, showPerson }: { p: ExpensePreApproval; showPerson?: boolean }) {
  const { userById } = useStore();
  const u = userById(p.userId);
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] font-semibold text-slate-400">#{preApprovalRef(p)}</span>
        <p className="font-semibold text-slate-800">{p.description}</p>
        <PreApprovalStatusBadge p={p} />
      </div>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-slate-400">
        {showPerson && u && (
          <>
            <span className="font-medium text-slate-600">{u.name}</span>·
          </>
        )}
        <span>{p.category}</span>·
        <span className="inline-flex items-center gap-1">
          <Calendar className="h-3 w-3" />
          {dateRange(p.startDate, p.endDate)}
        </span>
        {p.merchant && (
          <>
            · <span>{p.merchant}</span>
          </>
        )}
        {p.city && (
          <>
            · <span>{p.city}</span>
          </>
        )}
      </p>
      <p className="mt-1.5 text-sm text-slate-600">{p.reason}</p>
      {p.managerNote && (
        <p className="mt-1 text-xs text-slate-500">
          <span className="font-semibold">{p.decidedByName ?? 'Manager'}:</span> {p.managerNote}
        </p>
      )}
    </div>
  );
}

/* ---------------- employee: my requests ---------------- */

export function MyPreApprovals({ onUse }: { onUse: (p: ExpensePreApproval) => void }) {
  const { state, activeUser, cancelPreApproval, expenseSettings } = useStore();
  const mine = (state.expensePreApprovals ?? [])
    .filter((p) => p.userId === activeUser.id && p.status !== 'cancelled')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  if (mine.length === 0) return null;
  const tol = expenseSettings.autoApprove.tolerancePct;
  return (
    <section className="mt-6">
      <h2 className="mb-3 font-display text-lg font-bold text-slate-900">My pre-approvals</h2>
      <div className="space-y-3">
        {mine.slice(0, 6).map((p) => {
          const ready = p.status === 'approved' && !p.usedByExpenseId;
          return (
            <Card key={p.id} className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <PreApprovalSummary p={p} />
              <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                <p className="font-display text-lg font-bold text-slate-900">{money2(p.estimate)}</p>
                {ready && (
                  <>
                    <p className="text-xs text-emerald-600">
                      Auto-approves up to {money2(round2(p.estimate * (1 + tol / 100)))}
                    </p>
                    <Button size="sm" onClick={() => onUse(p)}>
                      Add the expense
                    </Button>
                  </>
                )}
                {p.usedByExpenseId && (
                  <Link
                    href={`/app/expenses/${p.usedByExpenseId}`}
                    className="text-xs font-semibold text-brand-dark hover:underline dark:text-brand"
                  >
                    Matched to expense #{expenseRef({ id: p.usedByExpenseId })} →
                  </Link>
                )}
                {(p.status === 'pending' || ready) && (
                  <button
                    onClick={() => cancelPreApproval(p.id)}
                    className="text-xs font-medium text-slate-400 hover:text-red-600"
                  >
                    {p.status === 'pending' ? 'Withdraw request' : 'Cancel pre-approval'}
                  </button>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

/* ---------------- manager: queue ---------------- */

export function PreApprovalQueue({ title = 'Pre-approval requests', sub }: { title?: string; sub?: string }) {
  const { state } = useStore();
  const pending = usePendingPreApprovals();
  // Keep requests decided during this visit on screen with their outcome.
  const [recent, setRecent] = useState<string[]>([]);
  const shown = [
    ...pending,
    ...(state.expensePreApprovals ?? []).filter(
      (p) => recent.includes(p.id) && !pending.some((x) => x.id === p.id)
    ),
  ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  if (shown.length === 0) return null;
  return (
    <section>
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">{title}</h2>
          <p className="text-xs text-slate-500">
            {sub ??
              'Employees asking before they spend. Approving means a matching expense is approved automatically.'}
          </p>
        </div>
        {pending.length > 0 && (
          <span className="shrink-0 whitespace-nowrap">
            <Badge color="amber">{pending.length} waiting</Badge>
          </span>
        )}
      </div>
      <div className="space-y-3">
        {shown.map((p) => (
          <PreApprovalDecisionCard key={p.id} p={p} onDecided={() => setRecent((r) => [...r, p.id])} />
        ))}
      </div>
    </section>
  );
}

function PreApprovalDecisionCard({ p, onDecided }: { p: ExpensePreApproval; onDecided: () => void }) {
  const { userById, decidePreApproval, expenseSettings, state } = useStore();
  const u = userById(p.userId);
  const [mode, setMode] = useState<null | 'decline'>(null);
  const [note, setNote] = useState('');
  const [done, setDone] = useState<null | 'approved' | 'declined'>(null);
  const tol = expenseSettings.autoApprove.tolerancePct;
  // Same-category history helps the call: what did this person spend last time?
  const past = state.expenses.filter(
    (e) =>
      e.userId === p.userId &&
      e.category === p.category &&
      (e.status === 'approved' || e.status === 'reimbursed')
  );
  const avg = past.length ? past.reduce((s, e) => s + e.amount, 0) / past.length : 0;

  return (
    <Card className={cn(done && 'opacity-70')}>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="flex min-w-0 flex-1 gap-3">
          <Avatar name={u?.name ?? '?'} />
          <PreApprovalSummary p={p} showPerson />
        </div>
        <div className="shrink-0 sm:w-56 sm:text-right">
          <p className="text-xs text-slate-400">Estimate</p>
          <p className="font-display text-2xl font-bold text-slate-900">{money2(p.estimate)}</p>
          <p className="text-xs text-slate-400">
            matches up to {money2(round2(p.estimate * (1 + tol / 100)))}
          </p>
          <p className="text-xs text-slate-400">requested {timeAgo(p.createdAt)}</p>
          {past.length > 0 && (
            <p className="mt-1 text-xs text-slate-500">
              {u?.name.split(' ')[0]}’s avg {p.category.toLowerCase()} expense: {money(Math.round(avg))}
            </p>
          )}
        </div>
      </div>

      {done ? (
        <p
          className={cn(
            'mt-4 flex items-center gap-1.5 text-sm font-semibold',
            done === 'approved' ? 'text-emerald-600' : 'text-slate-500'
          )}
        >
          <Check className="h-4 w-4" />{' '}
          {done === 'approved'
            ? `Approved — ${u?.name.split(' ')[0] ?? 'they'}’ll be auto-approved when the expense comes in.`
            : 'Declined — they’ll see your note.'}
        </p>
      ) : mode === 'decline' ? (
        <div className="mt-4 rounded-xl bg-slate-50 p-3">
          <p className="mb-1.5 text-sm font-medium text-slate-700">
            Reason for declining <span className="text-red-500">*</span>
          </p>
          <TextArea
            value={note}
            onChange={setNote}
            rows={2}
            autoFocus
            placeholder="Let them know why, or what would work instead…"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setMode(null)}>
              Back
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={!note.trim()}
              onClick={() => {
                decidePreApproval(p.id, false, note.trim());
                onDecided();
                setDone('declined');
              }}
            >
              Decline request
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-1.5 text-xs text-slate-400">
            <Shield className="h-3.5 w-3.5" /> Approving pre-authorizes a {p.category.toLowerCase()} expense
            in this window.
          </p>
          <div className="flex gap-2">
            <Button variant="danger" size="sm" onClick={() => setMode('decline')}>
              Decline
            </Button>
            <Button
              size="sm"
              onClick={() => {
                decidePreApproval(p.id, true, note.trim() || undefined);
                onDecided();
                setDone('approved');
              }}
            >
              <Check className="h-4 w-4" /> Approve in advance
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
