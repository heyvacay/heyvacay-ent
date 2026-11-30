'use client';

/**
 * Local store of dining reservations a traveler has made, so they can review,
 * manage (via OpenTable's manage link), and cancel them. Scoped per workspace
 * (company id) and kept in localStorage — the booking itself is real (OpenTable
 * confirmation), this is the in-app record of it.
 */

export interface DiningReservation {
  id: string;
  userId: string;
  confirmation: string;
  manageUrl?: string;
  restaurantId: string;
  restaurantName: string;
  city?: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  partySize: number;
  name: string;
  email?: string;
  phone?: string;
  specialRequest?: string;
  source?: string;
  status: 'confirmed' | 'cancelled';
  createdAt: string;
}

const keyFor = (scope: string) => `hv_ent_dining_${scope || 'default'}`;

function read(scope: string): DiningReservation[] {
  try {
    const raw = localStorage.getItem(keyFor(scope));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function write(scope: string, list: DiningReservation[]): void {
  try {
    localStorage.setItem(keyFor(scope), JSON.stringify(list));
    window.dispatchEvent(new Event('hv-dining-change'));
  } catch {
    /* ignore */
  }
}

/** Reservations for one traveler, newest first. */
export function listReservations(scope: string, userId: string): DiningReservation[] {
  return read(scope)
    .filter((r) => r.userId === userId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function saveReservation(scope: string, r: DiningReservation): void {
  const list = read(scope);
  write(scope, [r, ...list.filter((x) => x.id !== r.id)]);
  void pushReservation(scope, r);
}

export function setReservationStatus(
  scope: string,
  id: string,
  status: DiningReservation['status']
): void {
  const next = read(scope).map((r) => (r.id === id ? { ...r, status } : r));
  write(scope, next);
  const changed = next.find((r) => r.id === id);
  if (changed) void pushReservation(scope, changed);
}

export function removeReservation(scope: string, id: string): void {
  write(scope, read(scope).filter((r) => r.id !== id));
  if (scope) {
    void fetch(
      `/api/workspace/dining?companyId=${encodeURIComponent(scope)}&id=${encodeURIComponent(id)}`,
      { method: 'DELETE', keepalive: true }
    ).catch(() => {});
  }
}

/* ---------------- shared (server) copy ---------------- */

/** Upsert one reservation into the company's shared workspace (best-effort). */
async function pushReservation(scope: string, r: DiningReservation): Promise<void> {
  if (!scope) return;
  try {
    await fetch('/api/workspace/dining', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId: scope, reservation: r }),
      keepalive: true,
    });
  } catch {
    /* offline — the local copy still holds it and is re-sent on next sync */
  }
}

/** Every OpenTable reservation on file for a company (all travelers). null = unreachable. */
export async function fetchCompanyReservations(
  companyId: string
): Promise<DiningReservation[] | null> {
  if (!companyId) return [];
  try {
    const res = await fetch(`/api/workspace/dining?companyId=${encodeURIComponent(companyId)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { reservations?: DiningReservation[] };
    return Array.isArray(json.reservations) ? json.reservations : [];
  } catch {
    return null;
  }
}

/**
 * Reconcile this browser's copy with the shared one: adopt reservations made on
 * other devices, and upload any made here before sync existed (or while offline).
 */
export async function syncReservations(scope: string): Promise<void> {
  if (!scope) return;
  const remote = await fetchCompanyReservations(scope);
  if (!remote) return;
  const local = read(scope);
  const remoteIds = new Set(remote.map((r) => r.id));
  for (const r of local) if (!remoteIds.has(r.id)) void pushReservation(scope, r);
  const merged = new Map<string, DiningReservation>();
  for (const r of remote) merged.set(r.id, r);
  for (const r of local) if (!merged.has(r.id)) merged.set(r.id, r);
  const next = [...merged.values()];
  if (JSON.stringify(next) !== JSON.stringify(local)) write(scope, next);
}
