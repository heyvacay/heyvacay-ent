/**
 * Sync units — the pure core of multi-device sync (shared by browser + server).
 *
 * A synced document (a company workspace, the Nova CRM book, …) is flattened
 * into UNITS: one per record (`c:<collection>:<id>`) plus one per top-level
 * setting (`f:<field>`). Each unit is stored as its own database row, so two
 * people changing different records — or different fields of the same record —
 * never overwrite each other.
 *
 * Every client keeps a BASE: the units exactly as the server last gave them.
 *   push  = diff(local, base) → small ops (put new, patch changed fields, del)
 *   pull  = three-way merge(base, local, remote): a unit this device hasn't
 *           touched takes the server's value; one it has touched keeps the local
 *           edit (field by field), and is then pushed.
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Units = Record<string, unknown>;

export type Op =
  /** Create / replace a unit. `o` = sort key, sent for a new record. */
  | { k: string; t: 'put'; v: unknown; o?: number }
  /** Change some top-level fields of an existing object unit. */
  | { k: string; t: 'patch'; set: Record<string, unknown>; unset?: string[] }
  | { k: string; t: 'del' };

/* ----------------------------- equality ----------------------------- */

const cache = new WeakMap<object, string>();

/** JSON with sorted keys (so key order from the database doesn't matter).
 *  Cached per object identity — immutable state updates keep untouched
 *  records' identity, so diffing a big workspace stays cheap. */
export function stable(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined';
  const hit = cache.get(v as object);
  if (hit !== undefined) return hit;
  let out: string;
  if (Array.isArray(v)) {
    out = '[' + v.map((x) => (x === undefined ? 'null' : stable(x))).join(',') + ']';
  } else {
    const o = v as Record<string, unknown>;
    out =
      '{' +
      Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable(o[k]))
        .join(',') +
      '}';
  }
  cache.set(v as object, out);
  return out;
}

export const same = (a: unknown, b: unknown) => a === b || stable(a) === stable(b);

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/* ------------------------------- diff ------------------------------- */

/** Ops that turn `base` into `local`. */
export function diffUnits(base: Units, local: Units): Op[] {
  const ops: Op[] = [];
  for (const k of Object.keys(local)) {
    const l = local[k];
    if (l === undefined) continue;
    const b = base[k];
    if (b === undefined) {
      ops.push({ k, t: 'put', v: l });
      continue;
    }
    if (same(l, b)) continue;
    if (isObj(l) && isObj(b)) {
      const set: Record<string, unknown> = {};
      const unset: string[] = [];
      for (const f of Object.keys(l)) {
        if (l[f] === undefined) continue;
        if (!same(l[f], b[f])) set[f] = l[f];
      }
      for (const f of Object.keys(b)) {
        if (b[f] !== undefined && l[f] === undefined) unset.push(f);
      }
      ops.push(unset.length ? { k, t: 'patch', set, unset } : { k, t: 'patch', set });
    } else {
      ops.push({ k, t: 'put', v: l });
    }
  }
  for (const k of Object.keys(base)) {
    if (base[k] !== undefined && local[k] === undefined) ops.push({ k, t: 'del' });
  }
  return ops;
}

/** Apply one op to a unit value (undefined = absent). A patch on an absent
 *  unit is dropped: the record was deleted elsewhere, and delete wins. */
export function applyOp(cur: unknown, op: Op): unknown {
  if (op.t === 'del') return undefined;
  if (op.t === 'put') return op.v;
  if (!isObj(cur)) return cur;
  const next: Record<string, unknown> = { ...cur, ...op.set };
  for (const f of op.unset ?? []) delete next[f];
  return next;
}

export function applyOps(units: Units, ops: Op[]): Units {
  const next: Units = { ...units };
  for (const op of ops) {
    const v = applyOp(next[op.k], op);
    if (v === undefined) delete next[op.k];
    else next[op.k] = v;
  }
  return next;
}

/* ------------------------------- merge ------------------------------ */

/** Three-way merge of one unit. Untouched locally → server wins; touched
 *  locally → local wins, field by field where both sides edited an object. */
export function mergeUnit(b: unknown, l: unknown, r: unknown): unknown {
  if (same(l, b)) return r;
  if (same(r, b)) return l;
  // Both sides changed it.
  if (r === undefined) return undefined; // deleted on the server: delete wins
  if (l === undefined) return r; // deleted here but edited elsewhere: keep the edit
  if (isObj(b) && isObj(l) && isObj(r)) {
    const out: Record<string, unknown> = {};
    for (const f of new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b)])) {
      const v = same(l[f], b[f]) ? r[f] : l[f];
      if (v !== undefined) out[f] = v;
    }
    return out;
  }
  return l;
}

export function mergeUnits(base: Units, local: Units, remote: Units): Units {
  const out: Units = {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const v = mergeUnit(base[k], local[k], remote[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/* ------------------------------- keys ------------------------------- */

export const recKey = (collection: string, id: string) => `c:${collection}:${id}`;
export const fieldKey = (field: string) => `f:${field}`;

export function parseKey(k: string): { kind: 'c'; collection: string; id: string } | { kind: 'f'; field: string } | null {
  if (k.startsWith('f:')) return k.length > 2 ? { kind: 'f', field: k.slice(2) } : null;
  if (k.startsWith('c:')) {
    const rest = k.slice(2);
    const i = rest.indexOf(':');
    if (i <= 0 || i === rest.length - 1) return null;
    return { kind: 'c', collection: rest.slice(0, i), id: rest.slice(i + 1) };
  }
  return null;
}
