import 'server-only';

/**
 * Per-company workspace store — the enterprise app's shared, multi-device data
 * layer. Where `tokenStore.server.ts` holds integration tokens, this holds the
 * actual company workspace: users, policies, budgets, bookings, expenses, points,
 * trip plans, policy-change requests, and a settings record (company profile,
 * billing, onboarding, accounting map, history, approval modes, …).
 *
 * Storage is NORMALIZED: one DynamoDB item per entity.
 *   pk = companyId
 *   sk = "<type>#<id>"   e.g. "user#u_123", "booking#bk_9", "settings#root"
 * A Query on pk returns the whole company, so a fresh device loads the live
 * shared workspace instead of per-browser localStorage.
 *
 * When DynamoDB is unconfigured/unreachable (local dev, build, missing IAM) we
 * fall back to an in-process Map so nothing crashes — data just doesn't survive
 * a restart in that mode.
 */

import { WORKSPACE_TABLE, AWS_REGION } from '@/lib/config.server';
import { stripDemoRecords } from './tenantGuard';
import type {
  AppState,
  Booking,
  Budget,
  Expense,
  ExpenseDraft,
  ExpensePreApproval,
  PointsEntry,
  Policy,
  PolicyChangeRequest,
  TripPlan,
  User,
} from '@/lib/types';

export type Role = 'admin' | 'booker' | 'employee';

export interface WorkspaceData {
  state: AppState;
  role: Role;
}

/** The collection fields stored as one item each, keyed by the entity `id`. */
const COLLECTIONS = [
  'users',
  'budgets',
  'policies',
  'bookings',
  'expenses',
  'points',
  'tripPlans',
  'policyChangeRequests',
  'expensePreApprovals',
  'expenseDrafts',
] as const;
type CollectionField = (typeof COLLECTIONS)[number];

// sk prefix per collection field.
const SK_PREFIX: Record<CollectionField, string> = {
  users: 'user',
  budgets: 'budget',
  policies: 'policy',
  bookings: 'booking',
  expenses: 'expense',
  points: 'points',
  tripPlans: 'tripplan',
  policyChangeRequests: 'pcr',
  expensePreApprovals: 'expreq',
  expenseDrafts: 'expdraft',
};
const PREFIX_TO_FIELD: Record<string, CollectionField> = Object.fromEntries(
  Object.entries(SK_PREFIX).map(([field, prefix]) => [prefix, field as CollectionField])
) as Record<string, CollectionField>;

const SETTINGS_SK = 'settings#root';

/** Everything that isn't one of the normalized collections lives in settings. */
interface SettingsRecord {
  company: AppState['company'];
  billing?: AppState['billing'];
  onboarding?: AppState['onboarding'];
  accountingMap: AppState['accountingMap'];
  history: AppState['history'];
  departmentApprovalModes?: AppState['departmentApprovalModes'];
  guestBookingMode?: AppState['guestBookingMode'];
  expenseSettings?: AppState['expenseSettings'];
  integrations: AppState['integrations'];
  activeUserId: string;
  role: Role;
  /** Auto policies: mode, recommendations, change log, department rules. */
  autoPolicy?: AppState['autoPolicy'];
  /** Admin in-app notifications (capped list). */
  notifications?: AppState['notifications'];
  /** Budget-alert dedupe record (threshold → sent at). */
  budgetAlertsSent?: AppState['budgetAlertsSent'];
}

/* ------------------------------------------------------------------ */
/* In-process fallback                                                 */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown> & { pk: string; sk: string };
const mem: Map<string, Map<string, Row>> = (() => {
  const g = globalThis as unknown as { __hvEntWorkspace?: Map<string, Map<string, Row>> };
  if (!g.__hvEntWorkspace) g.__hvEntWorkspace = new Map();
  return g.__hvEntWorkspace;
})();
const memCompany = (id: string) => {
  if (!mem.has(id)) mem.set(id, new Map());
  return mem.get(id)!;
};

/* ------------------------------------------------------------------ */
/* DynamoDB document client (lazy)                                     */
/* ------------------------------------------------------------------ */

type DocClient = {
  query: (args: unknown) => Promise<{ Items?: Row[]; LastEvaluatedKey?: unknown }>;
  batchWrite: (args: unknown) => Promise<unknown>;
  put: (args: unknown) => Promise<unknown>;
};

let docClientPromise: Promise<DocClient | null> | null = null;

async function getDocClient(): Promise<DocClient | null> {
  // WORKSPACE_STORE=memory: in-process store only (local dev / tests without AWS).
  if (!WORKSPACE_TABLE || process.env.WORKSPACE_STORE === 'memory') return null;
  if (docClientPromise) return docClientPromise;
  docClientPromise = (async () => {
    try {
      const [{ DynamoDBClient }, lib] = await Promise.all([
        import('@aws-sdk/client-dynamodb'),
        import('@aws-sdk/lib-dynamodb'),
      ]);
      const base = new DynamoDBClient({ region: AWS_REGION });
      const doc = lib.DynamoDBDocumentClient.from(base, {
        marshallOptions: { removeUndefinedValues: true },
      });
      return {
        query: (args: unknown) =>
          doc.send(new lib.QueryCommand(args as never)) as Promise<{
            Items?: Row[];
            LastEvaluatedKey?: unknown;
          }>,
        batchWrite: (args: unknown) => doc.send(new lib.BatchWriteCommand(args as never)),
        put: (args: unknown) => doc.send(new lib.PutCommand(args as never)),
      };
    } catch (err) {
      console.warn('[workspace] DynamoDB unavailable, using in-memory store:', (err as Error)?.message);
      return null;
    }
  })();
  return docClientPromise;
}

/* ------------------------------------------------------------------ */
/* Serialization                                                       */
/* ------------------------------------------------------------------ */

/** Turn a full workspace into the set of rows it should be stored as. */
function toRows(companyId: string, data: WorkspaceData): Row[] {
  const { state, role } = data;
  const rows: Row[] = [];
  const settings: SettingsRecord = {
    company: state.company,
    billing: state.billing,
    onboarding: state.onboarding,
    accountingMap: state.accountingMap,
    history: state.history,
    departmentApprovalModes: state.departmentApprovalModes,
    guestBookingMode: state.guestBookingMode,
    expenseSettings: state.expenseSettings,
    integrations: state.integrations,
    activeUserId: state.activeUserId,
    role,
    autoPolicy: state.autoPolicy,
    notifications: state.notifications,
    budgetAlertsSent: state.budgetAlertsSent,
  };
  rows.push({ pk: companyId, sk: SETTINGS_SK, data: settings } as Row);
  for (const field of COLLECTIONS) {
    const arr = (state[field] as Array<{ id: string }> | undefined) || [];
    for (const item of arr) {
      if (!item || typeof item.id !== 'string') continue;
      rows.push({ pk: companyId, sk: `${SK_PREFIX[field]}#${item.id}`, data: item } as Row);
    }
  }
  return rows;
}

/** Rebuild a workspace from its stored rows. Returns null if there's no data. */
function fromRows(rows: Row[]): WorkspaceData | null {
  const settingsRow = rows.find((r) => r.sk === SETTINGS_SK);
  // Synced settings live one per row at `cfg#<field>` (src/lib/sync); the old
  // single settings row is only a fallback for workspaces not yet migrated.
  const cfg = rows.filter((r) => prefixOf(r.sk) === 'cfg');
  if (!settingsRow && !cfg.some((r) => r.sk === 'cfg#company')) return null;
  const settings = { ...((settingsRow?.data as SettingsRecord | undefined) ?? {}) } as SettingsRecord & Record<string, unknown>;
  for (const r of cfg) settings[String(r.sk).slice(4)] = r.data;
  const notifRows = rows.filter((r) => prefixOf(r.sk) === 'notif');
  if (notifRows.length) settings.notifications = notifRows.map((r) => r.data) as AppState['notifications'];

  const collections: Record<CollectionField, unknown[]> = {
    users: [],
    budgets: [],
    policies: [],
    bookings: [],
    expenses: [],
    points: [],
    tripPlans: [],
    policyChangeRequests: [],
    expensePreApprovals: [],
    expenseDrafts: [],
  };
  for (const r of rows) {
    if (r.sk === SETTINGS_SK) continue;
    const prefix = String(r.sk).split('#')[0];
    const field = PREFIX_TO_FIELD[prefix];
    if (field) collections[field].push(r.data);
  }

  const state: AppState = {
    company: settings.company,
    users: collections.users as User[],
    budgets: collections.budgets as Budget[],
    policies: collections.policies as Policy[],
    bookings: collections.bookings as Booking[],
    expenses: collections.expenses as Expense[],
    points: collections.points as PointsEntry[],
    integrations: settings.integrations,
    billing: settings.billing,
    onboarding: settings.onboarding,
    accountingMap: settings.accountingMap,
    history: settings.history,
    departmentApprovalModes: settings.departmentApprovalModes,
    guestBookingMode: settings.guestBookingMode,
    policyChangeRequests: collections.policyChangeRequests as PolicyChangeRequest[],
    tripPlans: collections.tripPlans as TripPlan[],
    expenseSettings: settings.expenseSettings,
    expensePreApprovals: collections.expensePreApprovals as ExpensePreApproval[],
    expenseDrafts: collections.expenseDrafts as ExpenseDraft[],
    activeUserId: settings.activeUserId,
    autoPolicy: settings.autoPolicy,
    notifications: settings.notifications,
    budgetAlertsSent: settings.budgetAlertsSent,
    checkoutFields: (settings as Record<string, unknown>).checkoutFields as AppState['checkoutFields'],
  };
  return { state, role: settings.role || 'admin' };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

async function queryAll(companyId: string): Promise<Row[]> {
  const doc = await getDocClient();
  if (!doc) return [...memCompany(companyId).values()];
  const out: Row[] = [];
  let startKey: unknown = undefined;
  do {
    const res = await doc.query({
      TableName: WORKSPACE_TABLE,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': companyId },
      ExclusiveStartKey: startKey,
      ConsistentRead: true,
    });
    out.push(...(res.Items || []));
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  return out;
}

export async function loadWorkspace(companyId: string): Promise<WorkspaceData | null> {
  if (!companyId) return null;
  try {
    const rows = await queryAll(companyId);
    return cleanLoaded(companyId, fromRows(rows));
  } catch (err) {
    console.error('[workspace] load failed:', (err as Error)?.message);
    return cleanLoaded(companyId, fromRows([...memCompany(companyId).values()]));
  }
}

/** A loaded workspace is always this company's, with no demo records in it. */
function cleanLoaded(companyId: string, data: WorkspaceData | null): WorkspaceData | null {
  if (!data?.state) return data;
  if (data.state.company?.id && data.state.company.id !== companyId) {
    console.error('[workspace] refusing to return a workspace stamped for another company', companyId);
    return null;
  }
  return { ...data, state: stripDemoRecords(data.state) };
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

const prefixOf = (sk: string) => String(sk).split('#')[0];

/**
 * Core write: upsert `desired` rows and delete stored rows **only** under the
 * `managedPrefixes` that are no longer present. Rows under any other prefix are
 * left untouched, so independent writers (main workspace, events, CRM) can share
 * the same partition without clobbering each other.
 */
async function writeScoped(
  pk: string,
  desired: Row[],
  managedPrefixes: Set<string>
): Promise<void> {
  const desiredSks = new Set(desired.map((r) => r.sk));

  let existingSks: string[] = [];
  try {
    const existing = await queryAll(pk);
    existingSks = existing.map((r) => String(r.sk));
  } catch {
    existingSks = [...memCompany(pk).keys()];
  }
  const toDelete = existingSks.filter(
    (sk) => managedPrefixes.has(prefixOf(sk)) && !desiredSks.has(sk)
  );

  // In-process mirror: replace only the managed-prefix rows.
  const bucket = memCompany(pk);
  for (const sk of toDelete) bucket.delete(sk);
  for (const r of desired) bucket.set(r.sk, r);

  const doc = await getDocClient();
  if (!doc) return;

  const requests = [
    ...desired.map((Item) => ({ PutRequest: { Item } })),
    ...toDelete.map((sk) => ({ DeleteRequest: { Key: { pk, sk } } })),
  ];
  try {
    for (const group of chunk(requests, 25)) {
      await doc.batchWrite({ RequestItems: { [WORKSPACE_TABLE]: group } });
    }
  } catch (err) {
    console.error('[workspace] save failed:', (err as Error)?.message);
  }
  await bumpRev(pk);
}

/** Append a single row without deleting anything (for append-only logs). */
async function putOne(pk: string, sk: string, data: unknown): Promise<void> {
  const prev = memCompany(pk).get(sk);
  const row = { pk, sk, data, ...(typeof prev?.ord === 'number' ? { ord: prev.ord } : {}), ver: newVer() } as Row;
  memCompany(pk).set(sk, row);
  const doc = await getDocClient();
  if (doc) {
    try {
      await doc.batchWrite({ RequestItems: { [WORKSPACE_TABLE]: [{ PutRequest: { Item: row } }] } });
    } catch (err) {
      console.error('[workspace] putOne failed:', (err as Error)?.message);
    }
  }
  await bumpRev(pk);
}

/* ------------------------------------------------------------------ */
/* Row-level primitives for multi-device sync (src/lib/sync)           */
/* ------------------------------------------------------------------ */

export type StoredRow = Row & { data?: unknown; ord?: number; ver?: string };

const REV_SK = 'rev#root';
export const newVer = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Every row in a partition (strongly consistent). */
export async function queryRows(pk: string): Promise<StoredRow[]> {
  if (!pk) return [];
  // Strict: a failed database read must surface (the device retries) rather
  // than serve this container's partial in-memory copy as if it were the truth.
  return (await queryAll(pk)) as StoredRow[];
}

/** One row (strongly consistent), null when absent. */
export async function getRow(pk: string, sk: string): Promise<StoredRow | null> {
  const doc = await getDocClient();
  if (!doc) return (memCompany(pk).get(sk) as StoredRow | undefined) ?? null;
  return queryOne(doc, pk, sk);
}

/** One row by key via Query (the table's existing read permission). */
async function queryOne(doc: DocClient, pk: string, sk: string): Promise<StoredRow | null> {
  const res = await doc.query({
    TableName: WORKSPACE_TABLE,
    KeyConditionExpression: 'pk = :pk AND sk = :sk',
    ExpressionAttributeValues: { ':pk': pk, ':sk': sk },
    ConsistentRead: true,
  });
  return (res.Items?.[0] as StoredRow | undefined) ?? null;
}

/**
 * Write a row only if it still has the version we read (`expectedVer`), or —
 * with `expectedVer === null` — only if it doesn't exist yet. Returns false on a
 * lost race so the caller can re-read and retry.
 */
export async function putRowIfVersion(row: StoredRow, expectedVer: string | null | undefined): Promise<boolean> {
  const bucket = memCompany(row.pk);
  const doc = await getDocClient();
  if (!doc) {
    const cur = bucket.get(row.sk) as StoredRow | undefined;
    if (expectedVer === null ? !!cur : (cur?.ver ?? undefined) !== (expectedVer ?? undefined)) return false;
    bucket.set(row.sk, row);
    return true;
  }
  try {
    await doc.put({
      TableName: WORKSPACE_TABLE,
      Item: row,
      ...(expectedVer === null
        ? { ConditionExpression: 'attribute_not_exists(sk)' }
        : expectedVer === undefined
          ? { ConditionExpression: 'attribute_exists(sk) AND attribute_not_exists(ver)' }
          : { ConditionExpression: 'ver = :v', ExpressionAttributeValues: { ':v': expectedVer } }),
    });
    bucket.set(row.sk, row);
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

/** Unconditional batch upsert / delete (new records, seeding, deletes). */
export async function writeRows(pk: string, puts: StoredRow[], deletes: string[]): Promise<void> {
  const bucket = memCompany(pk);
  for (const sk of deletes) bucket.delete(sk);
  for (const r of puts) bucket.set(r.sk, r);
  const doc = await getDocClient();
  if (!doc) return;
  const requests = [
    ...puts.map((Item) => ({ PutRequest: { Item } })),
    ...deletes.map((sk) => ({ DeleteRequest: { Key: { pk, sk } } })),
  ];
  for (const group of chunk(requests, 25)) {
    let pending: unknown = { [WORKSPACE_TABLE]: group };
    for (let attempt = 0; attempt < 5 && pending; attempt++) {
      const res = (await doc.batchWrite({ RequestItems: pending })) as { UnprocessedItems?: Record<string, unknown[]> };
      const left = res?.UnprocessedItems?.[WORKSPACE_TABLE];
      pending = left && left.length ? { [WORKSPACE_TABLE]: left } : null;
      if (pending) await new Promise((r) => setTimeout(r, 50 * 2 ** attempt));
    }
  }
}

const memRev = (() => {
  const g = globalThis as unknown as { __hvEntRev?: Map<string, number> };
  if (!g.__hvEntRev) g.__hvEntRev = new Map();
  return g.__hvEntRev;
})();

/** The partition's change counter: bumped after every write, so a device can
 *  tell with one cheap read whether anything changed since it last looked. */
export async function getRev(pk: string): Promise<number> {
  const doc = await getDocClient();
  if (!doc) return memRev.get(pk) ?? 0;
  const row = await queryOne(doc, pk, REV_SK);
  return Number((row as { rev?: number } | null)?.rev ?? 0);
}

export async function bumpRev(pk: string): Promise<number> {
  const next = (memRev.get(pk) ?? 0) + 1;
  memRev.set(pk, next);
  const doc = await getDocClient();
  if (!doc) return next;
  // Compare-and-set with a conditional PutItem (no UpdateItem needed).
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const cur = Number(((await queryOne(doc, pk, REV_SK)) as { rev?: number } | null)?.rev ?? 0);
      await doc.put({
        TableName: WORKSPACE_TABLE,
        Item: { pk, sk: REV_SK, rev: cur + 1 },
        ConditionExpression: 'attribute_not_exists(sk) OR rev = :cur',
        ExpressionAttributeValues: { ':cur': cur },
      });
      memRev.set(pk, cur + 1);
      return cur + 1;
    } catch (err) {
      if ((err as { name?: string })?.name !== 'ConditionalCheckFailedException') {
        console.error('[workspace] rev bump failed:', (err as Error)?.message);
        return next;
      }
      await new Promise((r) => setTimeout(r, 10 + Math.random() * 40));
    }
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Access audit log — every time a rep enters a customer account       */
/* ------------------------------------------------------------------ */

const AUDIT_PK = 'audit';

export interface AccessLogEntry {
  id: string;
  companyId: string;
  companyName: string;
  repName: string;
  reason: string;
  comment?: string;
  /** ISO timestamp. */
  at: string;
}

/** Record one account-access event (append-only, internal). */
export async function appendAccessLog(entry: AccessLogEntry): Promise<void> {
  await putOne(AUDIT_PK, `access#${entry.id}`, entry);
}

/** Read the access log, newest first — all, or just one company's. */
export async function loadAccessLog(companyId?: string): Promise<AccessLogEntry[]> {
  const all = await loadCollection<AccessLogEntry>(AUDIT_PK, 'access');
  const rows = companyId ? all.filter((e) => e.companyId === companyId) : all;
  return rows.sort((a, b) => (a.at < b.at ? 1 : -1));
}

// Prefixes the main workspace owns (everything except events, which are synced
// separately but live in the same company partition).
const MAIN_PREFIXES = new Set<string>([
  'settings',
  ...Object.values(SK_PREFIX),
]);

/**
 * Persist the main company workspace (settings + the normalized collections),
 * leaving event rows (synced separately) untouched.
 */
export async function saveWorkspace(
  companyId: string,
  data: WorkspaceData
): Promise<void> {
  if (!companyId) return;
  // Tenant isolation: a workspace is only ever saved under its own company,
  // and a real company can never store the demo company's records.
  const stamped = data.state?.company?.id;
  if (stamped && stamped !== companyId) {
    throw new Error('Workspace belongs to a different company.');
  }
  // (The anonymous demo workspace never reaches here — the browser only syncs
  // accounts with an id. A CRM account that shares the demo id, like Northwind
  // in Nova, must still sync.)
  const clean = { ...data, state: stripDemoRecords(data.state) };
  await writeScoped(companyId, toRows(companyId, clean), MAIN_PREFIXES);
}

/* ------------------------------------------------------------------ */
/* Generic per-prefix collection sync (events, CRM, …)                 */
/* ------------------------------------------------------------------ */

/** Load every item stored under `<prefix>#*` in a partition. */
export async function loadCollection<T = unknown>(
  pk: string,
  prefix: string
): Promise<T[]> {
  if (!pk) return [];
  let rows: Row[];
  try {
    rows = await queryAll(pk);
  } catch {
    rows = [...memCompany(pk).values()];
  }
  return rows.filter((r) => prefixOf(r.sk) === prefix).map((r) => r.data as T);
}

/** Replace the `<prefix>#*` items in a partition (puts + scoped deletes).
 *  `keyOf` extracts each item's id — defaults to `item.id`. */
export async function saveCollection<T>(
  pk: string,
  prefix: string,
  items: T[],
  keyOf: (item: T) => string = (it) => (it as unknown as { id: string }).id
): Promise<void> {
  if (!pk) return;
  const desired: Row[] = items
    .map((it) => ({ item: it, key: keyOf(it) }))
    .filter((x) => typeof x.key === 'string' && x.key.length > 0)
    .map((x) => ({ pk, sk: `${prefix}#${x.key}`, data: x.item }) as Row);
  await writeScoped(pk, desired, new Set([prefix]));
}

/** Read a single settings-style record stored at `<name>#root`. */
export async function loadRecord<T = unknown>(
  pk: string,
  name: string
): Promise<T | null> {
  if (!pk) return null;
  let rows: Row[];
  try {
    rows = await queryAll(pk);
  } catch {
    rows = [...memCompany(pk).values()];
  }
  const row = rows.find((r) => r.sk === `${name}#root`);
  return row ? (row.data as T) : null;
}

/** Write a single settings-style record at `<name>#root`. */
export async function saveRecord(
  pk: string,
  name: string,
  data: unknown
): Promise<void> {
  if (!pk) return;
  await writeScoped(pk, [{ pk, sk: `${name}#root`, data } as Row], new Set([name]));
}

/* ------------------------------------------------------------------ */
/* Single-item helpers (invoices, payment proofs)                      */
/* ------------------------------------------------------------------ */

/** Upsert ONE item at `<prefix>#<key>` without touching any other row. */
export async function putCollectionItem(
  pk: string,
  prefix: string,
  key: string,
  item: unknown
): Promise<void> {
  if (!pk || !key) return;
  await putOne(pk, `${prefix}#${key}`, item);
}

/**
 * Write ONE item at `<prefix>#<key>` only if nothing is stored there yet.
 * Returns true when this caller created it (DynamoDB conditional put, so it is
 * atomic across server instances), false when it already existed. Used as an
 * idempotency claim, e.g. "this budget alert was already sent this period".
 */
export async function claimCollectionItem(
  pk: string,
  prefix: string,
  key: string,
  item: unknown
): Promise<boolean> {
  if (!pk || !key) return false;
  const sk = `${prefix}#${key}`;
  const local = memCompany(pk);
  const doc = await getDocClient();
  if (!doc) {
    if (local.has(sk)) return false;
    local.set(sk, { pk, sk, data: item } as Row);
    return true;
  }
  try {
    await doc.put({
      TableName: WORKSPACE_TABLE,
      Item: { pk, sk, data: item },
      ConditionExpression: 'attribute_not_exists(sk)',
    });
    local.set(sk, { pk, sk, data: item } as Row);
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    // Store unreachable: fall back to this process's memory so we still dedupe locally.
    if (local.has(sk)) return false;
    local.set(sk, { pk, sk, data: item } as Row);
    return true;
  }
}

/** Read ONE item at `<prefix>#<key>` (null when missing). */
export async function loadCollectionItem<T = unknown>(
  pk: string,
  prefix: string,
  key: string
): Promise<T | null> {
  if (!pk || !key) return null;
  const sk = `${prefix}#${key}`;
  const fromMem = () => (memCompany(pk).get(sk)?.data as T | undefined) ?? null;
  const doc = await getDocClient();
  if (!doc) return fromMem();
  try {
    const res = await doc.query({
      TableName: WORKSPACE_TABLE,
      KeyConditionExpression: 'pk = :pk AND sk = :sk',
      ExpressionAttributeValues: { ':pk': pk, ':sk': sk },
    });
    const row = res.Items?.[0];
    return row ? (row.data as T) : fromMem();
  } catch {
    return fromMem();
  }
}
