'use client';

import { MoneyInput } from '@/components/app/MoneyInput';
import { useState } from 'react';
import { useStore } from '@/lib/store';
import {
  Button,
  Card,
  PageHeader,
  ProgressBar,
  StatCard,
} from '@/components/app/ui';
import { money, pct } from '@/lib/format';
import { AllocationSummary, OverrunModal } from '@/components/app/BudgetAllocation';
import {
  checkChildOverrun,
  checkCompanyBelowDepartments,
  type AllocationTrim,
  type OverrunCheck,
} from '@/lib/budgetAllocation';
import { companyTimeZone } from '@/lib/dates';
import { budgetWindow } from '@/lib/budgetPeriod';
import type { Budget } from '@/lib/types';

/** A budget save waiting on the over-allocation prompt. */
interface PendingSave {
  check: OverrunCheck;
  save: (limit: number) => void;
  applyTrims: (trims: AllocationTrim[]) => void;
}

function BudgetRow({
  id,
  label,
  limit,
  spent,
  period,
  onSave,
}: {
  id: string;
  label: string;
  limit: number;
  spent: number;
  /** The budget period the spend covers, e.g. "2026" or "November 2026". */
  period: string;
  onSave: (id: string, limit: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(limit));
  const unset = limit <= 0;
  const over = !unset && spent > limit;
  const save = () => {
    onSave(id, Math.max(0, Number(draft) || 0));
    setEditing(false);
  };
  const nearly = limit > 0 && spent / limit > 0.8;

  return (
    <div className="py-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div>
          <p className="font-medium text-slate-800">{label}</p>
          <p className="text-xs text-slate-400">
            {money(spent)} spent in {period} ·{' '}
            {unset ? 'no budget set yet' : `${pct(spent / limit)} of budget`}
          </p>
        </div>
        {editing ? (
          <div className="flex items-center gap-2">
            <MoneyInput
              value={draft === '' ? '' : Number(draft)}
              onValueChange={(n) => setDraft(n === undefined ? '' : String(n))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') save();
                if (e.key === 'Escape') setEditing(false);
              }}
              autoFocus
              placeholder="0"
              wrapperClassName="w-36"
            />
            <Button
              size="sm"
              onClick={save}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            {unset ? (
              <span className="text-sm font-medium text-slate-400">Not set</span>
            ) : (
              <span className="font-display text-lg font-bold text-slate-900">
                {money(limit)}
              </span>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(unset ? '' : String(limit));
                setEditing(true);
              }}
            >
              {unset ? 'Set' : 'Edit'}
            </Button>
          </div>
        )}
      </div>
      <ProgressBar
        value={spent}
        max={limit}
        tone={over ? 'red' : nearly ? 'amber' : 'brand'}
      />
    </div>
  );
}

export default function BudgetsPage() {
  const { state, activeUser, fullAccess, spentForScope, updateBudgetLimit, setScopedBudget, companySpend } =
    useStore();

  // Full-access viewers (owner, finance, or any role/department the company
  // grants) see and manage the whole company. A team manager sees the company
  // T&E (read-only context) and manages only their own team.
  const myDept = activeUser.department;

  const company = state.budgets.find((b) => b.scope === 'company');
  const companyLimit = company?.limit ?? 0;
  // Spend is counted per budget period (company time zone), never all-time.
  const tz = companyTimeZone(state.company);
  const periodLabel = (p: Budget['period'] | undefined) => budgetWindow(p ?? 'year', Date.now(), tz).label;
  const companyPeriod = periodLabel(company?.period);

  // Departments with active people, plus any department that already has a
  // budget (e.g. one whose only member is still invited) — otherwise that budget
  // shows on the dashboard but can't be found or edited here.
  const allDepts = Array.from(
    new Set([
      ...state.users.filter((u) => u.status === 'active').map((u) => u.department),
      ...state.budgets.filter((b) => b.scope === 'department').map((b) => b.refId),
    ].filter((d): d is string => !!d))
  ).sort();
  const shownDepts = fullAccess ? allDepts : [myDept];

  // Every active employee in scope — so budgets can be set even for people who
  // don't have one yet.
  const employees = state.users.filter(
    (u) => u.status === 'active' && (fullAccess || u.department === myDept)
  );
  const budgetForUser = (uid: string) =>
    state.budgets.find((b) => b.scope === 'employee' && b.refId === uid);
  const budgetForDept = (d: string) =>
    state.budgets.find((b) => b.scope === 'department' && b.refId === d);

  // Smart allocation: before saving a budget that would over-allocate its
  // parent (departments > company, or a team's employees > their department),
  // prompt with a recommended figure instead of silently saving.
  const [pending, setPending] = useState<PendingSave | null>(null);
  const deptBudgets = state.budgets.filter((b) => b.scope === 'department' && !!b.refId);
  const deptPeers = (except?: string) =>
    deptBudgets
      .filter((b) => b.refId !== except && b.limit > 0)
      .map((b) => ({
        id: b.refId as string,
        label: b.label || (b.refId as string),
        limit: b.limit,
        spent: spentForScope('department', b.refId),
      }));
  const trimDepartments = (trims: AllocationTrim[]) =>
    trims.forEach((t) => setScopedBudget('department', t.id, t.after, t.label));

  const saveDept = (d: string, limit: number) => {
    const save = (v: number) => setScopedBudget('department', d, v, d);
    const check = checkChildOverrun({
      parentLabel: 'company',
      parentLimit: companyLimit,
      childLabel: d,
      proposed: limit,
      spent: spentForScope('department', d),
      others: deptPeers(d),
    });
    if (check) setPending({ check, save, applyTrims: trimDepartments });
    else save(limit);
  };

  const saveEmployee = (uid: string, name: string, dept: string, limit: number) => {
    const save = (v: number) => setScopedBudget('employee', uid, v, name);
    const deptLimit = budgetForDept(dept)?.limit ?? 0;
    const peers = state.budgets
      .filter((b) => b.scope === 'employee' && b.refId && b.refId !== uid && b.limit > 0)
      .filter((b) => state.users.find((u) => u.id === b.refId)?.department === dept)
      .map((b) => ({
        id: b.refId as string,
        label: state.users.find((u) => u.id === b.refId)?.name ?? b.label,
        limit: b.limit,
        spent: spentForScope('employee', b.refId),
      }));
    const check = checkChildOverrun({
      parentLabel: `${dept} department`,
      parentLimit: deptLimit,
      childLabel: name,
      proposed: limit,
      spent: spentForScope('employee', uid),
      others: peers,
    });
    if (check)
      setPending({
        check,
        save,
        applyTrims: (trims) => trims.forEach((t) => setScopedBudget('employee', t.id, t.after, t.label)),
      });
    else save(limit);
  };

  const saveCompany = (id: string, limit: number) => {
    const save = (v: number) => updateBudgetLimit(id, v);
    const check = checkCompanyBelowDepartments({
      companyLabel: 'company',
      proposed: limit,
      spent: companySpend,
      departments: deptPeers(),
    });
    if (check) setPending({ check, save, applyTrims: trimDepartments });
    else save(limit);
  };

  return (
    <div>
      <PageHeader
        title="Budgets"
        subtitle={
          fullAccess
            ? 'Set the ceilings. HeyVacay keeps spend under them automatically.'
            : `Manage ${myDept}'s budgets. Company T&E is shown for context.`
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Company budget" value={money(companyLimit)} sub="Annual travel & expense" />
        <StatCard
          label="Committed"
          value={money(companySpend)}
          sub={`${companyPeriod} · ${pct(companyLimit > 0 ? companySpend / companyLimit : 0)} used`}
        />
        <StatCard
          accent
          label="Remaining"
          value={money(Math.max(0, companyLimit - companySpend))}
          sub="Across all departments"
        />
      </div>

      {company && (
        <Card className="mt-6">
          <h2 className="mb-1 font-display text-lg font-bold text-slate-900">
            Company budget{!fullAccess && ' (view only)'}
          </h2>
          {fullAccess ? (
            <div className="divide-y divide-slate-100">
              <BudgetRow
                id={company.id}
                label={company.label}
                limit={company.limit}
                spent={companySpend}
                period={companyPeriod}
                onSave={saveCompany}
              />
            </div>
          ) : (
            <div className="py-3">
              <p className="text-sm text-slate-500">
                {money(companySpend)} spent in {companyPeriod} of {money(companyLimit)} ·{' '}
                {pct(companyLimit > 0 ? companySpend / companyLimit : 0)}
              </p>
              <div className="mt-2">
                <ProgressBar value={companySpend} max={companyLimit} tone="brand" />
              </div>
            </div>
          )}
        </Card>
      )}

      <AllocationSummary
        companyLimit={companyLimit}
        departments={deptBudgets.map((b) => ({ label: b.label || (b.refId as string), limit: b.limit }))}
      />

      <Card className="mt-6">
        <h2 className="mb-1 font-display text-lg font-bold text-slate-900">
          {fullAccess ? 'By department' : 'Your team'}
        </h2>
        <div className="divide-y divide-slate-100">
          {shownDepts.map((d) => {
            const b = budgetForDept(d);
            return (
              <BudgetRow
                key={d}
                id={b?.id ?? `dept:${d}`}
                label={d}
                limit={b?.limit ?? 0}
                spent={spentForScope('department', d)}
                period={periodLabel(b?.period)}
                onSave={(_id, limit) => saveDept(d, limit)}
              />
            );
          })}
        </div>
      </Card>

      <Card className="mt-6">
        <h2 className="mb-1 font-display text-lg font-bold text-slate-900">
          Per employee
        </h2>
        <p className="mb-1 text-xs text-slate-400">
          Every {fullAccess ? 'employee' : `${myDept} teammate`} — set a budget inline, even if they
          don&apos;t have one yet.
        </p>
        <div className="divide-y divide-slate-100">
          {employees.map((u) => {
            const b = budgetForUser(u.id);
            return (
              <BudgetRow
                key={u.id}
                id={b?.id ?? `user:${u.id}`}
                label={`${u.name} · ${u.department}`}
                limit={b?.limit ?? 0}
                spent={spentForScope('employee', u.id)}
                period={periodLabel(b?.period)}
                onSave={(_id, limit) => saveEmployee(u.id, u.name, u.department, limit)}
              />
            );
          })}
        </div>
      </Card>

      {pending && (
        <OverrunModal
          check={pending.check}
          onCancel={() => setPending(null)}
          onSaveAnyway={() => {
            pending.save(pending.check.proposed);
            setPending(null);
          }}
          onUseRecommended={(v) => {
            pending.save(v);
            setPending(null);
          }}
          onTrim={(trims) => {
            pending.applyTrims(trims);
            pending.save(pending.check.proposed);
            setPending(null);
          }}
        />
      )}
    </div>
  );
}
