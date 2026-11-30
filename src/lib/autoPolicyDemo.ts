import type { AutoPolicyState, Policy } from './types';
import { addDays, todayISO } from './format';

/**
 * Demo-workspace auto-policy history, so the feature is visible out of the box:
 * a budget rebalance made automatically, a rule tightening an admin approved
 * (whose Engineering rules are still live), and a change the Sales head undid.
 * Dates are relative to today. Only the demo company gets this (see
 * mergeLoaded in store.tsx); new accounts start empty.
 */
const T = todayISO();
const at = (daysAgo: number, time: string) => new Date(`${addDays(T, -daysAgo)}T${time}`).toISOString();

const engNightly: Policy = {
  id: 'ap_engineering_nightly',
  name: 'Engineering · nightly hotel cap (auto policy)',
  type: 'max_nightly',
  value: 275,
  action: 'approve',
  enabled: true,
  department: 'Engineering',
};
const engAdvance: Policy = {
  id: 'ap_engineering_advance',
  name: 'Engineering · book 14+ days ahead (auto policy)',
  type: 'advance_days',
  value: 14,
  action: 'warn',
  enabled: true,
  department: 'Engineering',
};

export const DEMO_AUTO_POLICY: AutoPolicyState = {
  mode: 'recommend',
  recommendations: [],
  rules: [engNightly, engAdvance],
  dismissed: {},
  log: [
    {
      id: 'apl_demo_3',
      key: 'tighten:Sales',
      kind: 'tighten',
      dept: 'Sales',
      title: 'Tighten travel rules for Sales',
      reason:
        'Sales was pacing about 22% over its annual budget during conference season. Every Sales trip was set to need approval until spend came back in line.',
      edits: [{ type: 'deptMode', dept: 'Sales', before: null, after: 'pre_approval' }],
      createdAt: at(31, '09:12:00'),
      appliedAt: at(31, '09:12:00'),
      appliedBy: 'auto',
      undoneAt: at(30, '16:40:00'),
      undoneBy: 'Dana Ruiz',
    },
    {
      id: 'apl_demo_2',
      key: 'tighten:Engineering',
      kind: 'tighten',
      dept: 'Engineering',
      title: 'Tighten travel rules for Engineering',
      reason:
        'Engineering was pacing about 12% over its $90,000 budget after the September offsite, with no unused budget left to move. Tighter hotel and booking rules apply to Engineering only and are relaxed again once it is back on track.',
      edits: [
        { type: 'deptRule', dept: 'Engineering', ruleId: engNightly.id, before: null, after: engNightly },
        { type: 'deptRule', dept: 'Engineering', ruleId: engAdvance.id, before: null, after: engAdvance },
      ],
      createdAt: at(42, '08:30:00'),
      appliedAt: at(41, '11:05:00'),
      appliedBy: 'Danil Admin',
    },
    {
      id: 'apl_demo_1',
      key: 'rebalance:Sales',
      kind: 'rebalance',
      dept: 'Sales',
      title: 'Move $12,000 into the Sales budget',
      reason:
        'Sales was pacing about 8% over its budget after a heavy quarter of client travel, while Marketing was on pace to use well under half of its budget. This moved $12,000 of Marketing’s unused headroom to Sales. Your $400,000 company budget stayed exactly the same.',
      edits: [
        { type: 'budget', dept: 'Sales', before: 148000, after: 160000 },
        { type: 'budget', dept: 'Marketing', before: 72000, after: 60000 },
      ],
      createdAt: at(77, '07:48:00'),
      appliedAt: at(77, '07:48:00'),
      appliedBy: 'auto',
    },
  ],
};
