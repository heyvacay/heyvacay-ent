import 'server-only';

import {
  bumpRev,
  getRev,
  getRow,
  newVer,
  putRowIfVersion,
  queryRows,
  writeRows,
  type StoredRow,
} from '@/lib/workspaceStore.server';
import { applyOp, parseKey, recKey, fieldKey, type Op, type Units } from './units';
import { CFG_PREFIX, type DocSchema } from './schemas';

/**
 * Server side of multi-device sync: a document is stored as one row per unit
 * (see ./units.ts, ./schemas.ts), plus a change counter (`rev#root`).
 *
 *   readSnapshot  → every unit + its sort key, with the counter read FIRST so a
 *                   write landing mid-read only makes the next poll fetch again.
 *   applyOps      → new records / deletes in batches; field patches as
 *                   read-modify-write with a per-row version check (retried), so
 *                   two servers patching one record can't lose either change.
 */

export interface Snapshot {
  rev: number;
  units: Units;
  ord: Record<string, number>;
}

export type OpResult = 'ok' | 'rejected' | 'dropped' | 'too_large' | 'error';

/** Rewrites or refuses an op before it is applied. `current` is the stored
 *  value (undefined = none). Return null to refuse. */
export type OpGuard = (op: Op, current: unknown) => Promise<Op | null> | Op | null;

const MAX_UNIT_BYTES = 350_000; // DynamoDB items cap at 400 KB

export function skFor(schema: DocSchema, key: string): string | null {
  const p = parseKey(key);
  if (!p) return null;
  if (p.kind === 'f') return schema.fields.includes(p.field) ? `${CFG_PREFIX}#${p.field}` : null;
  const def = schema.collections[p.collection];
  return def ? `${def.prefix}#${p.id}` : null;
}

function keyForSk(schema: DocSchema, sk: string): string | null {
  const i = sk.indexOf('#');
  if (i <= 0) return null;
  const prefix = sk.slice(0, i);
  const rest = sk.slice(i + 1);
  if (prefix === CFG_PREFIX) return schema.fields.includes(rest) ? fieldKey(rest) : null;
  for (const [name, def] of Object.entries(schema.collections)) {
    if (def.prefix === prefix) return recKey(name, rest);
  }
  return null;
}

/* ------------------------------ migration ------------------------------ */

/**
 * Documents saved before per-setting rows stored every setting in one
 * `settings#root` row. Split it into `cfg#<field>` rows (and notification
 * records) the first time the new sync touches the partition. Idempotent.
 */
async function migrateIfNeeded(schema: DocSchema, pk: string, rows: StoredRow[]): Promise<boolean> {
  if (rows.some((r) => String(r.sk).startsWith(`${CFG_PREFIX}#`))) return false;
  const legacy = rows.find((r) => r.sk === 'settings#root');
  if (!legacy || !legacy.data || typeof legacy.data !== 'object') return false;
  const data = legacy.data as Record<string, unknown>;
  const puts: StoredRow[] = [];
  for (const f of schema.fields) {
    if (data[f] !== undefined) puts.push({ pk, sk: `${CFG_PREFIX}#${f}`, data: data[f], ver: newVer() });
  }
  const notif = schema.collections.notifications;
  if (notif && Array.isArray(data.notifications)) {
    const have = new Set(rows.map((r) => r.sk));
    data.notifications.forEach((n, i) => {
      const id = (n as { id?: string })?.id;
      const sk = id ? `${notif.prefix}#${id}` : '';
      if (sk && !have.has(sk)) puts.push({ pk, sk, data: n, ord: i, ver: newVer() });
    });
  }
  if (!puts.length) return false;
  await writeRows(pk, puts, []);
  await bumpRev(pk);
  return true;
}

/* ------------------------------- snapshot ------------------------------ */

export async function readSnapshot(schema: DocSchema, pk: string): Promise<Snapshot> {
  let rev = await getRev(pk);
  let rows = await queryRows(pk);
  if (await migrateIfNeeded(schema, pk, rows)) {
    rev = await getRev(pk);
    rows = await queryRows(pk);
  }
  const units: Units = {};
  const ord: Record<string, number> = {};
  for (const r of rows) {
    const key = keyForSk(schema, String(r.sk));
    if (!key || r.data === undefined) continue;
    units[key] = r.data;
    if (typeof r.ord === 'number') ord[key] = r.ord;
  }
  return { rev, units, ord };
}

export const currentRev = getRev;

/* -------------------------------- write -------------------------------- */

export async function applyOps(
  schema: DocSchema,
  pk: string,
  ops: Op[],
  guard?: OpGuard,
): Promise<{ rev: number; results: OpResult[] }> {
  const results: OpResult[] = new Array(ops.length).fill('ok');
  if (!ops.length) return { rev: await getRev(pk), results };

  // One read of the partition gives every guard its current value.
  const rows = await queryRows(pk);
  await migrateIfNeeded(schema, pk, rows);
  const bySk = new Map<string, StoredRow>(rows.map((r) => [String(r.sk), r]));

  const puts = new Map<string, StoredRow>();
  const dels = new Set<string>();
  const patches: { i: number; sk: string; op: Op }[] = [];

  for (let i = 0; i < ops.length; i++) {
    const raw = ops[i];
    const sk = raw && typeof raw.k === 'string' ? skFor(schema, raw.k) : null;
    if (!sk || !['put', 'patch', 'del'].includes(raw.t)) {
      results[i] = 'rejected';
      continue;
    }
    const stored = puts.get(sk) ?? (dels.has(sk) ? undefined : bySk.get(sk));
    const op = guard ? await guard(raw, stored?.data) : raw;
    if (!op) {
      results[i] = 'rejected';
      continue;
    }
    if (op.t === 'put' && JSON.stringify(op.v ?? null).length > MAX_UNIT_BYTES) {
      results[i] = 'too_large';
      continue;
    }
    if (op.t === 'del') {
      puts.delete(sk);
      dels.add(sk);
    } else if (op.t === 'put') {
      dels.delete(sk);
      const prev = bySk.get(sk);
      const ord = typeof prev?.ord === 'number' ? prev.ord : typeof op.o === 'number' && Number.isFinite(op.o) ? op.o : undefined;
      puts.set(sk, { pk, sk, data: op.v, ...(ord !== undefined ? { ord } : {}), ver: newVer() });
    } else {
      // A patch after a put/delete in the same batch folds into it.
      if (puts.has(sk)) {
        const p = puts.get(sk)!;
        p.data = applyOp(p.data, op);
      } else if (dels.has(sk) || !bySk.has(sk)) {
        results[i] = 'dropped'; // deleted elsewhere — delete wins
      } else {
        patches.push({ i, sk, op });
      }
    }
  }

  if (puts.size || dels.size) {
    try {
      await writeRows(pk, [...puts.values()], [...dels]);
    } catch (err) {
      console.error('[sync] batch write failed:', (err as Error)?.message);
      for (let i = 0; i < ops.length; i++) {
        const sk = skFor(schema, ops[i].k);
        if (sk && (puts.has(sk) || dels.has(sk)) && results[i] === 'ok') results[i] = 'error';
      }
    }
  }

  for (const { i, sk, op } of patches) {
    let done = false;
    for (let attempt = 0; attempt < 6 && !done; attempt++) {
      const cur = attempt === 0 ? bySk.get(sk) : await getRow(pk, sk);
      if (!cur || cur.data === undefined) {
        results[i] = 'dropped';
        done = true;
        break;
      }
      const data = applyOp(cur.data, op);
      if (JSON.stringify(data ?? null).length > MAX_UNIT_BYTES) {
        results[i] = 'too_large';
        done = true;
        break;
      }
      const row: StoredRow = { ...cur, pk, sk, data, ver: newVer() };
      try {
        done = await putRowIfVersion(row, cur.ver as string | undefined);
      } catch (err) {
        console.error('[sync] patch failed:', (err as Error)?.message);
        results[i] = 'error';
        done = true;
      }
    }
    if (!done) results[i] = 'error';
  }

  const rev = await bumpRev(pk);
  return { rev, results };
}
