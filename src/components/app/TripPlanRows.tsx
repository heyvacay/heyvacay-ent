'use client';

import { Badge, Button } from '@/components/app/ui';
import { money, num, dateRange } from '@/lib/format';
import { Plane, Building, Sparkles } from '@/components/icons';
import type { TripPlan } from '@/lib/types';
import { pendingKey, usePendingApprovals } from '@/lib/pendingApprovals';
import { InlineApprovalCountdown } from './ApprovalUndo';

/* Package (flight + hotel) trip plan rows, shared by the package page and Approvals. */

export function PlanApprovalRow({
  plan,
  travelerName,
  onResolve,
}: {
  plan: TripPlan;
  travelerName: string;
  /** Declines go straight through; approvals run after a 10s undo window. */
  onResolve: (id: string, approve: boolean, note?: string) => void | Promise<unknown>;
}) {
  const { approveWithUndo, get } = usePendingApprovals();
  const key = pendingKey('plan', plan.id);
  const scheduled = get(key);
  const inFlight = scheduled && scheduled.status !== 'done';
  const total = (plan.flight?.opt.price ?? 0) + (plan.hotel?.opt.price ?? 0);
  const allIn = (plan.flight?.inPolicy ?? true) && (plan.hotel?.inPolicy ?? true);
  return (
    <div className="rounded-xl border border-amber-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800">
            {travelerName} · {plan.destination}
          </p>
          <p className="text-xs text-slate-400">
            {dateRange(plan.startDate, plan.endDate)} · {money(total)} ·{' '}
            {allIn ? 'all in policy' : 'has out-of-policy items'}
          </p>
        </div>
        {inFlight ? (
          <InlineApprovalCountdown entryKey={key} />
        ) : (
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() =>
                approveWithUndo({
                  kind: 'plan',
                  id: plan.id,
                  title: `Package · ${plan.destination}`,
                  subtitle: travelerName,
                  href: '/app/approvals',
                })
              }
            >
              Approve &amp; book
            </Button>
            <Button size="sm" variant="outline" onClick={() => onResolve(plan.id, false)}>
              Decline
            </Button>
          </div>
        )}
      </div>
      <div className="mt-2 grid gap-1 text-xs text-slate-500 sm:grid-cols-2">
        <span className="inline-flex items-center gap-1">
          <Plane className="h-3.5 w-3.5" /> {plan.flight?.opt.title}
        </span>
        <span className="inline-flex items-center gap-1">
          <Building className="h-3.5 w-3.5" /> {plan.hotel?.opt.title}
        </span>
      </div>
    </div>
  );
}

export function MyPlanRow({ plan }: { plan: TripPlan }) {
  const total = (plan.flight?.opt.price ?? 0) + (plan.hotel?.opt.price ?? 0);
  const label =
    plan.status === 'booked'
      ? 'Booked'
      : plan.status === 'pending_approval'
        ? 'Pending approval'
        : plan.status === 'declined'
          ? 'Declined'
          : plan.status === 'needs_reconfirm'
            ? 'Needs re-confirm'
            : 'Planning';
  const color =
    plan.status === 'booked' ? 'green' : plan.status === 'declined' ? 'red' : 'amber';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            Trip to {plan.destination} <Badge color={color}>{label}</Badge>
          </p>
          <p className="text-xs text-slate-400">
            {dateRange(plan.startDate, plan.endDate)} · {money(total)} ·{' '}
            {num(
              (plan.flight ? 1 : 0) + (plan.hotel ? 1 : 0)
            )}{' '}
            legs
          </p>
        </div>
        {plan.status === 'booked' && (
          <div className="text-right text-xs text-slate-500">
            {plan.flight?.confirmation && (
              <p>
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3 w-3 text-brand-dark" /> Flight {plan.flight.confirmation}
                </span>
              </p>
            )}
            {plan.hotel?.confirmation && <p>Hotel {plan.hotel.confirmation}</p>}
          </div>
        )}
      </div>
      {plan.status === 'declined' && plan.reviewNote && (
        <p className="mt-1 text-xs text-red-600">Manager: {plan.reviewNote}</p>
      )}
    </div>
  );
}
