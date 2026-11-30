'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MessageSquareText } from 'lucide-react';
import { useStore } from '@/lib/store';
import { Button, Card, Select, cn } from '@/components/app/ui';
import { Check, Globe, MapPin, Receipt, Shield, Sparkles } from '@/components/icons';
import { money, uid } from '@/lib/format';
import type {
  Expense,
  ExpenseCategory,
  ExpenseCityRule,
  ExpenseSettings,
  Policy,
  PolicyAction,
  PolicyType,
} from '@/lib/types';
import {
  EXPENSE_CATEGORIES,
  decideAutoApproval,
  explanationRuleText,
  itemizationRuleText,
} from '@/lib/expenseRules';

/* ---------------- category caps (Policy records) ---------------- */

export const EXPENSE_CAP_META: {
  type: PolicyType;
  label: string;
  unit: string;
  default: number;
  name: string;
}[] = [
  { type: 'max_meal_daily', label: 'Meals over', unit: 'per person / day', default: 100, name: 'Meals cap' },
  { type: 'max_dinner', label: 'Dinner over', unit: 'per person', default: 75, name: 'Dinner cap' },
  {
    type: 'max_client_meal',
    label: 'Client meals over',
    unit: 'per person',
    default: 150,
    name: 'Client meal cap',
  },
  { type: 'max_car_daily', label: 'Car rental over', unit: 'per day', default: 90, name: 'Car rental cap' },
  {
    type: 'max_ground_transport',
    label: 'Taxi / rideshare over',
    unit: 'per ride',
    default: 60,
    name: 'Ground transport cap',
  },
  {
    type: 'max_expense_other',
    label: 'Any other expense over',
    unit: '',
    default: 250,
    name: 'Other expense cap',
  },
  {
    type: 'receipt_required_over',
    label: 'Receipt required over',
    unit: '',
    default: 25,
    name: 'Receipt required',
  },
];

/** Enabled caps as plain sentences (for employees and the PDF). */
export function expenseCapSentences(policies: Policy[]): string[] {
  return policies
    .filter((p) => p.enabled && p.type !== 'receipt_required_over')
    .map((p) => {
      const m = EXPENSE_CAP_META.find((x) => x.type === p.type);
      if (!m) return null;
      const verb =
        p.action === 'block' ? 'is out of policy' : p.action === 'approve' ? 'needs approval' : 'is flagged';
      return `${m.label} ${money(Number(p.value))}${m.unit ? ` ${m.unit}` : ''} ${verb}.`;
    })
    .filter((x): x is string => !!x);
}

const ACTIONS: { value: PolicyAction; label: string }[] = [
  { value: 'warn', label: 'Flag it' },
  { value: 'approve', label: 'Needs approval' },
  { value: 'block', label: 'Out of policy' },
];

/* ---------------- small controls ---------------- */

function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors',
        on ? 'bg-brand' : 'bg-slate-200 dark:bg-slate-600'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
          on ? 'left-[22px]' : 'left-0.5'
        )}
      />
    </button>
  );
}

/** Number input that commits on blur / Enter (so team-admin edits aren't one request per keystroke). */
function Num({
  value,
  onCommit,
  prefix = '$',
  suffix,
  width = 'w-20',
  placeholder,
  disabled,
}: {
  value: number | null | undefined;
  onCommit: (n: number | null) => void;
  prefix?: string;
  suffix?: string;
  width?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(value == null ? '' : String(value));
  useEffect(() => setText(value == null ? '' : String(value)), [value]);
  const commit = () => {
    const t = text.trim();
    const n = t === '' ? null : Math.max(0, Number(t.replace(/[$,]/g, '')));
    if (n !== null && !Number.isFinite(n)) return setText(value == null ? '' : String(value));
    if (n !== (value ?? null)) onCommit(n);
  };
  return (
    <span className="inline-flex items-center gap-1 align-middle">
      {prefix && <span className="text-slate-500">{prefix}</span>}
      <input
        inputMode="decimal"
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        className={cn(
          width,
          'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-sm font-semibold text-slate-900 outline-none placeholder:font-normal placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/25 disabled:opacity-50'
        )}
      />
      {suffix && <span className="text-slate-500">{suffix}</span>}
    </span>
  );
}

function Row({
  children,
  right,
  sub,
  muted,
}: {
  children: ReactNode;
  right?: ReactNode;
  sub?: ReactNode;
  muted?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-slate-200 p-3.5 sm:flex-row sm:items-center sm:justify-between',
        muted && 'opacity-60'
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-sm text-slate-700">{children}</div>
        {sub && <p className="mt-1 text-xs text-slate-400">{sub}</p>}
      </div>
      {right && <div className="flex shrink-0 items-center gap-3">{right}</div>}
    </div>
  );
}

function Panel({
  icon,
  title,
  sub,
  children,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  children: ReactNode;
}) {
  return (
    <div className="border-t border-slate-100 pt-5 first:border-0 first:pt-0">
      <div className="mb-3 flex items-start gap-2.5">
        <span className="mt-0.5 text-brand-dark dark:text-brand">{icon}</span>
        <div>
          <h3 className="font-display text-base font-bold text-slate-900">{title}</h3>
          <p className="text-xs text-slate-500">{sub}</p>
        </div>
      </div>
      <div className="space-y-2.5">{children}</div>
    </div>
  );
}

/* ---------------- main section ---------------- */

/**
 * The Expenses section of the Policies page: auto-approval, category caps,
 * city allowances & special city rules, receipts/itemization and
 * explanations — all in plain English, edited in place.
 */
export function ExpensePolicySettings() {
  const { state, isSuperAdmin, changePolicy, updateExpenseSettings, expenseSettings: s } = useStore();
  const [requested, setRequested] = useState<string | null>(null);
  const note = (r: 'applied' | 'requested', what: string) => {
    if (r === 'requested') {
      setRequested(what);
      window.setTimeout(() => setRequested((cur) => (cur === what ? null : cur)), 6000);
    }
  };
  const commit = (patch: Partial<ExpenseSettings>, summary: string) =>
    note(updateExpenseSettings(patch, `Expense policy: ${summary}`), summary);

  // Category caps live in the shared Policy list (same approval loop).
  const caps = state.policies.filter((p) => EXPENSE_CAP_META.some((m) => m.type === p.type));
  const pName = (id: string) => state.policies.find((p) => p.id === id)?.name ?? 'policy';
  const toggleCap = (id: string) =>
    note(changePolicy({ kind: 'toggle', id }, `Toggle “${pName(id)}”`), pName(id));
  const updateCap = (id: string, patch: Partial<Omit<Policy, 'id'>>) =>
    note(changePolicy({ kind: 'update', id, patch }, `Update “${pName(id)}”`), pName(id));
  const removeCap = (id: string) =>
    note(changePolicy({ kind: 'remove', id }, `Remove “${pName(id)}”`), pName(id));
  const addCap = (m: (typeof EXPENSE_CAP_META)[number]) =>
    note(
      changePolicy(
        {
          kind: 'add',
          policy: { name: m.name, type: m.type, value: m.default, action: 'warn', enabled: true },
        },
        `Add policy “${m.name}”`
      ),
      m.name
    );

  const a = s.autoApprove;
  const setAuto = (p: Partial<ExpenseSettings['autoApprove']>, summary: string) =>
    commit({ autoApprove: { ...a, ...p } }, summary);
  const setExp = (p: Partial<ExpenseSettings['explanations']>, summary: string) =>
    commit({ explanations: { ...s.explanations, ...p } }, summary);
  const setCityRule = (id: string, p: Partial<ExpenseCityRule>, summary: string) =>
    commit({ cityRules: s.cityRules.map((r) => (r.id === id ? { ...r, ...p } : r)) }, summary);

  const [newCity, setNewCity] = useState('');
  const [newHigh, setNewHigh] = useState('');

  // Live examples of what the auto-approval rules do right now.
  const examples = useMemo(() => {
    const base = {
      id: 'ex_demo',
      userId: '_',
      status: 'submitted' as const,
      hasReceipt: true,
      date: '2026-01-01',
    };
    const samples: (Expense & { label: string })[] = [
      {
        ...base,
        label: '$42 Uber in Chicago',
        merchant: 'Uber',
        category: 'Ground transport',
        amount: 42,
        city: 'Chicago',
      },
      {
        ...base,
        label: '$58 lunch in Austin',
        merchant: 'Lunch',
        category: 'Meals',
        amount: 58,
        city: 'Austin',
      },
      {
        ...base,
        label: '$180 client dinner in New York',
        merchant: 'Dinner',
        category: 'Meals',
        amount: 180,
        city: 'New York',
      },
      {
        ...base,
        label: '$35 supplies, no receipt',
        merchant: 'Office',
        category: 'Supplies',
        amount: 35,
        hasReceipt: false,
      },
    ];
    return samples.map((x) => ({
      label: x.label,
      d: decideAutoApproval(x, { policies: state.policies, expenseSettings: s, expensePreApprovals: [] }),
    }));
  }, [state.policies, s]);

  return (
    <Card id="expense-policy">
      <div className="mb-5 flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand-dark">
          <Receipt className="h-5 w-5" />
        </span>
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">Expenses</h2>
          <p className="text-sm text-slate-400">
            What sails through automatically, what needs a manager, and what employees must add — by category
            and by city.
          </p>
        </div>
      </div>

      {!isSuperAdmin && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
          <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Your changes here are sent to a super admin for approval before they apply.
        </p>
      )}
      {requested && (
        <p className="mb-4 flex items-center gap-2 rounded-xl border border-brand/30 bg-brand/10 p-3 text-sm font-medium text-brand-dark dark:text-brand">
          <Check className="h-4 w-4" /> Change to {requested} sent for approval.
        </p>
      )}

      <div className="space-y-6">
        {/* ---- auto-approval ---- */}
        <Panel
          icon={<Sparkles className="h-5 w-5" />}
          title="Auto-approval"
          sub="In-policy expenses under your limit are approved instantly and clearly marked “Auto-approved” with the rule that approved them."
        >
          <Row
            muted={!a.enabled}
            right={
              <Toggle
                label="Auto-approve"
                on={a.enabled}
                onClick={() =>
                  setAuto(
                    { enabled: !a.enabled },
                    a.enabled ? 'turn off auto-approval' : 'turn on auto-approval'
                  )
                }
              />
            }
            sub="Fully in policy = no cap, per-diem or receipt flags, and items that add up."
          >
            <span>Auto-approve expenses that are fully in policy, up to</span>
            <Num
              value={a.maxAmount}
              onCommit={(n) => setAuto({ maxAmount: n ?? 0 }, `auto-approve limit $${n ?? 0}`)}
            />
            <span>each</span>
          </Row>
          <Row
            muted={!a.enabled}
            right={
              <Toggle
                label="Require receipt"
                on={a.requireReceipt}
                onClick={() =>
                  setAuto({ requireReceipt: !a.requireReceipt }, 'auto-approve receipt requirement')
                }
              />
            }
          >
            <span>Only when a receipt is attached</span>
          </Row>

          <details className="group rounded-xl border border-slate-200">
            <summary className="flex cursor-pointer list-none items-center justify-between p-3.5 text-sm font-medium text-slate-700">
              <span>Different limits per category</span>
              <span className="text-xs text-slate-400 group-open:hidden">
                {Object.keys(a.categoryMax ?? {}).length
                  ? `${Object.keys(a.categoryMax ?? {}).length} set`
                  : 'Optional'}
              </span>
              <span className="hidden text-xs text-slate-400 group-open:inline">Hide</span>
            </summary>
            <div className="space-y-2 border-t border-slate-100 p-3.5">
              {EXPENSE_CATEGORIES.map((c) => {
                const v = a.categoryMax?.[c];
                const mode = v === null ? 'never' : v === undefined ? 'default' : 'custom';
                const setCat = (next: number | null | undefined, summary: string) => {
                  const cm = { ...(a.categoryMax ?? {}) } as Partial<Record<ExpenseCategory, number | null>>;
                  if (next === undefined) delete cm[c];
                  else cm[c] = next;
                  setAuto({ categoryMax: cm }, summary);
                };
                return (
                  <div key={c} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm text-slate-700">{c}</span>
                    <div className="flex items-center gap-2">
                      {mode === 'custom' && (
                        <Num
                          value={v as number}
                          onCommit={(n) => setCat(n ?? 0, `${c} auto-approve limit $${n ?? 0}`)}
                        />
                      )}
                      <Select
                        value={mode}
                        className="w-48"
                        onChange={(e) => {
                          const m = e.target.value;
                          setCat(
                            m === 'default' ? undefined : m === 'never' ? null : a.maxAmount,
                            `${c} auto-approval: ${m}`
                          );
                        }}
                      >
                        <option value="default">Company limit ({money(a.maxAmount)})</option>
                        <option value="custom">Custom limit</option>
                        <option value="never">Always needs a manager</option>
                      </Select>
                    </div>
                  </div>
                );
              })}
            </div>
          </details>

          <Row
            muted={!a.matchPreApprovals}
            right={
              <Toggle
                label="Match pre-approvals"
                on={a.matchPreApprovals}
                onClick={() => setAuto({ matchPreApprovals: !a.matchPreApprovals }, 'pre-approval matching')}
              />
            }
            sub="Same employee, same category, dated inside the approved window. Works even when auto-approval above is off."
          >
            <span>Auto-approve expenses that match a manager’s pre-approval, allowing up to</span>
            <Num
              value={a.tolerancePct}
              prefix=""
              suffix="%"
              width="w-16"
              onCommit={(n) =>
                setAuto({ tolerancePct: Math.min(100, n ?? 0) }, `pre-approval tolerance ${n ?? 0}%`)
              }
            />
            <span>over the estimate</span>
          </Row>

          <div className="rounded-xl bg-slate-50 p-3.5">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Preview — with today’s rules
            </p>
            <ul className="space-y-1.5 text-sm">
              {examples.map((x) => (
                <li key={x.label} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5">
                  <span className="text-slate-600">{x.label}</span>
                  {x.d.approval ? (
                    <span className="inline-flex items-center gap-1 font-semibold text-brand-dark dark:text-brand">
                      <Sparkles className="h-3.5 w-3.5" /> Auto-approved
                    </span>
                  ) : (
                    <span className="text-right text-slate-500">
                      Manager review <span className="text-xs text-slate-400">— {x.d.why[0]}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </Panel>

        {/* ---- caps ---- */}
        <Panel
          icon={<Shield className="h-5 w-5" />}
          title="Category caps"
          sub="Company-wide limits. Anything over is flagged in or out of policy for approvers."
        >
          {caps.length === 0 && <p className="text-sm text-slate-400">No caps yet — add one below.</p>}
          {caps.map((r) => {
            const m = EXPENSE_CAP_META.find((x) => x.type === r.type);
            return (
              <Row
                key={r.id}
                muted={!r.enabled}
                right={
                  <>
                    {r.type !== 'receipt_required_over' ? (
                      <Select
                        value={r.action === 'allow' ? 'warn' : r.action}
                        className="w-40"
                        onChange={(e) => updateCap(r.id, { action: e.target.value as PolicyAction })}
                      >
                        {ACTIONS.map((x) => (
                          <option key={x.value} value={x.value}>
                            {x.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Select
                        value={r.action === 'block' ? 'block' : 'warn'}
                        className="w-40"
                        onChange={(e) => updateCap(r.id, { action: e.target.value as PolicyAction })}
                      >
                        <option value="warn">Flag it</option>
                        <option value="block">Out of policy</option>
                      </Select>
                    )}
                    <Toggle label={r.name} on={r.enabled} onClick={() => toggleCap(r.id)} />
                  </>
                }
              >
                <span>{m?.label ?? 'Expense over'}</span>
                <Num value={Number(r.value)} onCommit={(n) => updateCap(r.id, { value: n ?? 0 })} />
                {m?.unit && <span className="text-slate-400">{m.unit}</span>}
                <button
                  onClick={() => removeCap(r.id)}
                  className="ml-1 rounded-md px-2 py-1 text-xs font-medium text-red-500 hover:bg-red-50 hover:text-red-700"
                >
                  Remove
                </button>
              </Row>
            );
          })}
          <div className="flex flex-wrap gap-2 pt-1">
            {EXPENSE_CAP_META.filter((m) => !caps.some((r) => r.type === m.type)).map((m) => (
              <Button key={m.type} variant="ghost" size="sm" onClick={() => addCap(m)}>
                + {m.name}
              </Button>
            ))}
          </div>
        </Panel>

        {/* ---- cities ---- */}
        <Panel
          icon={<MapPin className="h-5 w-5" />}
          title="City allowances"
          sub="Daily allowances by city. Standard cities use the first row, high-cost cities the second; special rules override both."
        >
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <div className="min-w-[440px]">
              <div className="grid grid-cols-[1fr_repeat(3,minmax(0,92px))] gap-2 bg-slate-50 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                <span>Tier</span>
                <span className="text-center">Meals/day</span>
                <span className="text-center">Hotel/night</span>
                <span className="text-center">Incidentals</span>
              </div>
              {(['standard', 'high'] as const).map((tier) => (
                <div
                  key={tier}
                  className="grid grid-cols-[1fr_repeat(3,minmax(0,92px))] items-center gap-2 border-t border-slate-100 px-3.5 py-2.5"
                >
                  <span className="text-sm font-medium text-slate-700">
                    {tier === 'standard' ? 'Standard city' : 'High-cost city'}
                  </span>
                  {(['meals', 'lodging', 'incidentals'] as const).map((k) => (
                    <span key={k} className="flex justify-center">
                      <Num
                        width="w-16"
                        value={s.perDiem[tier][k]}
                        onCommit={(n) =>
                          commit(
                            { perDiem: { ...s.perDiem, [tier]: { ...s.perDiem[tier], [k]: n ?? 0 } } },
                            `${tier} ${k} allowance $${n ?? 0}`
                          )
                        }
                      />
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3.5">
            <p className="text-sm font-medium text-slate-700">High-cost cities</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {s.highCostCities.map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1.5 text-xs font-medium text-slate-700"
                >
                  {c}
                  <button
                    onClick={() =>
                      commit(
                        { highCostCities: s.highCostCities.filter((x) => x !== c) },
                        `remove ${c} from high-cost`
                      )
                    }
                    aria-label={`Remove ${c}`}
                    className="grid h-4 w-4 place-items-center rounded-full text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    ✕
                  </button>
                </span>
              ))}
              <form
                className="inline-flex"
                onSubmit={(e) => {
                  e.preventDefault();
                  const c = newHigh.trim();
                  if (!c || s.highCostCities.some((x) => x.toLowerCase() === c.toLowerCase())) return;
                  commit({ highCostCities: [...s.highCostCities, c] }, `add ${c} as high-cost`);
                  setNewHigh('');
                }}
              >
                <input
                  value={newHigh}
                  onChange={(e) => setNewHigh(e.target.value)}
                  placeholder="+ Add city"
                  className="w-28 rounded-full border border-dashed border-slate-300 bg-white px-3 py-1 text-xs outline-none focus:border-brand"
                />
              </form>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Special city rules</p>
            {s.cityRules.length === 0 && (
              <p className="text-xs text-slate-400">
                None yet — e.g. a higher dinner allowance in New York, or auto-approve up to $150 in London.
              </p>
            )}
            {s.cityRules.map((r) => {
              const tierBase = s.highCostCities.some((c) => c.toLowerCase() === r.city.toLowerCase())
                ? s.perDiem.high
                : s.perDiem.standard;
              return (
                <div key={r.id} className="rounded-xl border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <Globe className="h-4 w-4 text-slate-400" /> {r.city}
                    </p>
                    <button
                      onClick={() =>
                        commit(
                          { cityRules: s.cityRules.filter((x) => x.id !== r.id) },
                          `remove ${r.city} rule`
                        )
                      }
                      className="rounded-md px-2 py-1 text-xs font-medium text-red-500 hover:bg-red-50 hover:text-red-700"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
                    <label className="inline-flex items-center gap-1.5">
                      Meals
                      <Num
                        width="w-16"
                        value={r.meals}
                        placeholder={String(tierBase.meals)}
                        onCommit={(n) => setCityRule(r.id, { meals: n ?? undefined }, `${r.city} meals`)}
                      />
                      <span className="text-xs text-slate-400">/day</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      Hotel
                      <Num
                        width="w-16"
                        value={r.lodging}
                        placeholder={String(tierBase.lodging)}
                        onCommit={(n) => setCityRule(r.id, { lodging: n ?? undefined }, `${r.city} hotel`)}
                      />
                      <span className="text-xs text-slate-400">/night</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      Incidentals
                      <Num
                        width="w-14"
                        value={r.incidentals}
                        placeholder={String(tierBase.incidentals)}
                        onCommit={(n) =>
                          setCityRule(r.id, { incidentals: n ?? undefined }, `${r.city} incidentals`)
                        }
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      Auto-approve up to
                      <Num
                        width="w-16"
                        value={r.autoApproveUpTo}
                        placeholder={String(a.maxAmount)}
                        onCommit={(n) =>
                          setCityRule(
                            r.id,
                            { autoApproveUpTo: n ?? undefined },
                            `${r.city} auto-approve limit`
                          )
                        }
                      />
                    </label>
                  </div>
                  <input
                    defaultValue={r.note ?? ''}
                    onBlur={(e) =>
                      e.target.value !== (r.note ?? '') &&
                      setCityRule(r.id, { note: e.target.value || undefined }, `${r.city} note`)
                    }
                    placeholder="Note employees see, e.g. why this city is different (optional)"
                    className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 outline-none focus:border-brand"
                  />
                </div>
              );
            })}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const c = newCity.trim();
                if (!c) return;
                commit({ cityRules: [...s.cityRules, { id: uid('ecr'), city: c }] }, `add ${c} city rule`);
                setNewCity('');
              }}
            >
              <input
                value={newCity}
                onChange={(e) => setNewCity(e.target.value)}
                placeholder="City, e.g. London"
                className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
              />
              <Button type="submit" variant="outline" size="sm" disabled={!newCity.trim()}>
                + Add city rule
              </Button>
            </form>
          </div>
        </Panel>

        {/* ---- receipts & itemization ---- */}
        <Panel
          icon={<Receipt className="h-5 w-5" />}
          title="Receipts & itemization"
          sub="Scanned receipts are always itemized automatically. Decide what manual entries need."
        >
          <div className="space-y-2">
            {(
              [
                {
                  v: 'optional',
                  label: 'Itemizing is optional',
                  desc: 'Employees can list each item, or enter one total.',
                },
                {
                  v: 'required',
                  label: 'Every manual expense must be itemized',
                  desc: 'Each item, quantity and price — and they must add up to the total.',
                },
                {
                  v: 'over',
                  label: 'Itemize manual expenses over a set amount',
                  desc: 'Small bills can be a single total.',
                },
              ] as const
            ).map((o) => {
              const cur =
                s.itemization === 'optional' ? 'optional' : s.itemizeOver != null ? 'over' : 'required';
              const on = cur === o.v;
              return (
                <button
                  key={o.v}
                  type="button"
                  onClick={() =>
                    commit(
                      o.v === 'optional'
                        ? { itemization: 'optional' }
                        : o.v === 'required'
                          ? { itemization: 'required', itemizeOver: null }
                          : { itemization: 'required', itemizeOver: s.itemizeOver ?? 75 },
                      `itemization: ${o.label}`
                    )
                  }
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition',
                    on
                      ? 'border-brand bg-brand/5 ring-1 ring-brand/30'
                      : 'border-slate-200 hover:border-slate-300'
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border-2',
                      on ? 'border-brand' : 'border-slate-300'
                    )}
                  >
                    {on && <span className="h-2 w-2 rounded-full bg-brand" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-800">{o.label}</span>
                    <span className="block text-xs text-slate-500">{o.desc}</span>
                    {o.v === 'over' && on && (
                      <span
                        className="mt-2 flex items-center gap-1.5 text-sm text-slate-600"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Over
                        <Num
                          value={s.itemizeOver ?? 75}
                          onCommit={(n) => commit({ itemizeOver: n ?? 0 }, `itemize over $${n ?? 0}`)}
                        />
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <Row
            right={
              <Toggle
                label="Require scanned receipts"
                on={s.requireScan}
                onClick={() =>
                  commit(
                    { requireScan: !s.requireScan },
                    s.requireScan ? 'allow attached receipts' : 'require scanned receipts'
                  )
                }
              />
            }
            sub={
              s.requireScan
                ? '“Attach receipt” is hidden — employees see why, and must scan so every item is read automatically.'
                : 'Employees can scan, or simply attach a photo/PDF as proof.'
            }
          >
            <span className="font-medium">Require scanned receipts</span>
          </Row>
          <p className="text-xs text-slate-400">
            {itemizationRuleText(s)} When a receipt is needed at all is set by “Receipt required over” in
            Category caps.
          </p>
        </Panel>

        {/* ---- explanations ---- */}
        <Panel
          icon={<MessageSquareText className="h-5 w-5 text-red-500" />}
          title="Explanations"
          sub="When employees must explain a bill or an item. Required explanations block submit until filled; they show in red to approvers and on the PDF."
        >
          <Row
            muted={s.explanations.itemOver == null}
            right={
              <Toggle
                label="Item explanations"
                on={s.explanations.itemOver != null}
                onClick={() =>
                  setExp({ itemOver: s.explanations.itemOver == null ? 100 : null }, 'item explanation rule')
                }
              />
            }
          >
            <span>Any single item over</span>
            <Num
              value={s.explanations.itemOver ?? 100}
              disabled={s.explanations.itemOver == null}
              onCommit={(n) => setExp({ itemOver: n ?? 0 }, `explain items over $${n ?? 0}`)}
            />
          </Row>
          <Row
            muted={s.explanations.billOver == null}
            right={
              <Toggle
                label="Bill explanations"
                on={s.explanations.billOver != null}
                onClick={() =>
                  setExp({ billOver: s.explanations.billOver == null ? 300 : null }, 'bill explanation rule')
                }
              />
            }
          >
            <span>Any bill over</span>
            <Num
              value={s.explanations.billOver ?? 300}
              disabled={s.explanations.billOver == null}
              onCommit={(n) => setExp({ billOver: n ?? 0 }, `explain bills over $${n ?? 0}`)}
            />
          </Row>
          <Row
            right={
              <Toggle
                label="Out of policy explanations"
                on={s.explanations.outOfPolicy}
                onClick={() =>
                  setExp({ outOfPolicy: !s.explanations.outOfPolicy }, 'explain out-of-policy expenses')
                }
              />
            }
          >
            <span>Anything flagged out of policy</span>
          </Row>
          <div className="rounded-xl border border-slate-200 p-3.5">
            <p className="text-sm text-slate-700">Always for these categories</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXPENSE_CATEGORIES.map((c) => {
                const on = s.explanations.categories.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      setExp(
                        {
                          categories: on
                            ? s.explanations.categories.filter((x) => x !== c)
                            : [...s.explanations.categories, c],
                        },
                        `explanations for ${c}`
                      )
                    }
                    className={cn(
                      'rounded-full border px-3 py-1 text-xs font-medium transition',
                      on
                        ? 'border-brand bg-brand/10 text-brand-dark dark:text-brand'
                        : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    )}
                  >
                    {on && '✓ '}
                    {c}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-slate-500">
            {explanationRuleText(s).length ? (
              <>
                Employees must explain{' '}
                <span className="font-semibold">{explanationRuleText(s).join(', ')}</span>. They can always
                add one voluntarily.
              </>
            ) : (
              'Explanations are optional — employees can still add one to any bill or item.'
            )}
          </p>
        </Panel>
      </div>
    </Card>
  );
}
