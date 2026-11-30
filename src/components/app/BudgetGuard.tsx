'use client';

import { useEffect } from 'react';
import { useStore } from '@/lib/store';

/** Wait for the server workspace pull to settle before evaluating. */
const DEBOUNCE_MS = 2500;
/** Safety-net re-check (pace drifts as the year elapses). */
const SWEEP_MS = 30 * 60_000;

/**
 * Headless budget guard. On load and whenever spend, budgets, policies or the
 * auto-policy mode change, it runs the budget-alert + auto-policy engine
 * (src/lib/autoPolicy.ts via the store's runBudgetGuard): new threshold
 * alerts notify admins in-app and by email (once per threshold per period),
 * and auto policies either refresh their recommendations or apply changes.
 */
export function BudgetGuard() {
  const { state, runBudgetGuard } = useStore();
  const mode = state.autoPolicy?.mode;
  const rules = state.autoPolicy?.rules;

  useEffect(() => {
    const t = window.setTimeout(runBudgetGuard, DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [runBudgetGuard, state.bookings, state.budgets, state.policies, state.departmentApprovalModes, mode, rules]);

  useEffect(() => {
    const t = window.setInterval(runBudgetGuard, SWEEP_MS);
    return () => window.clearInterval(t);
  }, [runBudgetGuard]);

  return null;
}
