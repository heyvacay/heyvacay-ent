'use client';

/**
 * Undo-able approvals.
 *
 * Approving a trip no longer books it instantly: it starts a 10-second undo
 * window. Until the timer runs out the manager can Undo — nothing is booked, no
 * email is sent, the request stays pending. At zero the existing booking
 * process runs exactly as before (live supplier booking via the store's
 * approveBookingLive / resolvePlanLive + the traveler emails).
 *
 * Where the timer lives: this provider is mounted once in the /app layout, above
 * every page, so a countdown keeps running (and completes) when the manager
 * navigates elsewhere in the app. The floating <ApprovalUndoToasts/> (mounted in
 * AppShell) shows every live countdown wherever the manager is; pages that show
 * the countdown inline register it so it isn't shown twice.
 *
 * Leaving the page:
 *  - In-app links (including plain <a href="/app/…"> buttons) are routed through
 *    the client router while a countdown is live, so it isn't lost to a full
 *    page load.
 *  - A hard reload resumes the countdown from sessionStorage (same tab only); an
 *    approval whose window elapsed during the reload runs right away.
 *  - Closing the tab prompts the browser's "leave site?" warning; if the manager
 *    leaves anyway nothing is booked and the request simply stays pending (the
 *    safe outcome — no silent half-approval).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { useStore } from './store';
import { sendEmail } from './email';
import { notifyChat } from './notify';
import { dateRange } from './format';
import type { AutoBookResult } from './approvalBooking';

export const UNDO_WINDOW_MS = 10_000;
const STORAGE_KEY = 'hv_ent_pending_approvals';

export type PendingKind = 'booking' | 'plan';
export type PendingStatus = 'counting' | 'running' | 'done';
export type OutcomeTone = 'success' | 'warning' | 'error';

export interface PlanOutcome {
  status: 'booked' | 'needs_reconfirm' | 'declined';
  message?: string;
}

export interface PendingApproval {
  key: string;
  kind: PendingKind;
  id: string;
  /** What's being approved, e.g. "SFO → JFK" or "Package · Austin". */
  title: string;
  /** Who it's for, e.g. the traveler's name. */
  subtitle?: string;
  /** Where to review it. */
  href: string;
  note?: string;
  noteVisible?: boolean;
  startedAt: number;
  deadline: number;
  status: PendingStatus;
  bookingResult?: AutoBookResult;
  planResult?: PlanOutcome;
  outcome?: { tone: OutcomeTone; headline: string };
  /** Hidden from the floating tray (the manager closed it / it auto-cleared). */
  dismissed?: boolean;
}

export interface ApproveRequest {
  kind: PendingKind;
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  note?: string;
  noteVisible?: boolean;
}

interface PendingApprovalsApi {
  entries: PendingApproval[];
  /** Start the 10s undo window for an approval. Idempotent per item. */
  approveWithUndo: (req: ApproveRequest) => string;
  /** Cancel a counting-down approval: nothing is booked, nothing is sent. */
  undo: (key: string) => void;
  /** Skip the rest of the countdown and start booking now. */
  commitNow: (key: string) => void;
  /** Hide a finished entry from the floating tray. */
  dismiss: (key: string) => void;
  get: (key: string) => PendingApproval | undefined;
  /** A page that renders this entry's countdown/outcome itself registers it so
   *  the floating tray doesn't duplicate it. Returns the unregister fn. */
  registerInline: (key: string) => () => void;
  inlineKeys: ReadonlySet<string>;
}

export const pendingKey = (kind: PendingKind, id: string) => `${kind}:${id}`;

/** One-line summary of an approved booking's supplier outcome. */
export function bookingOutcome(res: AutoBookResult): { tone: OutcomeTone; headline: string } {
  switch (res.status) {
    case 'booked':
      return { tone: 'success', headline: 'Booked with the supplier — traveler emailed' };
    case 'live_off':
      return { tone: 'success', headline: 'Approved & confirmed — traveler emailed' };
    case 'price_changed':
      return {
        tone: 'warning',
        headline: `Price moved to $${Math.round(res.newAmount)} — traveler asked to re-confirm`,
      };
    case 'unavailable':
      return { tone: 'error', headline: 'No longer available — nothing was charged' };
    case 'needs_payment':
      return { tone: 'warning', headline: 'Company card couldn’t be charged' };
    case 'needs_details':
      return { tone: 'warning', headline: 'Traveler travel profile needed to ticket' };
    default:
      return { tone: 'warning', headline: res.message || 'The booking didn’t complete' };
  }
}

export function planOutcome(res: PlanOutcome): { tone: OutcomeTone; headline: string } {
  if (res.status === 'booked') return { tone: 'success', headline: 'Package booked — traveler emailed' };
  if (res.status === 'needs_reconfirm')
    return { tone: 'warning', headline: `Needs a re-confirm${res.message ? ` — ${res.message}` : ''}` };
  return { tone: 'warning', headline: 'This package is no longer pending' };
}

type Persisted = Pick<
  PendingApproval,
  'key' | 'kind' | 'id' | 'title' | 'subtitle' | 'href' | 'note' | 'noteVisible' | 'startedAt' | 'deadline'
>;

function readPersisted(): Persisted[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as Persisted[]) : [];
    return Array.isArray(v) ? v.filter((x) => x && typeof x.key === 'string' && typeof x.deadline === 'number') : [];
  } catch {
    return [];
  }
}

function writePersisted(entries: PendingApproval[]) {
  try {
    const counting = entries
      .filter((e) => e.status === 'counting')
      .map<Persisted>(({ key, kind, id, title, subtitle, href, note, noteVisible, startedAt, deadline }) => ({
        key, kind, id, title, subtitle, href, note, noteVisible, startedAt, deadline,
      }));
    if (counting.length) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(counting));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable — the in-memory countdown still works */
  }
}

const Ctx = createContext<PendingApprovalsApi | null>(null);

export function PendingApprovalsProvider({ children }: { children: ReactNode }) {
  const store = useStore();
  const router = useRouter();
  // Latest store snapshot for the timer callbacks (they fire after renders).
  const storeRef = useRef(store);
  storeRef.current = store;

  const [entries, setEntries] = useState<PendingApproval[]>([]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  // Keys whose booking process has started (guards against double-firing).
  const fired = useRef(new Set<string>());
  const [inlineCounts, setInlineCounts] = useState<Map<string, number>>(new Map());

  const patch = useCallback((key: string, p: Partial<PendingApproval>) => {
    entriesRef.current = entriesRef.current.map((e) => (e.key === key ? { ...e, ...p } : e));
    setEntries((list) => list.map((e) => (e.key === key ? { ...e, ...p } : e)));
  }, []);

  /** The booking process proper — identical to the pre-undo flow. */
  const execute = useCallback(
    async (entry: PendingApproval) => {
      if (fired.current.has(entry.key)) return;
      fired.current.add(entry.key);
      patch(entry.key, { status: 'running' });
      const { state, userById, approveBookingLive, resolvePlanLive } = storeRef.current;

      if (entry.kind === 'plan') {
        const res = await resolvePlanLive(entry.id, true, entry.note);
        patch(entry.key, { status: 'done', planResult: res, outcome: planOutcome(res) });
        return;
      }

      const b = state.bookings.find((x) => x.id === entry.id);
      if (!b || b.status !== 'pending_approval') {
        const res: AutoBookResult = { status: 'error', message: 'This trip is no longer pending approval.' };
        patch(entry.key, { status: 'done', bookingResult: res, outcome: bookingOutcome(res) });
        return;
      }
      const res = await approveBookingLive(b.id, entry.note, entry.noteVisible ?? true);
      patch(entry.key, { status: 'done', bookingResult: res, outcome: bookingOutcome(res) });

      const traveler = userById(b.travelerId);
      const travelerName = b.guestName || traveler?.name;
      const booked = res.status === 'booked' || res.status === 'live_off';
      // Chat twin of the emails below (deduped server-side across admin tabs).
      notifyChat(state.company.id, { kind: 'approval_decided', approved: true, traveler: travelerName, title: b.title, note: entry.noteVisible ?? true ? entry.note : undefined }, `${b.id}:approved`);
      if (booked)
        notifyChat(
          state.company.id,
          {
            kind: 'booking_confirmed',
            traveler: travelerName,
            title: b.title,
            dates: dateRange(b.startDate, b.endDate),
            amount: res.status === 'booked' ? res.amount || b.price : b.price,
            href: '/app/bookings',
          },
          `${b.id}:confirmed`
        );
      if (traveler?.email) {
        sendEmail('approvalDecided', traveler.email, {
          travelerName: travelerName ?? traveler.name,
          title: b.title,
          approved: true,
          note: entry.noteVisible ?? true ? entry.note : undefined,
        });
        if (booked) {
          sendEmail('confirmation', traveler.email, {
            travelerName: travelerName ?? traveler.name,
            title: b.title,
            roomType: b.roomType,
            dates: dateRange(b.startDate, b.endDate),
            total: res.status === 'booked' ? res.amount || b.price : b.price,
            savings: b.savings,
            points: b.pointsEarned,
            inPolicy: (b.policyNotes?.length ?? 0) === 0,
          });
        }
      }
    },
    [patch]
  );

  const approveWithUndo = useCallback(
    (req: ApproveRequest) => {
      const key = pendingKey(req.kind, req.id);
      const live = entriesRef.current.find((e) => e.key === key && e.status !== 'done');
      if (live) return key;
      const now = Date.now();
      const entry: PendingApproval = {
        ...req,
        key,
        startedAt: now,
        deadline: now + UNDO_WINDOW_MS,
        status: 'counting',
      };
      fired.current.delete(key);
      const next = [...entriesRef.current.filter((e) => e.key !== key), entry];
      entriesRef.current = next;
      setEntries(next);
      return key;
    },
    []
  );

  const undo = useCallback((key: string) => {
    if (fired.current.has(key)) return; // too late — booking already started
    const next = entriesRef.current.filter((e) => !(e.key === key && e.status === 'counting'));
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const commitNow = useCallback(
    (key: string) => {
      const cur = entriesRef.current.find((e) => e.key === key);
      if (!cur || cur.status !== 'counting') return;
      void execute(cur);
    },
    [execute]
  );

  const dismiss = useCallback((key: string) => {
    setEntries((list) => list.map((e) => (e.key === key && e.status === 'done' ? { ...e, dismissed: true } : e)));
  }, []);

  const registerInline = useCallback((key: string) => {
    setInlineCounts((m) => new Map(m).set(key, (m.get(key) ?? 0) + 1));
    return () =>
      setInlineCounts((m) => {
        const n = new Map(m);
        const c = (n.get(key) ?? 1) - 1;
        if (c <= 0) n.delete(key);
        else n.set(key, c);
        return n;
      });
  }, []);

  // Resume countdowns that survived a hard reload of this tab.
  useEffect(() => {
    const restored = readPersisted().filter((p) => !entriesRef.current.some((e) => e.key === p.key));
    if (!restored.length) return;
    const list: PendingApproval[] = [
      ...entriesRef.current,
      ...restored.map((p) => ({ ...p, status: 'counting' as const })),
    ];
    entriesRef.current = list;
    setEntries(list);
  }, []);

  // Keep sessionStorage in step with what's counting down (reads the ref so a
  // just-restored list isn't overwritten by the pre-restore render).
  useEffect(() => {
    writePersisted(entriesRef.current);
  }, [entries]);

  // One ticker fires every approval whose undo window has run out. (A single
  // interval, not per-entry timeouts, so it survives effect re-runs.)
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      for (const e of entriesRef.current)
        if (e.status === 'counting' && e.deadline <= now && !fired.current.has(e.key)) void execute(e);
    };
    tick();
    const t = setInterval(tick, 200);
    return () => clearInterval(t);
  }, [execute]);

  const busy = entries.some((e) => e.status === 'counting' || e.status === 'running');

  // While an approval is counting down or booking, keep in-app navigation on the
  // client router (plain <a href="/app/…"> would otherwise reload the page), and
  // warn before the tab is closed.
  useEffect(() => {
    if (!busy) return;
    const onClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = (ev.target as Element | null)?.closest?.('a');
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const href = a.getAttribute('href');
      if (!href || !href.startsWith('/app')) return;
      ev.preventDefault();
      router.push(href);
    };
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    document.addEventListener('click', onClick);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('click', onClick);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [busy, router]);

  const inlineKeys = useMemo(() => new Set(inlineCounts.keys()), [inlineCounts]);

  const api = useMemo<PendingApprovalsApi>(
    () => ({
      entries,
      approveWithUndo,
      undo,
      commitNow,
      dismiss,
      get: (key) => entries.find((e) => e.key === key),
      registerInline,
      inlineKeys,
    }),
    [entries, approveWithUndo, undo, commitNow, dismiss, registerInline, inlineKeys]
  );

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function usePendingApprovals(): PendingApprovalsApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('usePendingApprovals must be used within PendingApprovalsProvider');
  return ctx;
}

/** Re-render on a short interval while `active`, returning Date.now(). */
export function useNow(active: boolean, everyMs = 100): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return now;
}
