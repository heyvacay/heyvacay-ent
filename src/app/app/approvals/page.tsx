'use client';

import { useStore } from '@/lib/store';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  StatCard,
} from '@/components/app/ui';
import { money, dateRange } from '@/lib/format';
import { Shield, Check, BookingTypeIcon } from '@/components/icons';
import { PlanApprovalRow } from '@/components/app/TripPlanRows';
import { InlineApprovalCountdown } from '@/components/app/ApprovalUndo';
import { pendingKey, usePendingApprovals } from '@/lib/pendingApprovals';
import { PreApprovalQueue, usePendingPreApprovals } from '@/components/app/expenses/PreApprovals';

export default function ApprovalsPage() {
  const { state, userById, resolvePlanLive } = useStore();
  const pendingApprovals = usePendingApprovals();
  const inFlight = (key: string) => {
    const e = pendingApprovals.get(key);
    return !!e && e.status !== 'done';
  };

  // Travel approvals are for bookings only — hotels, flights and rides.
  // Expense review lives in the Expenses section.
  const trips = state.bookings.filter((b) => b.status === 'pending_approval');
  // Flight + hotel packages submitted as one trip for one approval.
  const packages = (state.tripPlans ?? []).filter((p) => p.status === 'pending_approval');
  const packageTotal = (p: (typeof packages)[number]) =>
    (p.flight?.opt.price ?? 0) + (p.hotel?.opt.price ?? 0);
  const awaiting =
    trips.reduce((s, b) => s + b.price, 0) + packages.reduce((s, p) => s + packageTotal(p), 0);
  // Expense pre-approval requests (employees asking before they spend).
  const preApprovals = usePendingPreApprovals();
  const clear = trips.length === 0 && packages.length === 0 && preApprovals.length === 0;

  return (
    <div>
      <PageHeader
        title="Travel approvals"
        subtitle="Hotels, flights, packages and rides waiting on your approval. Expenses are reviewed in the Expenses section."
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard label="Trips to review" value={trips.length + packages.length} />
        <StatCard accent label="Value awaiting" value={money(awaiting)} />
      </div>

      {clear ? (
        <div className="mt-6">
          <EmptyState
            title="You're all caught up"
            sub="No trips are waiting on your approval. Expenses are reviewed in Expenses."
          />
        </div>
      ) : (
        <div className="mt-8 space-y-8">
          <PreApprovalQueue
            title="Expense pre-approvals"
            sub="Employees asking before they spend. Approve, and the matching expense is auto-approved when it comes in."
          />

          {packages.length > 0 && (
            <section>
              <h2 className="mb-3 font-display text-lg font-bold text-slate-900">
                Packages awaiting approval
              </h2>
              <p className="-mt-2 mb-3 text-xs text-slate-500">
                Approving books both the flight and hotel and emails the traveler the confirmations.
              </p>
              <div className="space-y-3">
                {packages.map((p) => (
                  <PlanApprovalRow
                    key={p.id}
                    plan={p}
                    travelerName={userById(p.travelerId)?.name ?? '—'}
                    onResolve={resolvePlanLive}
                  />
                ))}
              </div>
            </section>
          )}

          {trips.length > 0 && (
            <section>
              <h2 className="mb-3 font-display text-lg font-bold text-slate-900">
                Trips awaiting approval
              </h2>
              <div className="space-y-3">
                {trips.map((b) => (
                  <Card
                    key={b.id}
                    className="flex flex-col gap-4 sm:flex-row sm:items-center"
                  >
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-500">
                      <BookingTypeIcon type={b.type} className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-slate-800">{b.title}</p>
                        {b.offer?.status === 'offered' ? (
                          <Badge color="brand">Change proposed · waiting on traveler</Badge>
                        ) : (
                          <Badge color="amber">
                            <Shield className="h-3 w-3" /> Needs approval
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm text-slate-400">{b.detail}</p>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
                        {b.guestName || userById(b.travelerId)?.name} · {b.department} ·{' '}
                        {dateRange(b.startDate, b.endDate)}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end">
                      <div className="text-right">
                        <p className="font-display text-lg font-bold text-slate-900">
                          {money(b.price)}
                        </p>
                        {b.savings > 0 && (
                          <p className="text-xs font-semibold text-emerald-600">
                            saved {money(b.savings)}
                          </p>
                        )}
                      </div>
                      <div className="flex gap-2">
                        {inFlight(pendingKey('booking', b.id)) ? (
                          <InlineApprovalCountdown entryKey={pendingKey('booking', b.id)} />
                        ) : (
                          <Button size="sm" href={`/app/approvals/${b.id}`}>
                            Review &amp; decide
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          )}

        </div>
      )}

      {!clear && (
        <p className="mt-6 flex items-center gap-1.5 text-xs text-slate-400">
          <Check className="h-3.5 w-3.5" /> Approving a trip awards its points;
          declining asks for a reason and lets the traveler revise and resubmit.
        </p>
      )}
    </div>
  );
}
