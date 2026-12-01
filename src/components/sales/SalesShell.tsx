'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from '@/components/app/ui';
import {
  ChartBar,
  Building,
  TrendUp,
  Calendar,
  Receipt,
  Users,
  Wallet,
} from '@/components/icons';
import { useCrm } from '@/lib/crmStore';
import { useInvoicesForCompanies } from '@/lib/invoiceSync';
import {
  groupHits,
  hasWorkspace,
  searchNova,
  useCompanyWorkspaces,
  type NovaHit,
  type NovaHitKind,
} from '@/lib/novaDirectory';
import { Logo } from '@/components/app/Logo';

const NAV = [
  { href: '/sales', label: 'Dashboard', icon: ChartBar },
  { href: '/sales/pipeline', label: 'Pipeline', icon: TrendUp },
  { href: '/sales/companies', label: 'Companies', icon: Building },
  { href: '/sales/commission', label: 'Commission', icon: Wallet },
  { href: '/sales/invoicing', label: 'Invoicing', icon: Receipt },
  { href: '/sales/tasks', label: 'Tasks', icon: Calendar },
  { href: '/sales/contracts', label: 'Contracts', icon: Receipt },
  { href: '/sales/team', label: 'Team', icon: Users },
];

const KIND_LABEL: Record<NovaHitKind, string> = {
  account: 'Account',
  user: 'User',
  contact: 'Contact',
  deal: 'Deal',
  invoice: 'Invoice',
};

/** Salesforce-style global search: jump to any company, user, contact, deal or
 *  invoice from anywhere in Nova — by name, email, account number
 *  (ENT2026-11959190, with or without prefix/dashes) or user number (#11951582,
 *  with or without #). ⌘K / Ctrl+K focuses it. */
function GlobalSearch() {
  const router = useRouter();
  const { companies } = useCrm();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Customer workspaces (for users + invoices) load the first time search is used.
  const [armed, setArmed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const wsIds = useMemo(() => companies.filter(hasWorkspace).map((c) => c.id), [companies]);
  const { workspaces, loading: wsLoading } = useCompanyWorkspaces(wsIds, armed);
  // Shared invoices (same store Enterprise reads), loaded once search is used.
  const invIds = useMemo(() => (armed ? companies.map((c) => c.id) : []), [armed, companies]);
  const { byCompany: invoices } = useInvoicesForCompanies(invIds, 30000);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
        setArmed(true);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, []);

  const groups = useMemo(
    () => groupHits(searchNova(q, companies, workspaces, invoices), 5),
    [q, companies, workspaces, invoices]
  );
  const flat = useMemo(() => groups.flatMap((g) => g.hits), [groups]);

  useEffect(() => setActive(0), [q]);

  const go = (hit: NovaHit) => {
    setOpen(false);
    setQ('');
    router.push(hit.href);
  };

  const pendingWorkspaces = wsLoading && wsIds.some((id) => !(id in workspaces));

  return (
    <div ref={boxRef} className="relative mx-2 w-full max-w-md">
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15">
        <span className="text-slate-400">⌕</span>
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setArmed(true);
          }}
          onFocus={() => {
            setOpen(true);
            setArmed(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(flat.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter' && flat[active]) {
              go(flat[active]);
            }
          }}
          placeholder="Search companies, people, acct # or user #…"
          aria-label="Search companies, people, account numbers, user numbers, invoices and deals"
          className="w-full bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400"
        />
        <kbd className="hidden rounded border border-slate-300 px-1.5 text-[10px] font-semibold text-slate-400 sm:inline">
          ⌘K
        </kbd>
      </div>

      {open && q.trim() && (
        <div className="absolute left-0 top-full z-50 mt-1.5 max-h-[28rem] w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl sm:w-[32rem]">
          {flat.length === 0 ? (
            <p className="px-3 py-3 text-sm text-slate-400">
              {pendingWorkspaces ? 'Searching accounts…' : <>No matches for “{q.trim()}”.</>}
            </p>
          ) : (
            groups.map((g) => (
              <div key={g.kind} className="py-1">
                <p className="px-3 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {g.label}
                  {g.more > 0 && <span className="font-medium normal-case tracking-normal"> · {g.more} more — keep typing</span>}
                </p>
                {g.hits.map((h) => {
                  const i = flat.indexOf(h);
                  return (
                    <button
                      key={h.id}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(h)}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 px-3 py-2 text-left',
                        i === active ? 'bg-brand/5' : 'hover:bg-slate-50'
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-slate-800">{h.title}</span>
                        <span className="block truncate text-xs text-slate-400">{h.subtitle}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        {h.tag && (
                          <span className="font-mono text-[11px] font-semibold text-slate-500">{h.tag}</span>
                        )}
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          {KIND_LABEL[h.kind]}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
          {flat.length > 0 && pendingWorkspaces && (
            <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-400">
              Still loading people from customer workspaces…
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function SalesShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { reps, currentRep, setCurrentRep, viewerRole } = useCrm();
  const [open, setOpen] = useState(false);

  const isActive = (href: string) =>
    href === '/sales' ? pathname === '/sales' : pathname.startsWith(href);

  const Side = (
    <>
      <div className="px-5 py-5">
        <Logo tone="light" label="Sales · Nova" imgClassName="h-7" />
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {NAV.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className={cn(
                'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                active
                  ? 'bg-white/10 text-white ring-1 ring-white/15'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              )}
            >
              <Icon className={cn('h-[18px] w-[18px]', active && 'text-brand')} />
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="px-3 pb-4">
        <Link
          href="/app"
          className="block rounded-lg px-3 py-2 text-xs font-medium text-slate-400 hover:bg-white/5 hover:text-white"
        >
          ← Customer app
        </Link>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-[250px_1fr]">
      {/* desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen flex-col bg-navy-deep lg:flex">
        {Side}
      </aside>

      {/* mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute left-0 top-0 flex h-full w-64 flex-col bg-navy-deep">
            {Side}
          </aside>
        </div>
      )}

      <div className="flex min-h-screen flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <button
            onClick={() => setOpen(true)}
            className="rounded-lg border border-slate-200 p-2 text-slate-500 lg:hidden"
            aria-label="Menu"
          >
            <span className="block h-0.5 w-5 bg-current" />
            <span className="mt-1 block h-0.5 w-5 bg-current" />
            <span className="mt-1 block h-0.5 w-5 bg-current" />
          </button>
          <GlobalSearch />
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-slate-900 text-xs font-bold text-white">
              {currentRep.slice(0, 1)}
            </span>
            <label className="flex items-center gap-1.5">
              <span className="sr-only">Signed in as</span>
              <select
                value={currentRep}
                onChange={(e) => setCurrentRep(e.target.value)}
                className="max-w-[9.5rem] truncate rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-semibold text-slate-700 outline-none focus:border-brand"
                title="Switch signed-in rep"
              >
                {reps.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <span
              className={cn(
                'hidden rounded-full px-2 py-0.5 text-[11px] font-semibold sm:inline',
                viewerRole === 'C-Suite' ? 'bg-brand/15 text-brand-dark' : 'bg-slate-100 text-slate-500'
              )}
            >
              {viewerRole}
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 sm:px-6 sm:py-9">
          {children}
        </main>
      </div>
    </div>
  );
}
