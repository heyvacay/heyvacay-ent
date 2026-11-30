'use client';

/**
 * Nova's cross-account directory: account numbers, user numbers and the people
 * inside each customer workspace, for the global search and the user detail
 * view.
 *
 * Account and user numbers are derived (see companyAccountNumber / userNumber
 * in AppShell), so an account number needs only the CRM; users live in each
 * company's workspace, loaded from the shared server store (fetchWorkspace)
 * with this browser's copy of the account as a fallback. Workspaces are cached
 * briefly so typing in the search box doesn't refetch them.
 */

import { useEffect, useState } from 'react';
import { companyAccountNumber, userNumber } from '@/components/app/AppShell';
import { fetchWorkspace } from '@/lib/workspaceSync';
import { crmInvoicePaid, readAccountState } from '@/lib/crmInvoicing';
import { buildInvoices } from '@/lib/invoicing';
import { listManualInvoices } from '@/lib/manualInvoices';
import { DEAL_STAGE_LABEL, STATUS_LABEL, type SalesCompany } from '@/lib/crm';
import type { AppState, User } from '@/lib/types';

export { companyAccountNumber, userNumber };

/** "ENT2026-11959190" → "11959190" (the company's 8 random digits). */
export function accountDigits(companyId: string): string {
  return companyAccountNumber(companyId).split('-').pop() ?? '';
}

/** The 4-digit company prefix every user number in that company starts with. */
export function userPrefix(companyId: string): string {
  return accountDigits(companyId).slice(0, 4);
}

/* ------------------------------------------------------------ workspaces -- */

export interface NovaWorkspace {
  companyId: string;
  state: AppState;
  /** 'server' = shared workspace store; 'local' = this browser's copy only. */
  source: 'server' | 'local';
}

const WS_TTL_MS = 2 * 60 * 1000;
const wsCache = new Map<string, { at: number; p: Promise<NovaWorkspace | null> }>();

function localWorkspace(companyId: string): AppState | null {
  const acct = readAccountState(companyId);
  if (acct) return acct;
  // The demo workspace (the app's default account) lives under its own key.
  try {
    const raw = localStorage.getItem('hv_ent_demo_v2');
    const st = raw ? (JSON.parse(raw) as { state?: AppState }).state : null;
    return st?.company?.id === companyId ? st : null;
  } catch {
    return null;
  }
}

/** Load one company's workspace (cached ~2 min). null = none provisioned. */
export function loadCompanyWorkspace(
  companyId: string,
  opts?: { fresh?: boolean }
): Promise<NovaWorkspace | null> {
  const hit = wsCache.get(companyId);
  if (!opts?.fresh && hit && Date.now() - hit.at < WS_TTL_MS) return hit.p;
  const p = fetchWorkspace(companyId)
    .then((wp): NovaWorkspace | null => {
      const st = wp?.state;
      if (st?.users && (!st.company?.id || st.company.id === companyId)) {
        return { companyId, state: st, source: 'server' };
      }
      const local = localWorkspace(companyId);
      return local ? { companyId, state: local, source: 'local' } : null;
    })
    .catch(() => {
      const local = localWorkspace(companyId);
      return local ? { companyId, state: local, source: 'local' as const } : null;
    });
  wsCache.set(companyId, { at: Date.now(), p });
  return p;
}

/** Companies that can have a workspace (leads don't have one yet). */
export const hasWorkspace = (c: SalesCompany) => c.status === 'onboarding' || c.status === 'active';

/**
 * Load the given companies' workspaces (6 at a time) once `enabled` flips on.
 * Returns what has loaded so far plus whether more are on the way.
 */
export function useCompanyWorkspaces(
  companyIds: string[],
  enabled: boolean
): { workspaces: Record<string, NovaWorkspace | null>; loading: boolean } {
  const [workspaces, setWorkspaces] = useState<Record<string, NovaWorkspace | null>>({});
  const [loading, setLoading] = useState(false);
  const key = companyIds.join('|');

  useEffect(() => {
    if (!enabled || !companyIds.length) return;
    let live = true;
    setLoading(true);
    let next = 0;
    const worker = async () => {
      while (live && next < companyIds.length) {
        const id = companyIds[next++];
        const ws = await loadCompanyWorkspace(id);
        if (live) setWorkspaces((m) => (m[id] === ws ? m : { ...m, [id]: ws }));
      }
    };
    Promise.all(Array.from({ length: Math.min(6, companyIds.length) }, worker)).finally(
      () => live && setLoading(false)
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  return { workspaces, loading };
}

/* ---------------------------------------------------------------- search -- */

export type NovaHitKind = 'account' | 'user' | 'contact' | 'deal' | 'invoice';

export interface NovaHit {
  id: string;
  kind: NovaHitKind;
  companyId: string;
  title: string;
  subtitle: string;
  /** Short identifier chip (account no., user no., invoice no.). */
  tag?: string;
  href: string;
  /** Higher sorts first within its group. */
  score: number;
}

export const NOVA_GROUPS: { kind: NovaHitKind; label: string }[] = [
  { kind: 'account', label: 'Companies' },
  { kind: 'user', label: 'People · users' },
  { kind: 'contact', label: 'CRM contacts' },
  { kind: 'invoice', label: 'Invoices' },
  { kind: 'deal', label: 'Deals' },
];

export function userHref(companyId: string, userId: string): string {
  return `/sales/users/${userNumber(companyId, userId)}?company=${encodeURIComponent(companyId)}&u=${encodeURIComponent(userId)}`;
}

interface ParsedQuery {
  text: string; // lower-cased, trimmed
  alnum: string; // upper-case letters+digits only ("ENT2026-1195" → "ENT20261195")
  digits: string;
  /** Looks like an account / user / invoice number rather than words. */
  numeric: boolean;
}

export function parseQuery(q: string): ParsedQuery {
  const raw = q.trim();
  const alnum = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digits = raw.replace(/\D/g, '');
  const letters = raw.replace(/[^a-z]/gi, '');
  const numeric = digits.length >= 3 && (letters === '' || /^(ENT|INV|USER|ACCT|NO)$/i.test(letters));
  return { text: raw.toLowerCase(), alnum, digits, numeric };
}

/** How well an account number matches (0 = no match). */
function accountScore(companyId: string, pq: ParsedQuery): number {
  const d8 = accountDigits(companyId);
  const full = `ENT2026${d8}`;
  if (pq.alnum.startsWith('ENT')) {
    if (pq.alnum.length < 4) return 0;
    if (pq.alnum === full) return 100;
    return full.startsWith(pq.alnum) || full.includes(pq.alnum) ? 70 : 0;
  }
  if (!pq.numeric || pq.digits.length < 4) return 0;
  if (pq.digits === d8 || pq.digits === `2026${d8}`) return 100;
  if (d8.includes(pq.digits)) return 60 + pq.digits.length;
  // "2026-1195…" typed without the ENT prefix (needs more than the year).
  if (pq.digits.length > 4 && `2026${d8}`.startsWith(pq.digits)) return 60 + pq.digits.length;
  return 0;
}

function userNumberScore(un: string, pq: ParsedQuery): number {
  if (!pq.numeric || pq.digits.length < 4 || pq.alnum.startsWith('ENT')) return 0;
  if (pq.digits === un) return 100;
  return un.includes(pq.digits) ? 50 + pq.digits.length : 0;
}

const textHit = (pq: ParsedQuery, ...fields: (string | undefined | null)[]) =>
  pq.text.length >= 2 && fields.some((f) => (f ?? '').toLowerCase().includes(pq.text));

/** Grouped search across accounts, users, CRM contacts, invoices and deals. */
export function searchNova(
  q: string,
  companies: SalesCompany[],
  workspaces: Record<string, NovaWorkspace | null>
): NovaHit[] {
  const pq = parseQuery(q);
  if (!pq.text) return [];
  const out: NovaHit[] = [];

  for (const c of companies) {
    const acct = companyAccountNumber(c.id);
    const aScore = accountScore(c.id, pq);
    const tHit = textHit(pq, c.name, c.domain, c.industry, c.hq);
    if (aScore || tHit) {
      out.push({
        id: `acct-${c.id}`,
        kind: 'account',
        companyId: c.id,
        title: c.name,
        subtitle: `${c.industry || 'Account'} · ${STATUS_LABEL[c.status] ?? c.status}${c.accountManager ? ` · ${c.accountManager}` : ''}`,
        tag: acct,
        href: `/sales/companies/${c.id}`,
        score: aScore || (c.name.toLowerCase().startsWith(pq.text) ? 40 : 20),
      });
    }

    for (const ct of c.contacts ?? []) {
      const phoneDigits = (ct.phone ?? '').replace(/\D/g, '');
      const phoneHit = pq.numeric && pq.digits.length >= 4 && phoneDigits.includes(pq.digits);
      if (textHit(pq, ct.name, ct.email, ct.title) || phoneHit) {
        out.push({
          id: `ct-${c.id}-${ct.email || ct.name}`,
          kind: 'contact',
          companyId: c.id,
          title: ct.name,
          subtitle: `${ct.title ? ct.title + ' · ' : ''}${c.name}${ct.email ? ' · ' + ct.email : ''}`,
          href: `/sales/companies/${c.id}`,
          score: ct.name.toLowerCase().startsWith(pq.text) ? 40 : 20,
        });
      }
    }

    for (const d of c.deals ?? []) {
      if (textHit(pq, d.name)) {
        out.push({
          id: `deal-${d.id}`,
          kind: 'deal',
          companyId: c.id,
          title: d.name,
          subtitle: `${c.name} · ${DEAL_STAGE_LABEL[d.stage] ?? d.stage}`,
          href: `/sales/companies/${c.id}?tab=deals`,
          score: 20,
        });
      }
    }

    // Manual invoices (this browser's records) — "INV-0003".
    if (pq.alnum.length >= 3) {
      for (const inv of listManualInvoices(c.id)) {
        const n = inv.number.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (n.includes(pq.alnum) || (inv.poNumber && textHit(pq, inv.poNumber))) {
          out.push({
            id: `minv-${c.id}-${inv.id}`,
            kind: 'invoice',
            companyId: c.id,
            title: `${inv.number} · ${c.name}`,
            subtitle: `Issued ${inv.issued} · $${inv.total.toLocaleString('en-US')} · ${inv.paid ? 'Paid' : 'Open'}`,
            tag: inv.number,
            href: `/sales/invoicing?company=${encodeURIComponent(c.id)}`,
            score: n === pq.alnum ? 90 : 40,
          });
        }
      }
    }

    const ws = workspaces[c.id];
    if (!ws) continue;
    const st = ws.state;

    for (const u of st.users ?? []) {
      const un = userNumber(c.id, u.id);
      const nScore = userNumberScore(un, pq);
      const tScore = textHit(pq, u.name, u.email, u.title, u.department, u.travelProfile?.phone)
        ? u.name.toLowerCase().startsWith(pq.text) || u.email.toLowerCase().startsWith(pq.text)
          ? 45
          : 25
        : 0;
      // A full account number also lists that account's people.
      const viaAccount = aScore >= 100 ? 10 : 0;
      const score = Math.max(nScore, tScore, viaAccount);
      if (!score) continue;
      out.push({
        id: `user-${c.id}-${u.id}`,
        kind: 'user',
        companyId: c.id,
        title: u.name,
        subtitle: [u.title, u.department, c.name].filter(Boolean).join(' · ') + (u.email ? ` · ${u.email}` : ''),
        tag: `#${un}`,
        href: userHref(c.id, u.id),
        score,
      });
    }

    // Monthly invoices built from the workspace's bookings — number "202611".
    if (pq.numeric && pq.digits.length >= 5) {
      const invs = buildInvoices(st.bookings ?? [], {
        userName: (id) => st.users.find((x) => x.id === id)?.name ?? 'Traveler',
        isPaid: (period) => crmInvoicePaid(c.id, period),
      });
      for (const inv of invs) {
        if (inv.number.includes(pq.digits)) {
          out.push({
            id: `inv-${c.id}-${inv.period}`,
            kind: 'invoice',
            companyId: c.id,
            title: `Invoice ${inv.number} · ${c.name}`,
            subtitle: `${inv.lines.length} booking${inv.lines.length === 1 ? '' : 's'} · $${inv.amountDue.toLocaleString('en-US')} · ${inv.reported ? 'Paid' : 'Open'}`,
            tag: inv.number,
            href: `/sales/invoicing?company=${encodeURIComponent(c.id)}`,
            score: inv.number === pq.digits ? 90 : 30,
          });
        }
      }
    }
  }

  // A full user number whose company we know but whose workspace hasn't
  // loaded (or isn't reachable): still offer a direct lookup.
  if (pq.numeric && pq.digits.length === 8 && !pq.alnum.startsWith('ENT') && !out.some((h) => h.kind === 'user' && h.tag === `#${pq.digits}`)) {
    const owner = companies.find((c) => userPrefix(c.id) === pq.digits.slice(0, 4));
    if (owner && workspaces[owner.id] === undefined) {
      out.push({
        id: `lookup-${pq.digits}`,
        kind: 'user',
        companyId: owner.id,
        title: `User #${pq.digits}`,
        subtitle: `${owner.name} · open to look up`,
        tag: `#${pq.digits}`,
        href: `/sales/users/${pq.digits}?company=${encodeURIComponent(owner.id)}`,
        score: 30,
      });
    }
  }

  return out.sort((a, b) => b.score - a.score);
}

/** Group hits for display, capping each group. */
export function groupHits(hits: NovaHit[], perGroup = 5): { kind: NovaHitKind; label: string; hits: NovaHit[]; more: number }[] {
  return NOVA_GROUPS.map((g) => {
    const all = hits.filter((h) => h.kind === g.kind);
    return { ...g, hits: all.slice(0, perGroup), more: Math.max(0, all.length - perGroup) };
  }).filter((g) => g.hits.length > 0);
}

/** Find a user in a workspace by user number (or id). */
export function findUser(ws: NovaWorkspace, number: string, userId?: string): User | undefined {
  const users = ws.state.users ?? [];
  return (
    (userId ? users.find((u) => u.id === userId && userNumber(ws.companyId, u.id) === number) : undefined) ??
    users.find((u) => userNumber(ws.companyId, u.id) === number)
  );
}
