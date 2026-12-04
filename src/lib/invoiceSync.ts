'use client';

/**
 * Client side of the shared invoices (see sharedInvoices.ts + the
 * /api/workspace/invoices route). One in-memory cache per company, mirrored to
 * localStorage for instant first paint, and kept live by:
 *   • polling the server while the tab is visible (Enterprise ↔ Nova on
 *     different devices see each other's changes within seconds),
 *   • refetch on window focus / tab becoming visible,
 *   • `storage` events + a BroadcastChannel so other tabs in the same browser
 *     update immediately after a write.
 * Writes are operations (report / confirm / void …) applied optimistically and
 * then by the server to the latest stored record.
 */

import { useCallback, useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import {
  applyInvoiceOp,
  buildPeriodInvoices,
  invoiceDunning,
  isTouched,
  linesSignature,
  type InvoiceActor,
  type InvoiceBillTo,
  type InvoiceOp,
  type InvoiceTerms,
  type SharedInvoice,
} from './sharedInvoices';

interface Entry {
  list: SharedInvoice[];
  /** True once the server answered at least once (or a cached copy exists). */
  ready: boolean;
  /** Last fetch failed (offline / server error). */
  error: boolean;
  /** The company's payment terms (from the server; undefined until loaded). */
  terms?: InvoiceTerms;
}

const EMPTY: Entry = { list: [], ready: false, error: false };
const mem = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const polls = new Map<string, Map<symbol, number>>();
const timers = new Map<string, { ms: number; handle: ReturnType<typeof setInterval> }>();
const seedFlags = new Map<string, boolean>();
const inflight = new Map<string, Promise<SharedInvoice[] | null>>();
const proofCache = new Map<string, string>();

const lsKey = (id: string) => `hv_inv_cache_${id}`;
const CHANNEL = 'hv-invoices';

/* ----------------------------- cache ----------------------------- */

function snapshot(id: string): Entry {
  const hit = mem.get(id);
  if (hit) return hit;
  try {
    const raw = localStorage.getItem(lsKey(id));
    if (raw) {
      const list = JSON.parse(raw) as SharedInvoice[];
      if (Array.isArray(list)) {
        const e: Entry = { list, ready: true, error: false };
        mem.set(id, e);
        return e;
      }
    }
  } catch {
    /* ignore */
  }
  mem.set(id, EMPTY);
  return EMPTY;
}

function notify(id: string) {
  listeners.get(id)?.forEach((cb) => cb());
}

let channel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (channel) return channel;
  try {
    if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL);
  } catch {
    channel = null;
  }
  return channel;
}

function writeCache(
  id: string,
  list: SharedInvoice[],
  opts: { broadcast?: boolean; error?: boolean; terms?: InvoiceTerms } = {}
) {
  const terms = opts.terms ?? mem.get(id)?.terms ?? list.find((i) => i.companyTerms)?.companyTerms;
  mem.set(id, { list, ready: true, error: !!opts.error, terms });
  try {
    localStorage.setItem(lsKey(id), JSON.stringify(list));
  } catch {
    /* quota — memory copy still works */
  }
  notify(id);
  if (opts.broadcast) {
    try {
      getChannel()?.postMessage({ companyId: id });
    } catch {
      /* ignore */
    }
  }
}

function markError(id: string) {
  const cur = snapshot(id);
  mem.set(id, { ...cur, ready: true, error: true });
  notify(id);
}

function upsert(list: SharedInvoice[], inv: SharedInvoice): SharedInvoice[] {
  const i = list.findIndex((x) => x.id === inv.id);
  return i >= 0 ? list.map((x) => (x.id === inv.id ? inv : x)) : [inv, ...list];
}

/** Treat the newer of two copies (by rev, then updatedAt) as current. */
function newer(a: SharedInvoice | undefined, b: SharedInvoice): SharedInvoice {
  if (!a) return b;
  if ((b.rev ?? 0) !== (a.rev ?? 0)) return (b.rev ?? 0) > (a.rev ?? 0) ? b : a;
  return (b.updatedAt || '') >= (a.updatedAt || '') ? b : a;
}

/* ----------------------------- global wiring ----------------------------- */

let wired = false;
function wireGlobal() {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  const refetchAll = () => {
    for (const id of polls.keys()) void refreshInvoices(id);
  };
  window.addEventListener('focus', refetchAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refetchAll();
  });
  // Another tab wrote the cache → adopt it now.
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('hv_inv_cache_') || !e.newValue) return;
    const id = e.key.slice('hv_inv_cache_'.length);
    try {
      const list = JSON.parse(e.newValue) as SharedInvoice[];
      if (Array.isArray(list)) {
        mem.set(id, { list, ready: true, error: false });
        notify(id);
      }
    } catch {
      /* ignore */
    }
  });
  const ch = getChannel();
  if (ch) {
    ch.onmessage = (ev: MessageEvent<{ companyId?: string }>) => {
      const id = ev.data?.companyId;
      if (id) void refreshInvoices(id);
    };
  }
}

function restartTimer(id: string) {
  const subs = polls.get(id);
  const ms = subs && subs.size ? Math.min(...subs.values()) : 0;
  const cur = timers.get(id);
  if (cur && cur.ms === ms) return;
  if (cur) clearInterval(cur.handle);
  timers.delete(id);
  if (!ms) return;
  const handle = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    void refreshInvoices(id);
  }, ms);
  timers.set(id, { ms, handle });
}

function registerPoll(id: string, ms: number): () => void {
  wireGlobal();
  const key = Symbol(id);
  if (!polls.has(id)) polls.set(id, new Map());
  polls.get(id)!.set(key, ms);
  restartTimer(id);
  return () => {
    const subs = polls.get(id);
    subs?.delete(key);
    if (subs && subs.size === 0) polls.delete(id);
    restartTimer(id);
  };
}

/* ----------------------------- server I/O ----------------------------- */

/** Fetch a company's invoices from the shared store and update the cache. */
export function refreshInvoices(id: string): Promise<SharedInvoice[] | null> {
  if (!id) return Promise.resolve(null);
  const existing = inflight.get(id);
  if (existing) return existing;
  const seed = seedFlags.get(id) ?? true;
  const p = (async () => {
    try {
      const res = await fetch(
        `/api/workspace/invoices?companyId=${encodeURIComponent(id)}${seed ? '' : '&seed=0'}`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { invoices?: SharedInvoice[]; terms?: InvoiceTerms };
      const list = Array.isArray(json.invoices) ? json.invoices : [];
      const cur = snapshot(id);
      if (
        !cur.ready ||
        cur.error ||
        JSON.stringify(cur.list) !== JSON.stringify(list) ||
        JSON.stringify(cur.terms) !== JSON.stringify(json.terms)
      ) {
        writeCache(id, list, { terms: json.terms });
      }
      return list;
    } catch {
      markError(id);
      return null;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, p);
  return p;
}

/** Batch-load several companies (Nova overview). */
export async function refreshInvoicesFor(ids: string[]): Promise<void> {
  const list = ids.filter(Boolean);
  if (!list.length) return;
  try {
    const res = await fetch(
      `/api/workspace/invoices?companyIds=${encodeURIComponent(list.join(','))}`,
      { cache: 'no-store' }
    );
    if (!res.ok) throw new Error(String(res.status));
    const json = (await res.json()) as {
      byCompany?: Record<string, SharedInvoice[]>;
      termsByCompany?: Record<string, InvoiceTerms>;
    };
    for (const id of list) {
      const next = json.byCompany?.[id];
      if (!Array.isArray(next)) continue;
      const cur = snapshot(id);
      const terms = json.termsByCompany?.[id];
      if (!cur.ready || JSON.stringify(cur.list) !== JSON.stringify(next) || JSON.stringify(cur.terms) !== JSON.stringify(terms))
        writeCache(id, next, { terms });
    }
  } catch {
    list.forEach(markError);
  }
}

export type OpResult = { ok: true; invoice: SharedInvoice | null } | { ok: false; error: string };

/**
 * Apply an operation: optimistic local update → server applies it to the
 * latest stored record → cache adopts the server's copy and pings other tabs.
 */
export async function runInvoiceOp(
  companyId: string,
  invoiceId: string,
  op: InvoiceOp,
  actor: InvoiceActor
): Promise<OpResult> {
  const before = snapshot(companyId).list;
  const cur = before.find((i) => i.id === invoiceId) ?? null;

  // Keep the (possibly large) proof out of the local cache; remember it in memory.
  let localOp: InvoiceOp = op;
  if (op.type === 'report_payment' && op.report.proof?.dataUrl) {
    proofCache.set(op.report.proof.id, op.report.proof.dataUrl);
    localOp = {
      ...op,
      report: { ...op.report, proof: { ...op.report.proof, dataUrl: undefined } },
    };
  }
  try {
    const optimistic = applyInvoiceOp(cur, localOp, actor, new Date().toISOString());
    if (optimistic) writeCache(companyId, upsert(before, optimistic));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }

  try {
    const res = await fetch('/api/workspace/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, invoiceId, op, actor }),
    });
    const json = (await res.json().catch(() => ({}))) as { invoice?: SharedInvoice; error?: string };
    if (!res.ok) {
      writeCache(companyId, before);
      return { ok: false, error: json.error || 'Something went wrong — please try again.' };
    }
    const latest = snapshot(companyId).list;
    if (json.invoice) {
      writeCache(companyId, upsert(latest, newer(undefined, json.invoice)), { broadcast: true });
    }
    return { ok: true, invoice: json.invoice ?? null };
  } catch {
    writeCache(companyId, before);
    return { ok: false, error: "Couldn't reach HeyVacay — check your connection and try again." };
  }
}

/**
 * Save a company's payment terms (HeyVacay staff, from Nova). The server
 * refuses this for customer sessions. Refreshes the invoices so every due date
 * and late fee is recomputed from the new terms.
 */
export async function saveInvoiceTerms(
  companyId: string,
  terms: Partial<InvoiceTerms>,
  actor: InvoiceActor
): Promise<{ ok: true; terms: InvoiceTerms } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/workspace/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, action: 'set_terms', terms, actor }),
    });
    const json = (await res.json().catch(() => ({}))) as { terms?: InvoiceTerms; error?: string };
    if (!res.ok || !json.terms) return { ok: false, error: json.error || 'Couldn’t save the terms.' };
    const cur = snapshot(companyId);
    writeCache(
      companyId,
      cur.list.map((i) => ({ ...i, companyTerms: json.terms })),
      { terms: json.terms, broadcast: true }
    );
    void refreshInvoices(companyId);
    return { ok: true, terms: json.terms };
  } catch {
    return { ok: false, error: "Couldn't reach HeyVacay — check your connection and try again." };
  }
}

/** Load a proof-of-payment file (data URL). Cached in memory. */
export async function fetchProof(companyId: string, proofId: string): Promise<string | null> {
  const hit = proofCache.get(proofId);
  if (hit) return hit;
  try {
    const res = await fetch(
      `/api/workspace/invoices?companyId=${encodeURIComponent(companyId)}&proofId=${encodeURIComponent(proofId)}`
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { proof?: { dataUrl?: string } };
    const url = json.proof?.dataUrl || null;
    if (url) proofCache.set(proofId, url);
    return url;
  } catch {
    return null;
  }
}

/* ----------------------------- hooks ----------------------------- */

/** The demo seed is skipped in the "fresh company" experience. */
export function enterpriseSeedAllowed(): boolean {
  try {
    return localStorage.getItem('hv_ent_experience') !== 'fresh';
  } catch {
    return true;
  }
}

/**
 * Live invoices for one company. `pollMs` sets how often the server is checked
 * while the tab is visible (the fastest subscriber wins).
 */
export function useCompanyInvoices(
  companyId: string | null | undefined,
  opts: { enabled?: boolean; pollMs?: number; seed?: boolean } = {}
): {
  invoices: SharedInvoice[];
  ready: boolean;
  error: boolean;
  refresh: () => void;
  terms: InvoiceTerms | undefined;
} {
  const { enabled = true, pollMs = 5000, seed } = opts;
  const id = enabled && companyId ? companyId : '';
  const subscribe = useCallback(
    (cb: () => void) => {
      if (!id) return () => {};
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id)!.add(cb);
      return () => {
        listeners.get(id)?.delete(cb);
      };
    },
    [id]
  );
  const entry = useSyncExternalStore(
    subscribe,
    () => (id ? snapshot(id) : EMPTY),
    () => EMPTY
  );
  useEffect(() => {
    if (!id) return;
    if (seed !== undefined && !seedFlags.has(id)) seedFlags.set(id, seed);
    const off = registerPoll(id, pollMs);
    void refreshInvoices(id);
    return off;
  }, [id, pollMs, seed]);
  const refresh = useCallback(() => {
    if (id) void refreshInvoices(id);
  }, [id]);
  return { invoices: entry.list, ready: entry.ready, error: entry.error, refresh, terms: entry.terms };
}

/** Invoices for many companies at once (Nova Invoicing overview). */
export function useInvoicesForCompanies(
  ids: string[],
  pollMs = 10000
): { byCompany: Record<string, SharedInvoice[]>; ready: boolean } {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [mounted, setMounted] = useReducer(() => true, false);
  const key = ids.join(',');
  useEffect(() => {
    setMounted();
    const list = key ? key.split(',') : [];
    wireGlobal();
    const offs = list.map((id) => {
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id)!.add(force);
      return () => listeners.get(id)?.delete(force);
    });
    void refreshInvoicesFor(list);
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshInvoicesFor(list);
    }, pollMs);
    const onFocus = () => void refreshInvoicesFor(list);
    window.addEventListener('focus', onFocus);
    return () => {
      offs.forEach((f) => f());
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [key, pollMs]);
  const byCompany: Record<string, SharedInvoice[]> = {};
  let ready = mounted && ids.length > 0;
  if (mounted) {
    for (const id of ids) {
      const e = snapshot(id);
      byCompany[id] = e.list;
      if (!e.ready) ready = false;
    }
  }
  return { byCompany, ready: mounted && (ready || ids.length === 0) };
}

/** Collections state from the shared invoices (replaces per-browser flags). */
export function useInvoiceDunning(companyId: string | null | undefined, enabled: boolean) {
  const { invoices } = useCompanyInvoices(companyId, {
    enabled,
    pollMs: 30000,
  });
  return useMemo(
    () =>
      enabled
        ? invoiceDunning(invoices)
        : { level: 'ok' as const, weeksLate: 0, balance: 0 },
    [enabled, invoices]
  );
}

/* ----------------------------- period sync ----------------------------- */

const attempted = new Set<string>();

/**
 * Materialize this company's booking (period) invoices in the shared store:
 * creates missing months and refreshes the lines of untouched ones. Idempotent
 * — Enterprise and Nova can both run it; the server keeps one copy.
 */
export function usePeriodInvoiceSync(input: {
  companyId: string | null | undefined;
  enabled: boolean;
  ready: boolean;
  invoices: SharedInvoice[];
  bookings: Parameters<typeof buildPeriodInvoices>[0]['bookings'] | undefined;
  userName: (id: string) => string;
  billTo: InvoiceBillTo;
  /** Company payment terms (the server rebuilds the invoice with them anyway). */
  terms?: InvoiceTerms;
}) {
  const { companyId, enabled, ready, invoices, bookings, userName, billTo, terms } = input;
  const billKey = JSON.stringify(billTo);
  useEffect(() => {
    if (!enabled || !ready || !companyId || !bookings) return;
    const desired = buildPeriodInvoices({
      companyId,
      bookings,
      userName,
      billTo: JSON.parse(billKey) as InvoiceBillTo,
      nowIso: new Date().toISOString(),
      terms,
    });
    const todo = desired.filter((d) => {
      const cur = invoices.find((i) => i.id === d.id);
      if (cur && (isTouched(cur) || linesSignature(cur.lines) === linesSignature(d.lines))) return false;
      const k = `${companyId}:${d.id}:${linesSignature(d.lines)}`;
      if (attempted.has(k)) return false;
      attempted.add(k);
      return true;
    });
    if (!todo.length) return;
    void (async () => {
      for (const d of todo) {
        await runInvoiceOp(companyId, d.id, { type: 'sync_period', invoice: d }, {
          name: 'HeyVacay billing',
          side: 'system',
        });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ready, companyId, bookings, invoices, billKey, terms]);
}
