/**
 * Pure decision logic for the accounting-sync idempotency ledger
 * (syncLedger.server.ts). No I/O, so tests/ can run it directly.
 */

import { createHash } from 'crypto';

export type LedgerStatus = 'posting' | 'posted' | 'failed' | 'removed';

export interface LedgerRecord {
  pk: string;
  companyId: string;
  provider: string;
  expenseId: string;
  status: LedgerStatus;
  /** Idempotency key sent to the provider for the current generation. */
  idemKey: string;
  /** Bumped each time a posted expense is removed (unsync) so a later re-post
   *  gets a fresh provider idempotency key instead of the cached old response. */
  gen: number;
  /** Lock holder + expiry while status = 'posting'. */
  lockOwner?: string;
  lockUntil?: number;
  extId?: string;
  viewUrl?: string;
  postedAt?: string;
  error?: string;
  updatedAt: string;
}

/** How long a 'posting' lock is honoured before another tab may take over. */
export const LOCK_TTL_MS = 2 * 60 * 1000;

/** Stable, human-readable idempotency key for one expense (per generation). */
export function idempotencyKey(companyId: string, expenseId: string, gen = 0): string {
  return `hv-${companyId}-${expenseId}${gen > 0 ? `-r${gen}` : ''}`;
}

/**
 * Fit a key into a provider's length limit (QuickBooks requestid ≤ 50 chars,
 * Xero Idempotency-Key ≤ 128) — unchanged when it fits, else a stable hash.
 */
export function compactKey(key: string, max: number): string {
  if (key.length <= max) return key;
  return `hv-${createHash('sha256').update(key).digest('hex')}`.slice(0, max);
}

export const ledgerPk = (companyId: string, provider: string, expenseId: string) =>
  `${companyId}#ledger#${provider}#${expenseId}`;

export type Decision = { kind: 'acquire'; gen: number } | { kind: 'posted' } | { kind: 'busy' };

/** What to do with an expense given its current ledger record. */
export function decide(existing: LedgerRecord | null | undefined, now: number): Decision {
  if (!existing) return { kind: 'acquire', gen: 0 };
  switch (existing.status) {
    case 'posted':
      return { kind: 'posted' };
    case 'posting':
      return (existing.lockUntil ?? 0) > now ? { kind: 'busy' } : { kind: 'acquire', gen: existing.gen ?? 0 };
    case 'removed':
      return { kind: 'acquire', gen: (existing.gen ?? 0) + 1 };
    case 'failed':
    default:
      return { kind: 'acquire', gen: existing.gen ?? 0 };
  }
}
