import 'server-only';

import type { AppState, User } from '@/lib/types';
import type { Actor } from '@/lib/auth/tenant.server';
import {
  claimCollectionItem,
  loadCollectionItem,
  loadRecord,
  loadWorkspace,
  putCollectionItem,
  saveRecord,
} from '@/lib/workspaceStore.server';
import {
  canProveDomain,
  emailDomain,
  normalizeDomain,
  selfJoinDomains,
  statusFor,
  type DomainClaim,
  type DomainStatus,
} from '@/lib/auth/domainJoin';

/**
 * Server side of domain self-join (see ./domainJoin.ts for the rules).
 *
 * Storage (workspace table):
 *   pk `hv#domainjoin`, sk `domain#<domain>` → DomainClaim (global, one owner per domain)
 *   pk `<companyId>`,   sk `domainclaims#root` → { domains } this company owns
 *     (so a domain switched off later can be marked disabled)
 */

const GLOBAL_PK = 'hv#domainjoin';
const PREFIX = 'domain';
const COMPANY_RECORD = 'domainclaims';

export const getDomainClaim = (domain: string) =>
  loadCollectionItem<DomainClaim>(GLOBAL_PK, PREFIX, normalizeDomain(domain)).catch(() => null);

function proofActor(actor: Actor) {
  if (actor.kind === 'staff') return { kind: 'staff' as const };
  if (actor.kind === 'user') return { kind: 'user' as const, admin: actor.admin, email: actor.session.email };
  return { kind: 'anonymous' as const };
}

const actorLabel = (actor: Actor) =>
  actor.kind === 'staff' ? `staff:${actor.staff?.name ?? 'HeyVacay'}` : actor.kind === 'user' ? actor.session.email : 'anonymous';

/**
 * Bring the global domain claims in line with the company's self-join setting:
 * claim the domains this caller can prove, switch on/off the ones the company
 * already owns, and report a status per wanted domain. Idempotent; called after
 * every workspace save and by the status endpoint.
 */
export async function syncDomainClaims(
  companyId: string,
  state: AppState,
  actor: Actor,
): Promise<{ domain: string; status: DomainStatus }[]> {
  if (!companyId || state.company?.id && state.company.id !== companyId) return [];
  const wanted = selfJoinDomains(state.company?.setup);
  const companyName = state.company?.name || 'Your company';
  const now = new Date().toISOString();
  const prev = (await loadRecord<{ domains?: string[] }>(companyId, COMPANY_RECORD).catch(() => null))?.domains ?? [];
  const owned = new Set(prev);
  const out: { domain: string; status: DomainStatus }[] = [];

  for (const domain of wanted) {
    let claim = await getDomainClaim(domain);
    if (claim && claim.companyId === companyId) {
      if (!claim.enabled || claim.companyName !== companyName) {
        claim = { ...claim, enabled: true, companyName, updatedAt: now };
        await putCollectionItem(GLOBAL_PK, PREFIX, domain, claim);
      }
      owned.add(domain);
    } else if (!claim) {
      const proof = canProveDomain(proofActor(actor), domain);
      if (proof) {
        const fresh: DomainClaim = {
          domain, companyId, companyName, enabled: true, proof,
          claimedBy: actorLabel(actor), claimedAt: now, updatedAt: now,
        };
        // Atomic: two companies racing for one domain → only the first wins.
        const won = await claimCollectionItem(GLOBAL_PK, PREFIX, domain, fresh);
        claim = won ? fresh : await getDomainClaim(domain);
        if (claim?.companyId === companyId) owned.add(domain);
      }
    }
    out.push({ domain, status: statusFor(companyId, domain, claim) });
  }

  // Domains this company owns but no longer wants: keep ownership, stop joining.
  for (const domain of owned) {
    if (wanted.includes(domain)) continue;
    const claim = await getDomainClaim(domain);
    if (claim?.companyId === companyId && claim.enabled) {
      await putCollectionItem(GLOBAL_PK, PREFIX, domain, { ...claim, enabled: false, updatedAt: now });
    }
  }

  const ownedList = [...owned].sort();
  if (ownedList.join(',') !== [...prev].sort().join(',')) {
    await saveRecord(companyId, COMPANY_RECORD, { domains: ownedList, updatedAt: now });
  }
  return out;
}

export interface JoinTarget {
  companyId: string;
  companyName: string;
  /** Existing workspace member this email maps to (an invite), if any. */
  member: User | null;
  via: 'invite' | 'domain';
}

const sameEmail = (a: string | undefined, b: string) => (a || '').trim().toLowerCase() === b;

/**
 * Which company an email may join, if any:
 *   1. an invite — the email is on that company's member list (the invite link
 *      carries the company id as a hint; membership is checked here);
 *   2. domain self-join — the email's domain is claimed and switched on by a
 *      company that still has self-join enabled for it.
 * A deactivated member never resolves.
 */
export async function findJoinTarget(email: string, companyHint?: string): Promise<JoinTarget | null> {
  const em = email.trim().toLowerCase();
  if (companyHint) {
    const ws = await loadWorkspace(companyHint).catch(() => null);
    const member = ws?.state?.users?.find((u) => sameEmail(u.email, em)) ?? null;
    if (ws?.state && member) {
      if (member.status === 'deactivated') return null;
      return { companyId: companyHint, companyName: ws.state.company?.name || 'Your company', member, via: 'invite' };
    }
  }
  const domain = emailDomain(em);
  if (!domain) return null;
  const claim = await getDomainClaim(domain);
  if (!claim?.enabled) return null;
  const ws = await loadWorkspace(claim.companyId).catch(() => null);
  if (!ws?.state) return null;
  // Belt and braces: the company's own setting must still include the domain.
  if (!selfJoinDomains(ws.state.company?.setup).includes(domain)) return null;
  const member = ws.state.users?.find((u) => sameEmail(u.email, em)) ?? null;
  if (member?.status === 'deactivated') return null;
  return { companyId: claim.companyId, companyName: ws.state.company?.name || claim.companyName, member, via: 'domain' };
}

/**
 * Add (or activate) the member after their email is verified. Writes ONE user
 * row, so it can't clobber anything else in the workspace.
 */
export async function addJoinedMember(
  companyId: string,
  p: { userId: string; email: string; name: string; title?: string; department?: string },
): Promise<User | null> {
  const ws = await loadWorkspace(companyId).catch(() => null);
  if (!ws?.state) return null;
  const em = p.email.trim().toLowerCase();
  const existing = ws.state.users?.find((u) => u.id === p.userId || sameEmail(u.email, em));
  if (existing?.status === 'deactivated') return null;
  const user: User = existing
    ? {
        ...existing,
        status: 'active',
        name: existing.name || p.name,
        title: existing.title || p.title || '',
        department: existing.department || p.department || '',
      }
    : {
        id: p.userId,
        name: p.name,
        email: em,
        role: 'employee',
        department: (p.department || '').slice(0, 80),
        title: (p.title || '').slice(0, 80),
        status: 'active',
        loyalty: [],
        personalLinked: false,
      };
  await putCollectionItem(companyId, 'user', user.id, user);
  return user;
}
