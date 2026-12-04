'use client';

/**
 * Browser side of multi-device sync (see ./units.ts for the model).
 *
 * A Channel per document (e.g. workspace/co_123) polls the server's change
 * counter — every few seconds while the tab is visible, immediately on focus /
 * reconnect — and fetches the document only when it changed. Engines subscribe
 * to a channel for a slice of the document's units, keep their BASE (last server
 * copy), push local edits as small ops, and merge incoming server copies.
 */

import { applyOps, diffUnits, type Op, type Units } from './units';

export interface Snapshot {
  rev: number;
  units: Units;
  ord: Record<string, number>;
}

export type SyncStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error' | 'denied';

const VISIBLE_MS = 4000;
const HIDDEN_MS = 30000;
const MAX_OPS_PER_REQUEST = 150;

/* -------------------------------- channel ------------------------------- */

class Channel {
  rev = -1;
  last: Snapshot | null = null;
  private subs = new Set<SyncEngine>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pulling: Promise<void> | null = null;
  private again = false;
  private stopped = true;

  constructor(readonly doc: string, readonly id: string) {}

  private url(rev?: number) {
    const q = new URLSearchParams({ doc: this.doc, id: this.id });
    if (rev !== undefined && rev >= 0) q.set('rev', String(rev));
    return `/api/sync?${q.toString()}`;
  }

  subscribe(e: SyncEngine) {
    this.subs.add(e);
    if (this.last) queueMicrotask(() => e.onSnapshot(this.last!));
    if (this.stopped) this.start();
    else void this.pull();
  }

  unsubscribe(e: SyncEngine) {
    this.subs.delete(e);
    if (!this.subs.size) this.stop();
  }

  private onWake = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') void this.pull();
  };

  private start() {
    this.stopped = false;
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.onWake);
      window.addEventListener('online', this.onWake);
      document.addEventListener('visibilitychange', this.onWake);
    }
    void this.pull();
  }

  private stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.onWake);
      window.removeEventListener('online', this.onWake);
      document.removeEventListener('visibilitychange', this.onWake);
    }
    channels.delete(`${this.doc}/${this.id}`);
  }

  private schedule() {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    this.timer = setTimeout(() => void this.pull(), hidden ? HIDDEN_MS : VISIBLE_MS);
  }

  /** Fetch the document if it changed since we last saw it. */
  pull(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.pulling) {
      this.again = true;
      return this.pulling;
    }
    this.pulling = (async () => {
      try {
        const res = await fetch(this.url(this.last ? this.rev : undefined), { cache: 'no-store' });
        if (res.status === 401 || res.status === 403) {
          for (const s of this.subs) s.setStatus('denied');
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as Snapshot & { same?: boolean };
        if (json.same) {
          this.rev = json.rev;
          return;
        }
        const snap: Snapshot = { rev: json.rev, units: json.units ?? {}, ord: json.ord ?? {} };
        this.last = snap;
        this.rev = snap.rev;
        for (const s of this.subs) s.onSnapshot(snap);
      } catch {
        for (const s of this.subs) s.setStatus('offline');
      } finally {
        this.pulling = null;
        if (this.again) {
          this.again = false;
          void this.pull();
        } else {
          this.schedule();
        }
      }
    })();
    return this.pulling;
  }

  /** After one of our pushes: if nobody else wrote meanwhile, just move our
   *  counter; otherwise fetch now. */
  afterPush(rev: number, bumps: number) {
    if (this.rev >= 0 && rev === this.rev + bumps) {
      this.rev = rev;
      if (this.last) this.last = { ...this.last, rev };
    } else {
      void this.pull();
    }
  }

  /** The cached snapshot must reflect our own successful writes, so a late
   *  subscriber doesn't start from a copy that predates them. */
  absorb(ops: Op[]) {
    if (this.last) this.last = { ...this.last, units: applyOps(this.last.units, ops) };
  }
}

const channels = new Map<string, Channel>();
function channel(doc: string, id: string): Channel {
  const key = `${doc}/${id}`;
  let c = channels.get(key);
  if (!c) {
    c = new Channel(doc, id);
    channels.set(key, c);
  }
  return c;
}

/* -------------------------------- engine -------------------------------- */

export interface EngineOptions {
  doc: string;
  id: string;
  /** Which units this engine owns (e.g. only `c:events:*`). Default: all. */
  owns?: (key: string) => boolean;
  /** Local units right now (from the latest rendered state), or null while the
   *  local state isn't this document's (mid account switch) — nothing is sent
   *  or merged then. */
  getLocal: () => Units | null;
  /** Sort keys for records being created (see schemas.sortKeysFor). */
  sortKeys?: (newKeys: Set<string>, ord: Record<string, number>) => Record<string, number>;
  /**
   * Merge a server copy into local state. Called with the previous base and the
   * new remote; must return true if local state is changing (the engine then
   * waits for `localChanged()` before pushing again).
   */
  applyRemote: (base: Units, remote: Units, ord: Record<string, number>) => boolean;
  /**
   * How to treat local data on the very first server copy (no saved base):
   *  'adopt'  — fresh device: the server is the truth (local seed is dropped),
   *             unless the server has nothing yet, then local seeds it.
   *  'legacy' — an old local cache: keep records the server doesn't have
   *             (they're pushed), server wins for everything else.
   */
  firstSync: 'adopt' | 'legacy';
  onStatus?: (s: SyncStatus) => void;
}

const storeKey = (doc: string, id: string, scope: string) => `hv_sync_${doc}_${id}_${scope}`;

export class SyncEngine {
  private base: Units | null = null;
  private ord: Record<string, number> = {};
  private pushing = false;
  private pending: Snapshot | null = null;
  private waitRender = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = 1000;
  private ch: Channel;
  private dead = false;
  status: SyncStatus = 'idle';

  constructor(private o: EngineOptions, private scope = 'all') {
    this.ch = channel(o.doc, o.id);
    try {
      const raw = localStorage.getItem(storeKey(o.doc, o.id, scope));
      if (raw) {
        const p = JSON.parse(raw) as { base?: Units; ord?: Record<string, number> };
        if (p.base && typeof p.base === 'object') this.base = p.base;
        if (p.ord) this.ord = p.ord;
      }
    } catch {
      /* ignore */
    }
  }

  start() {
    this.ch.subscribe(this);
    // Edits made offline / before a reload are pending against the saved base.
    if (this.base) this.schedulePush(300);
  }

  stop() {
    this.dead = true;
    if (this.timer) clearTimeout(this.timer);
    this.ch.unsubscribe(this);
  }

  setStatus(s: SyncStatus) {
    if (this.status === s) return;
    this.status = s;
    this.o.onStatus?.(s);
  }

  private owns = (k: string) => (this.o.owns ? this.o.owns(k) : true);
  private filter(u: Units): Units {
    if (!this.o.owns) return u;
    const out: Units = {};
    for (const k of Object.keys(u)) if (this.o.owns(k)) out[k] = u[k];
    return out;
  }

  private persist() {
    try {
      localStorage.setItem(
        storeKey(this.o.doc, this.o.id, this.scope),
        JSON.stringify({ base: this.base, ord: this.ord }),
      );
    } catch {
      /* quota — the server still has it */
    }
  }

  /** The store calls this after every committed local state change. */
  localChanged() {
    this.waitRender = false;
    this.schedulePush(500);
  }

  schedulePush(ms: number) {
    if (this.dead) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.push(), ms);
  }

  /** Has local state got edits the server hasn't confirmed? */
  hasPending(): boolean {
    const local = this.o.getLocal();
    if (!this.base || !local) return false;
    return diffUnits(this.base, this.filter(local)).length > 0;
  }

  onSnapshot(snap: Snapshot) {
    if (this.dead) return;
    if (this.pushing) {
      this.pending = snap; // applied once our in-flight write lands
      return;
    }
    const rawLocal = this.o.getLocal();
    if (!rawLocal) {
      this.pending = snap; // local state not ready — try again shortly
      setTimeout(() => {
        const p = this.pending;
        this.pending = null;
        if (p) this.onSnapshot(p);
      }, 300);
      return;
    }
    const remote = this.filter(snap.units);
    let base = this.base;
    if (!base) {
      const local = this.filter(rawLocal);
      if (Object.keys(remote).length === 0) {
        base = {}; // empty server: everything local is new → seed it
      } else if (this.o.firstSync === 'legacy') {
        base = {};
        for (const k of Object.keys(local)) if (k in remote) base[k] = local[k];
      } else {
        base = local; // nothing counts as a local edit → server wins
      }
    }
    const changing = this.o.applyRemote(base, remote, snap.ord);
    this.base = remote;
    this.ord = { ...snap.ord };
    this.persist();
    if (changing) this.waitRender = true;
    this.setStatus('saved');
    this.schedulePush(changing ? 1500 : 200);
  }

  /** Send local edits now (keepalive on page hide). */
  flush(keepalive = false) {
    if (this.timer) clearTimeout(this.timer);
    void this.push(keepalive);
  }

  private async push(keepalive = false): Promise<void> {
    if (this.dead || this.pushing || !this.base) return;
    if (this.waitRender) {
      this.schedulePush(300);
      return;
    }
    const rawLocal = this.o.getLocal();
    if (!rawLocal) {
      this.schedulePush(500);
      return;
    }
    const local = this.filter(rawLocal);
    let ops = diffUnits(this.base, local);
    if (!ops.length) {
      if (this.status === 'saving') this.setStatus('saved');
      return;
    }
    const newKeys = new Set(ops.filter((x) => x.t === 'put' && !(x.k in this.base!)).map((x) => x.k));
    if (newKeys.size && this.o.sortKeys) {
      const keys = this.o.sortKeys(newKeys, this.ord);
      ops = ops.map((x) => (x.t === 'put' && keys[x.k] !== undefined ? { ...x, o: keys[x.k] } : x));
      for (const k of Object.keys(keys)) this.ord[k] = keys[k];
    }
    this.pushing = true;
    this.setStatus('saving');
    let ok = true;
    try {
      for (let i = 0; i < ops.length; i += MAX_OPS_PER_REQUEST) {
        const batch = ops.slice(i, i + MAX_OPS_PER_REQUEST);
        const res = await fetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ doc: this.o.doc, id: this.o.id, ops: batch }),
          keepalive: keepalive && i === 0,
        });
        if (res.status === 401 || res.status === 403) {
          // Not allowed — stop retrying these edits; the next pull restores the
          // server's copy.
          this.base = applyOps(this.base!, batch);
          this.setStatus('denied');
          continue;
        }
        if (!res.ok) throw new Error(String(res.status));
        const out = (await res.json()) as { rev: number; results?: string[] };
        // Applied, refused or dropped alike: the server's answer is now the
        // truth for these units; the next pull corrects anything it changed.
        const transient = (out.results ?? []).some((r) => r === 'error');
        const settled = transient ? batch.filter((_, j) => out.results?.[j] !== 'error') : batch;
        this.base = applyOps(this.base!, settled);
        this.ch.absorb(settled);
        this.ch.afterPush(out.rev, 1);
        if (transient) throw new Error('partial');
      }
      this.persist();
      this.retryMs = 1000;
    } catch {
      ok = false;
      this.persist();
      this.setStatus('offline');
      this.schedulePush(this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30000);
    } finally {
      this.pushing = false;
    }
    if (ok && this.status !== 'denied') this.setStatus('saved');
    if (this.pending) {
      const snap = this.pending;
      this.pending = null;
      this.onSnapshot(snap);
    } else if (ok) {
      // More edits may have arrived while we were sending.
      this.schedulePush(400);
    }
  }

  /** Force an immediate check for changes from other devices. */
  refresh() {
    void this.ch.pull();
  }
}

/** One-off writes from places that don't hold the document (e.g. Nova acting
 *  on a company). Applied to the server directly; open devices pick them up on
 *  their next poll. */
export async function sendOps(doc: string, id: string, ops: Op[]): Promise<boolean> {
  if (!ops.length) return true;
  try {
    for (let i = 0; i < ops.length; i += MAX_OPS_PER_REQUEST) {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc, id, ops: ops.slice(i, i + MAX_OPS_PER_REQUEST) }),
      });
      if (!res.ok) return false;
    }
    // Let any open view of this document pick the change up now.
    void channels.get(`${doc}/${id}`)?.pull();
    return true;
  } catch {
    return false;
  }
}

/** Read a whole document once (Nova views of a company). */
export async function fetchSnapshot(doc: string, id: string): Promise<Snapshot | null> {
  try {
    const res = await fetch(`/api/sync?${new URLSearchParams({ doc, id }).toString()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as Snapshot;
    return { rev: j.rev, units: j.units ?? {}, ord: j.ord ?? {} };
  } catch {
    return null;
  }
}
