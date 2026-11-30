'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useStore } from '@/lib/store';
import { Field, Input } from '@/components/app/ui';
import { Check } from '@/components/icons';
import { money } from '@/lib/format';
import {
  autoApprovalRuleText,
  cityPolicyFor,
  explanationRuleText,
  itemizationRuleText,
} from '@/lib/expenseRules';
import { expenseCapSentences } from './ExpensePolicySettings';
import { Modal } from './ExpenseBits';

/** Employee-facing summary of the company's expense policy + a per-diem calculator. */
export function ExpensePolicyGuide({ onClose }: { onClose: () => void }) {
  const { state, role, expenseSettings: s } = useStore();
  const [city, setCity] = useState('');
  const [days, setDays] = useState('3');
  const cp = cityPolicyFor(s, city);
  const n = Math.max(0, Number(days) || 0);
  const perDay = cp.perDiem.meals + cp.perDiem.lodging + cp.perDiem.incidentals;
  const caps = expenseCapSentences(state.policies);
  const rr = state.policies.find((p) => p.enabled && p.type === 'receipt_required_over');
  const explain = explanationRuleText(s);

  return (
    <Modal onClose={onClose} title="Expense policy" size="lg">
      <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
        <Field label="City">
          <Input
            list="hv-guide-cities"
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="e.g. New York"
          />
          <datalist id="hv-guide-cities">
            {[...s.cityRules.map((r) => r.city), ...s.highCostCities].map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label="Days">
          <Input type="number" value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
      </div>
      <div className="mt-3 rounded-xl bg-slate-50 p-3.5 text-sm">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
          {city ? `${city} · ` : ''}
          {cp.label}
        </p>
        <Line label="Meals / day" value={money(cp.perDiem.meals)} />
        <Line label="Lodging / night" value={money(cp.perDiem.lodging)} />
        <Line label="Incidentals / day" value={money(cp.perDiem.incidentals)} />
        <div className="mt-2 flex justify-between border-t border-slate-200 pt-2 font-semibold text-slate-800">
          <span>
            Allowance for {n} day{n === 1 ? '' : 's'}
          </span>
          <span className="font-display text-lg">{money(perDay * n)}</span>
        </div>
        {cp.rule?.note && <p className="mt-1.5 text-xs text-slate-500">{cp.rule.note}</p>}
      </div>

      <ul className="mt-4 space-y-2 text-sm text-slate-600">
        {caps.map((c) => (
          <Rule key={c}>{c}</Rule>
        ))}
        {rr && <Rule>Receipt needed for anything over {money(Number(rr.value))}.</Rule>}
        {s.requireScan && (
          <Rule>Receipts must be scanned in the app — every item is read automatically.</Rule>
        )}
        <Rule>{itemizationRuleText(s)} Scanned receipts are always itemized.</Rule>
        {explain.length > 0 && (
          <Rule>Add an explanation for {explain.join(', ')}. Explanations show in red to your approver.</Rule>
        )}
        <Rule>{autoApprovalRuleText(s)}</Rule>
        {s.autoApprove.matchPreApprovals && (
          <Rule>
            Unsure? Request pre-approval first — a matching expense (same category, in the dates, up to the
            estimate + {s.autoApprove.tolerancePct}%) is approved instantly.
          </Rule>
        )}
      </ul>
      {role === 'admin' && (
        <Link
          href="/app/policies#expense-policy"
          className="mt-4 inline-block text-sm font-semibold text-brand-dark hover:underline dark:text-brand"
        >
          Edit expense policy →
        </Link>
      )}
    </Modal>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-1 flex justify-between first:mt-0">
      <span className="text-slate-500">{label}</span>
      <span className="tabular-nums text-slate-800">{value}</span>
    </div>
  );
}

function Rule({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark dark:text-brand" />
      <span>{children}</span>
    </li>
  );
}
