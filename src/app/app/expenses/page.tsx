'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useStore } from '@/lib/store';
import { Button, EmptyState, PageHeader, Select, StatCard, cn } from '@/components/app/ui';
import { money2, todayISO, uid } from '@/lib/format';
import { ACCOUNTING_IDS } from '@/lib/seed';
import { Calendar, Check, Globe, Receipt, Shield, Sparkles } from '@/components/icons';
import type { ExpenseCategory, ExpenseDraft, ExpenseDraftData, ExpensePreApproval } from '@/lib/types';
import { parseAmount } from '@/lib/expenseRules';
import { formatMoney } from '@/lib/fx';
import { ExpenseEditor, type EditorSubmitResult } from '@/components/app/expenses/ExpenseEditor';
import { ExpenseList } from '@/components/app/expenses/ExpenseList';
import { ExpensePolicyGuide } from '@/components/app/expenses/ExpensePolicyGuide';
import {
  MyPreApprovals,
  PreApprovalQueue,
  PreApprovalRequestModal,
} from '@/components/app/expenses/PreApprovals';
import { timeAgo } from '@/components/app/expenses/ExpenseBits';
import { useExpenseScope } from '@/components/app/expenses/useExpenseScope';

type EditorState = {
  key: string;
  draft?: ExpenseDraft;
  initial?: Partial<ExpenseDraftData>;
  autoScan?: boolean;
};

type StatusFilter = 'all' | 'submitted' | 'auto' | 'approved' | 'rejected' | 'reimbursed';

export default function ExpensesPage() {
  const { state, activeUser, fullAccess, syncAllApproved, deleteExpenseDraft } = useStore();
  const { isAdmin, teamUsers, canReview } = useExpenseScope();

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [toast, setToast] = useState<EditorSubmitResult | null>(null);
  const [preReq, setPreReq] = useState(false);
  const [guide, setGuide] = useState(false);
  const [expDept, setExpDept] = useState<'all' | string>('all');
  const [expPerson, setExpPerson] = useState<'all' | string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const openEditor = (p: Omit<EditorState, 'key'> = {}) => setEditor({ key: uid('ed'), ...p });

  // Deep links from the active-trip quick actions: ?new=1 opens the form,
  // ?scan=1 opens the scanner, ?trip=<bookingId> ties it to a trip.
  const params = useSearchParams();
  const handledParams = useRef(false);
  useEffect(() => {
    if (handledParams.current) return;
    const trip = params.get('trip') || '';
    const wantScan = params.get('scan') === '1';
    const wantNew = params.get('new') === '1';
    const cat = params.get('cat') as ExpenseCategory | null;
    const ctx = params.get('ctx') || '';
    if (trip || wantScan || wantNew) {
      handledParams.current = true;
      const tripB = state.bookings.find((b) => b.id === trip);
      openEditor({
        autoScan: wantScan,
        initial: {
          ...(trip ? { tripId: trip } : {}),
          ...(tripB?.destination ? { city: tripB.destination } : {}),
          ...(cat ? { category: cat } : {}),
          ...(ctx ? { note: ctx.charAt(0).toUpperCase() + ctx.slice(1) } : {}),
        },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const accounting = state.integrations.find(
    (i) => ACCOUNTING_IDS.includes(i.id) && i.status === 'connected'
  );
  const showPosting = isAdmin && !!accounting;

  const teamDepartments = useMemo(
    () => Array.from(new Set(teamUsers.map((u) => u.department).filter(Boolean))).sort(),
    [teamUsers]
  );
  const userDept = (id: string) => state.users.find((u) => u.id === id)?.department;

  const scoped = isAdmin
    ? state.expenses.filter((e) => {
        if (!fullAccess && !teamUsers.some((u) => u.id === e.userId)) return false;
        if (expDept !== 'all' && userDept(e.userId) !== expDept) return false;
        if (expPerson !== 'all' && e.userId !== expPerson) return false;
        return true;
      })
    : state.expenses.filter((e) => e.userId === activeUser.id);

  const visible = scoped
    .filter((e) => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'auto') return !!e.autoApproved;
      if (statusFilter === 'approved') return e.status === 'approved' && !e.autoApproved;
      return e.status === statusFilter;
    })
    // Waiting-for-review first, then newest.
    .sort((a, b) => {
      const pa = a.status === 'submitted' ? 0 : 1;
      const pb = b.status === 'submitted' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.date < b.date ? 1 : -1;
    });

  const submitted = scoped.filter((e) => e.status === 'submitted');
  const pendingTotal = submitted.reduce((s, e) => s + e.amount, 0);
  const approved = scoped.filter((e) => e.status === 'approved' || e.status === 'reimbursed');
  const approvedTotal = approved.reduce((s, e) => s + e.amount, 0);
  const autoCount = approved.filter((e) => e.autoApproved).length;
  const postable = scoped.filter((e) => (e.status === 'approved' || e.status === 'reimbursed') && !e.synced);

  const myDrafts = (state.expenseDrafts ?? [])
    .filter((d) => d.userId === activeUser.id)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  const startFromPreApproval = (p: ExpensePreApproval) => {
    const t = todayISO();
    const date = t < p.startDate ? p.startDate : t > p.endDate ? p.endDate : t;
    openEditor({
      initial: {
        category: p.category,
        merchant: p.merchant ?? '',
        city: p.city ?? '',
        date,
        note: p.description,
      },
    });
  };

  return (
    <div>
      <PageHeader
        title="Expenses"
        subtitle={
          isAdmin
            ? 'Review what your team submits — in-policy expenses can approve themselves.'
            : 'Scan it, explain it if needed, get reimbursed. Everything autosaves.'
        }
        actions={
          <>
            <Button variant="outline" onClick={() => setPreReq(true)} className="hidden sm:inline-flex">
              <Calendar className="h-4 w-4" /> Request pre-approval
            </Button>
            <Button onClick={() => openEditor()}>Add expense</Button>
          </>
        }
      />

      {toast && (
        <div
          className={cn(
            'mb-5 flex flex-col gap-2 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between',
            toast.autoApproved ? 'border-brand/40 bg-brand/10' : 'border-emerald-200 bg-emerald-50'
          )}
        >
          <div className="flex items-start gap-2.5">
            {toast.autoApproved ? (
              <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-brand-dark dark:text-brand" />
            ) : (
              <Check className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            )}
            <div className="text-sm">
              <p className="font-semibold text-slate-900">
                {toast.autoApproved ? 'Auto-approved' : 'Submitted for review'} — {toast.merchant} ·{' '}
                {money2(toast.amount)}
              </p>
              <p className="text-slate-600">
                {toast.autoApproved
                  ? toast.autoApproved.rule
                  : 'Your manager has everything they need — receipt, items and explanations.'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Link
              href={`/app/expenses/${toast.id}`}
              className="rounded-lg px-3 py-1.5 text-sm font-semibold text-brand-dark hover:bg-white/60 dark:text-brand"
            >
              View
            </Link>
            <Button size="sm" variant="ghost" onClick={() => setToast(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Awaiting review" value={submitted.length} />
        <StatCard label="Pending amount" value={money2(pendingTotal)} />
        <StatCard
          accent
          label="Approved"
          value={money2(approvedTotal)}
          sub={autoCount ? `${autoCount} auto-approved` : undefined}
        />
      </div>

      {/* quick actions */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          icon={<Sparkles className="h-5 w-5" />}
          title="Scan a receipt"
          sub="Every item read for you."
          onClick={() => openEditor({ autoScan: true })}
          primary
        />
        <Tile
          icon={<Receipt className="h-5 w-5" />}
          title={state.expenseSettings?.requireScan ? 'Enter manually' : 'Attach or enter manually'}
          sub={
            state.expenseSettings?.requireScan ? 'Itemize it yourself.' : 'Photo/PDF receipt, no scanning.'
          }
          onClick={() => openEditor()}
        />
        <Tile
          icon={<Calendar className="h-5 w-5" />}
          title="Request pre-approval"
          sub="Ask before you spend."
          onClick={() => setPreReq(true)}
        />
        <Tile
          icon={<Shield className="h-5 w-5" />}
          title="Expense policy"
          sub="Allowances, limits & rules."
          onClick={() => setGuide(true)}
        />
      </div>

      {/* drafts */}
      {myDrafts.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Drafts · autosaved
          </h2>
          <div className="space-y-2">
            {myDrafts.map((d) => {
              const amt = parseAmount(d.data.amount);
              const items = d.data.lineItems.filter((li) => li.description || li.total).length;
              return (
                <div
                  key={d.id}
                  className="flex flex-col gap-2 rounded-xl border border-dashed border-slate-300 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-semibold text-slate-800">
                      {d.data.merchant || 'Untitled expense'}
                      {amt > 0 && (
                        <span className="ml-2 font-normal text-slate-500">
                          {formatMoney(amt, d.data.currency || state.company.currency || 'USD')}
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-400">
                      {d.data.category}
                      {items ? ` · ${items} item${items === 1 ? '' : 's'}` : ''}
                      {d.data.receiptImage || d.data.receiptKind ? ' · receipt attached' : ''} · saved{' '}
                      {timeAgo(d.updatedAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="ghost" onClick={() => deleteExpenseDraft(d.id)}>
                      Discard
                    </Button>
                    <Button size="sm" onClick={() => openEditor({ draft: d })}>
                      Resume
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* manager: pre-approval requests */}
      {isAdmin && (
        <div className="mt-8">
          <PreApprovalQueue />
        </div>
      )}

      <MyPreApprovals onUse={startFromPreApproval} />

      {showPosting && accounting && (
        <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-brand/30 bg-brand/8 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand/15 text-brand-dark">
              <Globe className="h-5 w-5" />
            </span>
            <div className="text-sm">
              <p className="font-semibold text-slate-800">Posting to {accounting.name}</p>
              <p className="text-slate-500">
                Approved expenses post to the right GL code automatically — no receipts chased.
              </p>
            </div>
          </div>
          <Button size="sm" onClick={syncAllApproved} disabled={postable.length === 0}>
            {postable.length ? `Post ${postable.length} approved` : 'All posted'}
          </Button>
        </div>
      )}

      {/* filters */}
      <div className="mt-8 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-display text-lg font-bold text-slate-900">
          {isAdmin ? 'Team expenses' : 'My expenses'}
        </h2>
        <Select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          className="w-auto sm:w-44"
        >
          <option value="all">All statuses</option>
          <option value="submitted">Awaiting review</option>
          <option value="auto">Auto-approved</option>
          <option value="approved">Approved by manager</option>
          <option value="rejected">Rejected</option>
          <option value="reimbursed">Reimbursed</option>
        </Select>
        {isAdmin && fullAccess && (
          <Select value={expDept} onChange={(e) => setExpDept(e.target.value)} className="w-auto sm:w-40">
            <option value="all">All sub-teams</option>
            {teamDepartments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
        )}
        {isAdmin && (
          <Select value={expPerson} onChange={(e) => setExpPerson(e.target.value)} className="w-auto sm:w-44">
            <option value="all">Everyone</option>
            {teamUsers
              .filter((u) => expDept === 'all' || u.department === expDept)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
          </Select>
        )}
        {(expDept !== 'all' || expPerson !== 'all' || statusFilter !== 'all') && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setExpDept('all');
              setExpPerson('all');
              setStatusFilter('all');
            }}
          >
            Clear
          </Button>
        )}
      </div>

      <div className="mt-3">
        {visible.length === 0 ? (
          <EmptyState
            title={scoped.length ? 'Nothing matches these filters' : 'No expenses yet'}
            sub={
              scoped.length
                ? 'Try another status or person.'
                : 'Scan a receipt or add your first expense to get started.'
            }
          />
        ) : (
          <ExpenseList
            expenses={visible}
            showPerson={isAdmin}
            showPosting={showPosting}
            canReview={canReview}
          />
        )}
      </div>

      {editor && (
        <ExpenseEditor
          key={editor.key}
          draft={editor.draft}
          initial={editor.initial}
          autoScan={editor.autoScan}
          onClose={() => setEditor(null)}
          onSubmitted={(r) => {
            setEditor(null);
            setToast(r);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      )}
      {preReq && <PreApprovalRequestModal onClose={() => setPreReq(false)} />}
      {guide && <ExpensePolicyGuide onClose={() => setGuide(false)} />}
    </div>
  );
}

function Tile({
  icon,
  title,
  sub,
  onClick,
  primary,
}: {
  icon: React.ReactNode;
  title: string;
  sub: string;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex items-start gap-3 rounded-2xl border bg-white p-4 text-left transition hover:shadow-sm',
        primary ? 'border-brand/40 hover:border-brand' : 'border-slate-200 hover:border-brand/40'
      )}
    >
      <span
        className={cn(
          'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
          primary ? 'bg-brand text-navy-deep' : 'bg-brand/10 text-brand-dark dark:text-brand'
        )}
      >
        {icon}
      </span>
      <span>
        <span className="block text-sm font-semibold text-slate-800">{title}</span>
        <span className="block text-xs text-slate-400">{sub}</span>
      </span>
    </button>
  );
}
