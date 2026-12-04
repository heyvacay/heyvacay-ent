/**
 * What gets synced, per document type, and how a document maps to units
 * (see ./units.ts) and to database rows (sk prefixes). Pure — used by the
 * browser and the server.
 */
import { fieldKey, parseKey, recKey, type Units } from './units';

export interface CollectionDef {
  /** Row sort-key prefix in the database (`<prefix>#<id>`). */
  prefix: string;
  /** Field that identifies a record (default `id`). */
  idField?: string;
  /** New records go first (activity feeds) instead of last (lists). */
  newestFirst?: boolean;
}

export interface DocSchema {
  name: string;
  collections: Record<string, CollectionDef>;
  /** Synced top-level settings, each stored at `cfg#<field>`. */
  fields: string[];
}

export const CFG_PREFIX = 'cfg';

/** A company workspace. `activeUserId` (who this device is looking as) and the
 *  console role are per-device and deliberately NOT synced. */
export const WORKSPACE_SCHEMA: DocSchema = {
  name: 'workspace',
  collections: {
    users: { prefix: 'user' },
    budgets: { prefix: 'budget' },
    policies: { prefix: 'policy' },
    bookings: { prefix: 'booking', newestFirst: true },
    expenses: { prefix: 'expense', newestFirst: true },
    points: { prefix: 'points', newestFirst: true },
    tripPlans: { prefix: 'tripplan', newestFirst: true },
    policyChangeRequests: { prefix: 'pcr', newestFirst: true },
    expensePreApprovals: { prefix: 'expreq', newestFirst: true },
    expenseDrafts: { prefix: 'expdraft', newestFirst: true },
    notifications: { prefix: 'notif', newestFirst: true },
  },
  fields: [
    'company',
    'billing',
    'onboarding',
    'accountingMap',
    'history',
    'departmentApprovalModes',
    'guestBookingMode',
    'expenseSettings',
    'integrations',
    'autoPolicy',
    'budgetAlertsSent',
    'checkoutFields',
  ],
};

/** A company's events (same partition as its workspace). */
export const EVENTS_SCHEMA: DocSchema = {
  name: 'events',
  collections: { events: { prefix: 'event' } },
  fields: [],
};

/** The shared Nova sales book (one partition for all of HeyVacay). The signed-in
 *  rep is per-device and not synced. */
export const CRM_SCHEMA: DocSchema = {
  name: 'crm',
  collections: {
    companies: { prefix: 'salescompany' },
    reps: { prefix: 'rep', idField: 'name' },
    /** Rep actions on Nova bookings (cancel / refund / request done), by booking id. */
    novaBookings: { prefix: 'novabk' },
  },
  fields: ['commission', 'commissionApprovals'],
};

export const SCHEMAS: Record<string, DocSchema> = {
  workspace: WORKSPACE_SCHEMA,
  events: EVENTS_SCHEMA,
  crm: CRM_SCHEMA,
};

/* --------------------------- doc ↔ units --------------------------- */

const idOf = (def: CollectionDef, item: unknown): string => {
  const v = item && typeof item === 'object' ? (item as Record<string, unknown>)[def.idField ?? 'id'] : undefined;
  return typeof v === 'string' && v ? v : '';
};

/** Flatten a document into units. Records without an id are skipped. */
export function toUnits(schema: DocSchema, doc: Record<string, unknown>): Units {
  const units: Units = {};
  for (const [name, def] of Object.entries(schema.collections)) {
    const list = doc[name];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const id = idOf(def, item);
      if (id) units[recKey(name, id)] = item;
    }
  }
  for (const f of schema.fields) {
    if (doc[f] !== undefined) units[fieldKey(f)] = doc[f];
  }
  return units;
}

/**
 * Rebuild a document from units, on top of `prev` (which supplies anything not
 * synced, e.g. activeUserId). Records keep the order they had in `prev`; new
 * ones go first or last per the collection, or by their stored sort key `ord`
 * when the device has nothing to go on yet.
 */
export function fromUnits<T extends Record<string, unknown>>(
  schema: DocSchema,
  units: Units,
  prev: T,
  ord: Record<string, number> = {},
): T {
  const out: Record<string, unknown> = { ...prev };
  const byCollection: Record<string, { id: string; key: string; v: unknown }[]> = {};
  for (const [key, v] of Object.entries(units)) {
    const p = parseKey(key);
    if (!p) continue;
    if (p.kind === 'f') {
      if (schema.fields.includes(p.field)) out[p.field] = v;
    } else if (schema.collections[p.collection]) {
      (byCollection[p.collection] ??= []).push({ id: p.id, key, v });
    }
  }
  for (const f of schema.fields) {
    if (!(fieldKey(f) in units)) delete out[f];
  }
  for (const [name, def] of Object.entries(schema.collections)) {
    const items = byCollection[name] ?? [];
    const prevList = Array.isArray(prev[name]) ? (prev[name] as unknown[]) : [];
    const prevPos = new Map<string, number>();
    prevList.forEach((x, i) => {
      const id = idOf(def, x);
      if (id && !prevPos.has(id)) prevPos.set(id, i);
    });
    const known = items.filter((x) => prevPos.has(x.id)).sort((a, b) => prevPos.get(a.id)! - prevPos.get(b.id)!);
    const fresh = items
      .filter((x) => !prevPos.has(x.id))
      .sort((a, b) => (ord[a.key] ?? Infinity) - (ord[b.key] ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const list = def.newestFirst ? [...fresh, ...known] : [...known, ...fresh];
    out[name] = list.map((x) => x.v);
  }
  return out as T;
}

/**
 * Sort keys for records about to be created on the server, from their place in
 * the local list (so another device that has never seen them shows them in the
 * same order). Existing records keep the key they already have.
 */
export function sortKeysFor(
  schema: DocSchema,
  doc: Record<string, unknown>,
  ord: Record<string, number>,
  newKeys: Set<string>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, def] of Object.entries(schema.collections)) {
    const list = Array.isArray(doc[name]) ? (doc[name] as unknown[]) : [];
    const keys = list.map((x) => recKey(name, idOf(def, x)));
    if (!keys.some((k) => newKeys.has(k))) continue;
    const now = Date.now();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!newKeys.has(k)) continue;
      let p: number | undefined;
      for (let j = i - 1; j >= 0; j--) {
        const v = out[keys[j]] ?? ord[keys[j]];
        if (v !== undefined) { p = v; break; }
      }
      let n: number | undefined;
      for (let j = i + 1; j < keys.length; j++) {
        if (newKeys.has(keys[j])) continue;
        const v = ord[keys[j]];
        if (v !== undefined) { n = v; break; }
      }
      out[k] =
        p !== undefined && n !== undefined ? (p + n) / 2
        : p !== undefined ? p + 1
        : n !== undefined ? n - 1
        : def.newestFirst ? -now + i : now + i;
    }
  }
  return out;
}
