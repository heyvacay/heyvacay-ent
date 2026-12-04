import 'server-only';

/**
 * Server-side idempotency ledger + lock for accounting sync (QuickBooks, Xero,
 * NetSuite) and a once-only claim used to de-duplicate chat notifications.
 *
 * Why: auto-sync runs from every open admin tab (AccountingAutoSync), so two
 * tabs can post the same approved expense at the same moment; the provider-side
 * "find by reference, then create" check alone races. Every post now:
 *   1. claims the expense in this ledger with a compare-and-swap write
 *      (status 'posting', 2-minute lock) — a second tab gets 'busy' and skips;
 *   2. skips outright when the ledger already says 'posted';
 *   3. sends a stable idempotency key (hv-<companyId>-<expenseId>) to the
 *      provider (QuickBooks ?requestid=, Xero Idempotency-Key header, NetSuite
 *      external id upsert) so even a lost ledger write can't double-post;
 *   4. records 'posted' (+ provider id) or 'failed' (lock released).
 * Unsync (rejected expense removed from the books) marks the row 'removed' and
 * bumps its generation so a later re-approval posts again with a fresh key.
 *
 * Storage: the integrations DynamoDB table (same as tokenStore), pk =
 * `${companyId}#ledger#${provider}#${expenseId}` (notifications:
 * `${companyId}#notify#${key}`), with conditional writes for the lock. Falls
 * back to an in-process map (atomic within one Node process) without DynamoDB.
 */

import { randomUUID } from 'crypto';
import { INTEGRATIONS_TABLE, AWS_REGION } from '@/lib/config.server';
import { LOCK_TTL_MS, decide, idempotencyKey, ledgerPk, type LedgerRecord } from './ledgerCore';

export { idempotencyKey } from './ledgerCore';

type Row = LedgerRecord & { rev: string; ttl?: number };

const mem: Map<string, Record<string, unknown>> = (() => {
  const g = globalThis as unknown as { __hvEntLedger?: Map<string, Record<string, unknown>> };
  if (!g.__hvEntLedger) g.__hvEntLedger = new Map();
  return g.__hvEntLedger;
})();

type Doc = {
  get: (key: string) => Promise<Record<string, unknown> | null>;
  /** Conditional put: `expectRev` null = must not exist; string = rev must match. Returns false on condition failure. */
  cas: (item: Record<string, unknown>, expectRev: string | null) => Promise<boolean>;
  /** Conditional put that succeeds when absent or expired (ttl < now). */
  putIfAbsentOrExpired: (item: Record<string, unknown>, nowSec: number) => Promise<boolean>;
  put: (item: Record<string, unknown>) => Promise<void>;
};

let docPromise: Promise<Doc | null> | null = null;

function memDoc(): Doc {
  return {
    get: async (k) => mem.get(k) ?? null,
    cas: async (item, expectRev) => {
      const cur = mem.get(String(item.pk));
      if (expectRev === null ? !!cur : cur?.rev !== expectRev) return false;
      mem.set(String(item.pk), item);
      return true;
    },
    putIfAbsentOrExpired: async (item, nowSec) => {
      const cur = mem.get(String(item.pk));
      if (cur && Number(cur.ttl ?? 0) >= nowSec) return false;
      mem.set(String(item.pk), item);
      return true;
    },
    put: async (item) => void mem.set(String(item.pk), item),
  };
}

async function getDoc(): Promise<Doc> {
  if (!INTEGRATIONS_TABLE) return memDoc();
  docPromise ??= (async () => {
    try {
      const [{ DynamoDBClient }, lib] = await Promise.all([
        import('@aws-sdk/client-dynamodb'),
        import('@aws-sdk/lib-dynamodb'),
      ]);
      const doc = lib.DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION }), {
        marshallOptions: { removeUndefinedValues: true },
      });
      const condFailed = (err: unknown) => (err as { name?: string })?.name === 'ConditionalCheckFailedException';
      const d: Doc = {
        get: async (k) => {
          const r = await doc.send(new lib.GetCommand({ TableName: INTEGRATIONS_TABLE, Key: { pk: k } }));
          return (r.Item as Record<string, unknown>) ?? null;
        },
        cas: async (item, expectRev) => {
          try {
            await doc.send(
              new lib.PutCommand({
                TableName: INTEGRATIONS_TABLE,
                Item: item,
                ...(expectRev === null
                  ? { ConditionExpression: 'attribute_not_exists(pk)' }
                  : {
                      ConditionExpression: '#rev = :rev',
                      ExpressionAttributeNames: { '#rev': 'rev' },
                      ExpressionAttributeValues: { ':rev': expectRev },
                    }),
              })
            );
            return true;
          } catch (err) {
            if (condFailed(err)) return false;
            throw err;
          }
        },
        putIfAbsentOrExpired: async (item, nowSec) => {
          try {
            await doc.send(
              new lib.PutCommand({
                TableName: INTEGRATIONS_TABLE,
                Item: item,
                ConditionExpression: 'attribute_not_exists(pk) OR #ttl < :now',
                ExpressionAttributeNames: { '#ttl': 'ttl' },
                ExpressionAttributeValues: { ':now': nowSec },
              })
            );
            return true;
          } catch (err) {
            if (condFailed(err)) return false;
            throw err;
          }
        },
        put: async (item) => {
          await doc.send(new lib.PutCommand({ TableName: INTEGRATIONS_TABLE, Item: item }));
        },
      };
      return d;
    } catch (err) {
      console.warn('[ledger] DynamoDB unavailable, using in-memory ledger:', (err as Error)?.message);
      return null;
    }
  })();
  return (await docPromise) ?? memDoc();
}

/** Run a DDB op; on infrastructure errors fall back to the in-process ledger. */
async function withDoc<T>(fn: (d: Doc) => Promise<T>): Promise<T> {
  const d = await getDoc();
  try {
    return await fn(d);
  } catch (err) {
    console.error('[ledger] DynamoDB error, falling back to in-memory ledger:', (err as Error)?.message);
    return fn(memDoc());
  }
}

export type Claim =
  | { kind: 'acquired'; idemKey: string; owner: string; release: (r: { ok: true; extId?: string; viewUrl?: string } | { ok: false; error: string }) => Promise<void> }
  | { kind: 'posted'; record: LedgerRecord }
  | { kind: 'busy' };

/** Claim one expense for posting (compare-and-swap; safe across tabs/containers). */
export async function claimExpense(companyId: string, provider: string, expenseId: string): Promise<Claim> {
  const pk = ledgerPk(companyId, provider, expenseId);
  return withDoc(async (d) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = (await d.get(pk)) as Row | null;
      const now = Date.now();
      const dec = decide(cur, now);
      if (dec.kind === 'posted') return { kind: 'posted', record: cur as LedgerRecord };
      if (dec.kind === 'busy') return { kind: 'busy' };
      const owner = randomUUID();
      const row: Row = {
        pk,
        companyId,
        provider,
        expenseId,
        status: 'posting',
        idemKey: idempotencyKey(companyId, expenseId, dec.gen),
        gen: dec.gen,
        lockOwner: owner,
        lockUntil: now + LOCK_TTL_MS,
        updatedAt: new Date(now).toISOString(),
        rev: owner,
      };
      if (await d.cas(row as unknown as Record<string, unknown>, cur ? cur.rev ?? '' : null)) {
        const release: Extract<Claim, { kind: 'acquired' }>['release'] = async (r) => {
          const next: Row = {
            ...row,
            status: r.ok ? 'posted' : 'failed',
            lockOwner: undefined,
            lockUntil: undefined,
            ...(r.ok ? { extId: r.extId, viewUrl: r.viewUrl, postedAt: new Date().toISOString(), error: undefined } : { error: r.error.slice(0, 300) }),
            updatedAt: new Date().toISOString(),
            rev: randomUUID(),
          };
          // Only the lock holder may finish the row.
          const ok = await d.cas(next as unknown as Record<string, unknown>, owner).catch(() => false);
          if (!ok && r.ok) await d.put(next as unknown as Record<string, unknown>).catch(() => {});
        };
        return { kind: 'acquired', idemKey: row.idemKey, owner, release };
      }
      // Lost the race — re-read and classify.
    }
    return { kind: 'busy' };
  });
}

/** Mark a posted expense as removed from the books (rejected → unsync). */
export async function markRemoved(companyId: string, provider: string, expenseId: string): Promise<void> {
  const pk = ledgerPk(companyId, provider, expenseId);
  await withDoc(async (d) => {
    const cur = (await d.get(pk)) as Row | null;
    if (!cur) return;
    await d.put({ ...cur, status: 'removed', lockOwner: undefined, lockUntil: undefined, updatedAt: new Date().toISOString(), rev: randomUUID() });
  });
}

/**
 * Claim a one-time key (e.g. a chat notification for `bk_1:approved`) for
 * `ttlSec`. Returns false when it was already claimed — so the same event
 * fired from two admin tabs is delivered once.
 */
export async function claimOnce(companyId: string, key: string, ttlSec = 7 * 24 * 3600): Promise<boolean> {
  const nowSec = Math.floor(Date.now() / 1000);
  const item = { pk: `${companyId}#notify#${key}`, companyId, key, ttl: nowSec + ttlSec, at: new Date().toISOString() };
  return withDoc((d) => d.putIfAbsentOrExpired(item, nowSec));
}

export type PostOnceResult<T> =
  | { status: 'posted'; result: T; idemKey: string }
  | { status: 'already_posted'; extId?: string; viewUrl?: string }
  | { status: 'busy' };

/**
 * Claim → post → record, for one expense. `post` receives the idempotency key
 * to hand the provider. A thrown error releases the lock (status 'failed') and
 * is re-thrown; a result with ok === false is treated the same way.
 */
export async function postOnce<T extends { id?: string; viewUrl?: string; ok?: boolean; error?: string }>(
  companyId: string,
  provider: string,
  expenseId: string,
  post: (idemKey: string) => Promise<T>
): Promise<PostOnceResult<T>> {
  const claim = await claimExpense(companyId, provider, expenseId);
  if (claim.kind === 'posted') return { status: 'already_posted', extId: claim.record.extId, viewUrl: claim.record.viewUrl };
  if (claim.kind === 'busy') return { status: 'busy' };
  try {
    const result = await post(claim.idemKey);
    if (result.ok === false) await claim.release({ ok: false, error: result.error || 'failed' });
    else await claim.release({ ok: true, extId: result.id, viewUrl: result.viewUrl });
    return { status: 'posted', result, idemKey: claim.idemKey };
  } catch (err) {
    await claim.release({ ok: false, error: (err as Error).message || 'failed' });
    throw err;
  }
}
