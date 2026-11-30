'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useCrm } from '@/lib/crmStore';
import { Badge, Button, Card, EmptyState, StatCard, cn } from '@/components/app/ui';
import { HvLoader } from '@/components/HvLoader';
import { money, num, shortDate, time12h } from '@/lib/format';
import { STATUS_LABEL, healthColor } from '@/lib/crm';
import {
  companyAccountNumber,
  findUser,
  loadCompanyWorkspace,
  userNumber,
  userPrefix,
  type NovaWorkspace,
} from '@/lib/novaDirectory';
import { fetchCompanyReservations, type DiningReservation } from '@/lib/diningReservations';
import type { Booking, BookingStatus, ExpenseStatus, User } from '@/lib/types';
import { Building, Calendar, Gift, Receipt, Shield, Users } from '@/components/icons';

const ROLE_LABEL: Record<User['role'], string> = {
  admin: 'Admin',
  booker: 'Travel booker',
  employee: 'Traveler',
};

const BOOKING_STATUS: Record<BookingStatus, { label: string; color: 'green' | 'amber' | 'slate' }> = {
  confirmed: { label: 'Confirmed', color: 'green' },
  pending_approval: { label: 'Pending approval', color: 'amber' },
  cancelled: { label: 'Cancelled', color: 'slate' },
};

const EXPENSE_STATUS: Record<ExpenseStatus, { label: string; color: 'green' | 'amber' | 'slate' | 'red' | 'brand' }> = {
  submitted: { label: 'Submitted', color: 'amber' },
  approved: { label: 'Approved', color: 'brand' },
  rejected: { label: 'Rejected', color: 'red' },
  reimbursed: { label: 'Reimbursed', color: 'green' },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-slate-400">{label}</span>
      <span className="min-w-0 text-right font-medium text-slate-700 [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}

function Section({ title, icon, children, action }: { title: string; icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
          <span className="text-brand-dark [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Everything Nova can see about one user, from their company's workspace:
 * profile, company + account, rewards, bookings, expenses, points and dining.
 */
export default function UserDetail({
  number,
  companyHint,
  userIdHint,
}: {
  number: string;
  companyHint?: string;
  userIdHint?: string;
}) {
  const { companies, hydrated } = useCrm();
  const [found, setFound] = useState<{ ws: NovaWorkspace; user: User } | null>(null);
  const [status, setStatus] = useState<'loading' | 'done'>('loading');
  const [reservations, setReservations] = useState<DiningReservation[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Which companies could own this number: the hinted one, else every company
  // whose 4-digit prefix matches the number's first four digits.
  const candidates = useMemo(() => {
    const byPrefix = companies.filter((c) => userPrefix(c.id) === number.slice(0, 4));
    const hinted = companyHint ? companies.filter((c) => c.id === companyHint) : [];
    const ids = [...hinted, ...byPrefix].map((c) => c.id);
    if (companyHint && !ids.includes(companyHint)) ids.unshift(companyHint);
    return [...new Set(ids)];
  }, [companies, companyHint, number]);

  useEffect(() => {
    let live = true;
    setStatus('loading');
    setFound(null);
    (async () => {
      for (const id of candidates) {
        const ws = await loadCompanyWorkspace(id, { fresh: reloadKey > 0 });
        if (!ws) continue;
        const user = findUser(ws, number, userIdHint);
        if (user) {
          if (live) setFound({ ws, user });
          break;
        }
      }
      if (live) setStatus('done');
    })();
    return () => {
      live = false;
    };
  }, [candidates, number, userIdHint, reloadKey]);

  useEffect(() => {
    if (!found) return;
    let live = true;
    fetchCompanyReservations(found.ws.companyId).then((rs) => {
      if (live) setReservations(rs ? rs.filter((r) => r.userId === found.user.id) : null);
    });
    return () => {
      live = false;
    };
  }, [found]);

  if (!found && (status === 'loading' || !hydrated)) {
    return <HvLoader className="py-24" label={`Looking up user #${number}…`} />;
  }

  if (!found) {
    return (
      <div>
        <Link href="/sales" className="text-sm font-semibold text-slate-500 hover:text-brand-dark">
          ← Nova
        </Link>
        <div className="mt-4">
          <EmptyState
            title={`No user #${number} found`}
            sub={
              candidates.length
                ? 'That number belongs to an account whose workspace isn’t reachable right now, or the user was removed.'
                : 'No account matches that user number. Check the digits — user numbers are 8 digits, the first 4 match the account number.'
            }
          />
        </div>
      </div>
    );
  }

  const { ws, user } = found;
  const st = ws.state;
  const company = companies.find((c) => c.id === ws.companyId);
  const companyName = company?.name ?? st.company?.name ?? ws.companyId;
  const nameOf = (id?: string) => (id ? st.users.find((u) => u.id === id)?.name : undefined);
  const manager = nameOf(user.managerId);
  const reports = st.users.filter((u) => u.managerId === user.id);

  const asTraveler = (st.bookings ?? []).filter((b) => b.travelerId === user.id && !b.guestName);
  const bookedForOthers = (st.bookings ?? []).filter(
    (b) => b.bookedById === user.id && (b.travelerId !== user.id || b.guestName)
  );
  const allBookings: (Booking & { forOther: boolean })[] = [
    ...asTraveler.map((b) => ({ ...b, forOther: false })),
    ...bookedForOthers.map((b) => ({ ...b, forOther: true })),
  ].sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
  const confirmed = asTraveler.filter((b) => b.status === 'confirmed');
  const spend = confirmed.reduce((s, b) => s + (b.price || 0), 0);
  const savings = confirmed.reduce((s, b) => s + (b.savings || 0), 0);

  const expenses = (st.expenses ?? [])
    .filter((e) => e.userId === user.id)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const expenseTotal = expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const expenseOpen = expenses.filter((e) => e.status === 'submitted').length;

  const ledger = (st.points ?? [])
    .filter((p) => p.userId === user.id)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const balance = ledger.reduce((s, p) => s + p.delta, 0);
  const earned = ledger.filter((p) => p.delta > 0).reduce((s, p) => s + p.delta, 0);
  const redeemed = ledger.filter((p) => p.delta < 0).reduce((s, p) => s + Math.abs(p.delta), 0);

  const statusColor = user.status === 'active' ? 'green' : user.status === 'invited' ? 'amber' : 'slate';
  const initials = user.name
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Link href="/sales/companies" className="font-semibold text-slate-500 hover:text-brand-dark">
          Companies
        </Link>
        <span className="text-slate-300">/</span>
        <Link href={`/sales/companies/${ws.companyId}`} className="font-semibold text-slate-500 hover:text-brand-dark">
          {companyName}
        </Link>
        <span className="text-slate-300">/</span>
        <span className="text-slate-400">People</span>
      </div>

      {/* header */}
      <Card>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-navy-deep font-display text-lg font-bold text-white">
              {initials}
            </span>
            <div className="min-w-0">
              <h1 className="truncate font-display text-2xl font-bold tracking-tight text-slate-900">{user.name}</h1>
              <p className="truncate text-sm text-slate-500">
                {[user.title, user.department].filter(Boolean).join(' · ') || '—'}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-600">
                  User #{userNumber(ws.companyId, user.id)}
                </span>
                <Badge color="brand">
                  {ROLE_LABEL[user.role]}
                  {user.superAdmin ? ' · super admin' : ''}
                </Badge>
                <Badge color={statusColor}>{user.status[0].toUpperCase() + user.status.slice(1)}</Badge>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {user.email && (
              <Button variant="outline" size="sm" href={`mailto:${user.email}`}>
                Email
              </Button>
            )}
            <Button size="sm" href={`/sales/companies/${ws.companyId}`}>
              Open account
            </Button>
          </div>
        </div>
      </Card>

      {/* stats */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Trips booked" value={num(confirmed.length)} sub={`${allBookings.length} total incl. pending / for others`} />
        <StatCard label="Travel spend" value={money(spend)} sub={savings > 0 ? `${money(savings)} saved vs market` : 'Confirmed trips'} />
        <StatCard label="Expenses" value={money(expenseTotal)} sub={`${expenses.length} item${expenses.length === 1 ? '' : 's'}${expenseOpen ? ` · ${expenseOpen} awaiting review` : ''}`} />
        <StatCard label="Points balance" value={num(balance)} sub={`${num(earned)} earned · ${num(redeemed)} redeemed`} accent />
      </div>

      {/* profile + company */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-1 flex items-center gap-2 font-display text-base font-bold text-slate-900">
            <Users className="h-4 w-4 text-brand-dark" /> Profile &amp; contact
          </h2>
          <div className="divide-y divide-slate-100">
            <Row label="Email">{user.email ? <a className="text-brand-dark hover:underline" href={`mailto:${user.email}`}>{user.email}</a> : '—'}</Row>
            <Row label="Mobile">{user.travelProfile?.phone || '—'}</Row>
            <Row label="Department">{user.department || '—'}</Row>
            <Row label="Title">{user.title || '—'}</Row>
            <Row label="Reports to">
              {manager ? (
                <Link className="text-brand-dark hover:underline" href={`/sales/users/${userNumber(ws.companyId, user.managerId!)}?company=${encodeURIComponent(ws.companyId)}&u=${encodeURIComponent(user.managerId!)}`}>
                  {manager}
                </Link>
              ) : (
                '—'
              )}
            </Row>
            {reports.length > 0 && <Row label="Direct reports">{reports.map((r) => r.name).join(', ')}</Row>}
            <Row label="Home city">{user.homeCity || '—'}</Row>
            <Row label="Booking approval">
              {!user.approvalMode || user.approvalMode === 'default' ? 'Company default' : user.approvalMode.replace(/_/g, ' ')}
            </Row>
            <Row label="Personal account">{user.personalLinked ? 'Linked' : 'Not linked'}</Row>
            <Row label="Ticketing profile">
              {user.travelProfile?.dob && user.travelProfile?.phone ? 'Complete' : 'Incomplete'}
            </Row>
            {user.loyalty?.length > 0 && (
              <Row label="Loyalty">
                {user.loyalty.map((l) => `${l.program} ••${l.number.slice(-4)}`).join(', ')}
              </Row>
            )}
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 flex items-center gap-2 font-display text-base font-bold text-slate-900">
            <Building className="h-4 w-4 text-brand-dark" /> Company
          </h2>
          <div className="divide-y divide-slate-100">
            <Row label="Company">
              <Link className="text-brand-dark hover:underline" href={`/sales/companies/${ws.companyId}`}>
                {companyName}
              </Link>
            </Row>
            <Row label="Account number">
              <span className="font-mono">{companyAccountNumber(ws.companyId)}</span>
            </Row>
            {company && (
              <>
                <Row label="Status">{STATUS_LABEL[company.status] ?? company.status}</Row>
                <Row label="Tier">{company.tier}</Row>
                <Row label="Account manager">{company.accountManager || 'Unassigned'}</Row>
                <Row label="Health">
                  <Badge color={healthColor(company.health)}>{company.health}/100</Badge>
                </Row>
                <Row label="Domain">{company.domain}</Row>
              </>
            )}
            <Row label="People in workspace">{num(st.users.length)}</Row>
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
            <Shield className="h-3.5 w-3.5" />
            {ws.source === 'server'
              ? 'Live from the company’s shared workspace.'
              : 'From this browser’s copy of the workspace — no shared copy was found on the server.'}
            <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="ml-1 font-semibold text-brand-dark hover:underline">
              Refresh
            </button>
          </p>
        </Card>
      </div>

      {/* bookings */}
      <Section title="Bookings" icon={<Calendar />}>
        {allBookings.length === 0 ? (
          <EmptyState title="No bookings yet" />
        ) : (
          <Card pad={false}>
            <div className="divide-y divide-slate-100">
              {allBookings.slice(0, 12).map((b) => (
                <div key={b.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800">{b.title}</p>
                    <p className="truncate text-xs text-slate-400">
                      {b.type === 'flight' ? 'Flight' : b.type === 'rideshare' ? 'Ride' : 'Hotel'} ·{' '}
                      {shortDate(b.startDate)}
                      {b.endDate && b.endDate !== b.startDate ? ` – ${shortDate(b.endDate)}` : ''}
                      {b.forOther ? ` · booked for ${b.guestName || nameOf(b.travelerId) || 'someone else'}` : ''}
                      {!b.forOther && b.bookedById !== user.id && nameOf(b.bookedById) ? ` · booked by ${nameOf(b.bookedById)}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <Badge color={BOOKING_STATUS[b.status]?.color ?? 'slate'}>{BOOKING_STATUS[b.status]?.label ?? b.status}</Badge>
                    <span className="w-20 text-right text-sm font-semibold text-slate-700">{money(b.price)}</span>
                  </div>
                </div>
              ))}
            </div>
            {allBookings.length > 12 && (
              <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-400">
                Showing the 12 most recent of {allBookings.length}.
              </p>
            )}
          </Card>
        )}
      </Section>

      <div className="grid gap-x-4 lg:grid-cols-2">
        {/* expenses */}
        <Section title="Expenses" icon={<Receipt />}>
          {expenses.length === 0 ? (
            <EmptyState title="No expenses" />
          ) : (
            <Card pad={false}>
              <div className="divide-y divide-slate-100">
                {expenses.slice(0, 8).map((e) => (
                  <div key={e.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-800">{e.merchant}</p>
                      <p className="truncate text-xs text-slate-400">
                        {shortDate(e.date)} · {e.category}
                        {e.reimbursable ? ' · reimbursable' : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <Badge color={EXPENSE_STATUS[e.status]?.color ?? 'slate'}>{EXPENSE_STATUS[e.status]?.label ?? e.status}</Badge>
                      <span className="w-16 text-right text-sm font-semibold text-slate-700">{money(e.amount)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </Section>

        {/* points */}
        <Section title="Rewards activity" icon={<Gift />}>
          {ledger.length === 0 ? (
            <EmptyState title="No points activity" />
          ) : (
            <Card pad={false}>
              <div className="divide-y divide-slate-100">
                {ledger.slice(0, 8).map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-700">{p.reason}</p>
                      <p className="text-xs text-slate-400">
                        {shortDate(p.createdAt)}
                        {p.bucket === 'booker' ? ' · booker reward' : ''}
                      </p>
                    </div>
                    <span className={cn('shrink-0 font-display text-sm font-bold', p.delta >= 0 ? 'text-emerald-600' : 'text-slate-400')}>
                      {p.delta >= 0 ? `+${num(p.delta)}` : num(p.delta)}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </Section>
      </div>

      {/* dining */}
      <Section title="Dining reservations" icon={<Calendar />}>
        {reservations === null ? (
          <p className="text-sm text-slate-400">Dining reservations aren’t reachable right now.</p>
        ) : reservations.length === 0 ? (
          <EmptyState title="No restaurant reservations" />
        ) : (
          <Card pad={false}>
            <div className="divide-y divide-slate-100">
              {reservations.slice(0, 8).map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800">{r.restaurantName}</p>
                    <p className="truncate text-xs text-slate-400">
                      {shortDate(r.date)} · {time12h(r.time)} · party of {r.partySize}
                      {r.city ? ` · ${r.city}` : ''} · Conf. {r.confirmation}
                    </p>
                  </div>
                  <Badge color={r.status === 'cancelled' ? 'slate' : 'green'}>
                    {r.status === 'cancelled' ? 'Cancelled' : 'Confirmed'}
                  </Badge>
                </div>
              ))}
            </div>
          </Card>
        )}
      </Section>
    </div>
  );
}
