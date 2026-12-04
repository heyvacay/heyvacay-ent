/**
 * Pure (no I/O) helpers shared by every HR / identity directory integration:
 * the normalized person shape, manager linking, department-head derivation and
 * pagination. Kept free of `server-only` / path aliases so tests/ can compile
 * and run it directly under node --test.
 */

/** One person as every directory integration returns it. */
export interface NormPerson {
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  title: string;
  department: string;
  /** The provider's own id for this person (Workday worker id, Okta user id,
   *  Google user id, Rippling/Gusto/BambooHR/UKG employee id…). */
  sourceId?: string;
  /** Other identifiers a manager reference might use (employee number, login…). */
  altIds?: string[];
  /** Manager, as the provider references them (resolved to email/id when we can). */
  managerEmail?: string;
  managerId?: string;
  managerName?: string;
  /** Department head the provider states directly (e.g. Workday supervisory
   *  organization manager). Wins over derivation when present. */
  deptHeadEmail?: string;
  deptHeadId?: string;
  deptHeadName?: string;
}

export interface DepartmentHead {
  name: string;
  email: string;
  title?: string;
  sourceId?: string;
}

export interface DirectoryDepartment {
  name: string;
  head?: DepartmentHead;
  headSource: 'provider' | 'derived';
  /** Members of this department in the directory. */
  size: number;
}

export interface DirectoryResult {
  people: NormPerson[];
  departments: DirectoryDepartment[];
  /** True when the per-provider cap stopped pagination early. */
  truncated?: boolean;
}

/** Upper bound on people read from any one directory. */
export const DIRECTORY_CAP = 10_000;

/* ------------------------------------------------------------------ */
/* Field picking                                                       */
/* ------------------------------------------------------------------ */

const norm = (k: string) => k.toLowerCase().replace(/[_\s-]/g, '');

/** Stringify a provider value: plain strings/numbers, or a reference object
 *  ({ Descriptor, ID, id, email, value, name }) as returned by Workday RaaS etc. */
function asText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? asText(v[0]) : '';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['email', 'Email', 'descriptor', 'Descriptor', 'name', 'Name', 'displayName', 'value', 'id', 'ID', 'uuid']) {
      const s = asText(o[k]);
      if (s) return s;
    }
  }
  return '';
}

/** Case/underscore-insensitive pick from a flat object by any candidate key. */
export function pick(obj: Record<string, unknown> | null | undefined, candidates: string[]): string {
  if (!obj) return '';
  const lower: Record<string, unknown> = {};
  for (const k of Object.keys(obj)) lower[norm(k)] = obj[k];
  for (const c of candidates) {
    const s = asText(lower[norm(c)]);
    if (s) return s;
  }
  return '';
}

const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Build a NormPerson (or null when there's no usable email + name). */
export function person(p: Partial<NormPerson>): NormPerson | null {
  const email = (p.email || '').trim().toLowerCase();
  const name = (p.name || `${p.firstName || ''} ${p.lastName || ''}`).trim();
  if (!email || !name) return null;
  const clean = (s?: string) => (s || '').trim() || undefined;
  const mgr = clean(p.managerEmail);
  const head = clean(p.deptHeadEmail);
  return {
    firstName: p.firstName || '',
    lastName: p.lastName || '',
    name,
    email,
    title: (p.title || '').trim(),
    department: (p.department || '').trim(),
    sourceId: clean(p.sourceId),
    altIds: (p.altIds || []).map((x) => String(x).trim()).filter(Boolean),
    // A "manager email" field that isn't an email is really a name/id.
    managerEmail: mgr && looksLikeEmail(mgr) ? mgr.toLowerCase() : undefined,
    managerId: clean(p.managerId),
    managerName: clean(p.managerName) ?? (mgr && !looksLikeEmail(mgr) ? mgr : undefined),
    deptHeadEmail: head && looksLikeEmail(head) ? head.toLowerCase() : undefined,
    deptHeadId: clean(p.deptHeadId),
    deptHeadName: clean(p.deptHeadName) ?? (head && !looksLikeEmail(head) ? head : undefined),
  };
}

/* ------------------------------------------------------------------ */
/* Pagination                                                          */
/* ------------------------------------------------------------------ */

export interface Page<T, C> {
  items: T[];
  /** Cursor for the next page; null/undefined when this was the last page. */
  next?: C | null;
}

/**
 * Drain a paginated API. `fetchPage(cursor)` is called with `start` first and
 * then each returned `next` until there is none, the cap is reached, a page
 * comes back empty, or a cursor repeats (defends against APIs that echo the
 * same cursor forever).
 */
export async function paginate<T, C>(
  start: C,
  fetchPage: (cursor: C, pageIndex: number) => Promise<Page<T, C>>,
  opts: { cap?: number; maxPages?: number } = {}
): Promise<{ items: T[]; truncated: boolean }> {
  const cap = opts.cap ?? DIRECTORY_CAP;
  const maxPages = opts.maxPages ?? 1000;
  const out: T[] = [];
  const seen = new Set<string>();
  let cursor: C | null | undefined = start;
  for (let i = 0; i < maxPages && cursor !== null && cursor !== undefined; i++) {
    const key = JSON.stringify(cursor);
    if (seen.has(key)) break;
    seen.add(key);
    const page: Page<T, C> = await fetchPage(cursor, i);
    for (const it of page.items) {
      if (out.length >= cap) return { items: out, truncated: true };
      out.push(it);
    }
    if (!page.items.length) break;
    cursor = page.next;
  }
  const more = cursor !== null && cursor !== undefined && out.length >= cap;
  return { items: out, truncated: more };
}

/** Offset/limit and page/per_page APIs: there's a next page iff this one was full. */
export function nextIfFull<C>(got: number, pageSize: number, next: C): C | null {
  return got >= pageSize ? next : null;
}

/** Parse an RFC 8288 Link header (Okta, GitHub-style) and return the rel="next" URL. */
export function nextLink(header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="?([^";]+)"?/i);
    if (m && m[2].toLowerCase() === 'next') return m[1];
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Manager linking + department heads                                  */
/* ------------------------------------------------------------------ */

const key = (s?: string) => (s || '').trim().toLowerCase();

/** Index a directory so manager references (id / email / name) resolve to people. */
export function indexPeople(people: NormPerson[]) {
  const byEmail = new Map<string, NormPerson>();
  const byId = new Map<string, NormPerson>();
  const byName = new Map<string, NormPerson | null>();
  for (const p of people) {
    byEmail.set(key(p.email), p);
    if (p.sourceId) byId.set(key(p.sourceId), p);
    for (const a of p.altIds || []) if (!byId.has(key(a))) byId.set(key(a), p);
    const n = key(p.name);
    // Ambiguous names resolve to nobody rather than the wrong person.
    byName.set(n, byName.has(n) ? null : p);
  }
  const resolve = (ref: { email?: string; id?: string; name?: string }): NormPerson | undefined =>
    (ref.email && byEmail.get(key(ref.email))) ||
    (ref.id && (byId.get(key(ref.id)) || byEmail.get(key(ref.id)))) ||
    (ref.name && byName.get(key(ref.name))) ||
    undefined;
  return { byEmail, byId, resolve };
}

/** Fill managerEmail/managerId on each person from whatever reference the provider gave. */
export function linkManagers(people: NormPerson[]): NormPerson[] {
  const { resolve } = indexPeople(people);
  return people.map((p) => {
    const m = resolve({ email: p.managerEmail, id: p.managerId, name: p.managerName });
    if (!m || m.email === p.email) return p;
    return { ...p, managerEmail: m.email, managerId: m.sourceId || p.managerId, managerName: m.name };
  });
}

/** How "senior" a title reads (0 = no signal). */
export function titleSeniority(title?: string): number {
  const t = ` ${(title || '').toLowerCase()} `;
  if (/\b(chief|ceo|cfo|cto|coo|cmo|cro|cio|ciso|cpo|president|founder|owner|general manager)\b/.test(t) && !/\bvice president\b/.test(t)) return 6;
  if (/\b(svp|evp|senior vice president|executive vice president)\b/.test(t)) return 5;
  if (/\b(vp|vice president|head of|head)\b/.test(t)) return 4;
  if (/\b(director)\b/.test(t)) return 3;
  if (/\b(manager|mgr|lead|leader|supervisor|principal)\b/.test(t)) return 2;
  return 0;
}

const sameDept = (a: string, b: string) => key(a) === key(b);

/**
 * Work out each department's head.
 *  1. If the provider states a head (e.g. Workday supervisory-org manager) on
 *     the department's members, use the most-cited one  → headSource 'provider'.
 *  2. Otherwise derive it: candidates are members whose manager is outside the
 *     department (or who have no manager). Rank by title seniority (Chief / VP /
 *     Head / Director / Manager), then by how many people in the department
 *     roll up to them. With no signal at all (several candidates, no titles,
 *     no reports) we leave the head empty rather than guess → admin picks.
 */
export function deriveDepartments(input: NormPerson[]): DirectoryDepartment[] {
  const people = linkManagers(input);
  const { resolve, byEmail } = indexPeople(people);
  const managerOf = (p: NormPerson) =>
    p.managerEmail ? byEmail.get(key(p.managerEmail)) : resolve({ id: p.managerId, name: p.managerName });

  // Group by department (case-insensitive; first spelling wins).
  const groups = new Map<string, { name: string; members: NormPerson[] }>();
  for (const p of people) {
    if (!p.department) continue;
    const k = key(p.department);
    if (!groups.has(k)) groups.set(k, { name: p.department, members: [] });
    groups.get(k)!.members.push(p);
  }

  const asHead = (p: NormPerson): DepartmentHead => ({
    name: p.name,
    email: p.email,
    title: p.title || undefined,
    sourceId: p.sourceId,
  });

  const out: DirectoryDepartment[] = [];
  for (const { name, members } of groups.values()) {
    // 1. Provider-stated head.
    const votes = new Map<string, { n: number; head: DepartmentHead }>();
    for (const m of members) {
      if (!m.deptHeadEmail && !m.deptHeadId && !m.deptHeadName) continue;
      const hit = resolve({ email: m.deptHeadEmail, id: m.deptHeadId, name: m.deptHeadName });
      const head: DepartmentHead | null = hit
        ? asHead(hit)
        : m.deptHeadEmail
          ? { name: m.deptHeadName || m.deptHeadEmail, email: m.deptHeadEmail, sourceId: m.deptHeadId }
          : null;
      if (!head) continue;
      const k = key(head.email);
      const cur = votes.get(k);
      // Keep the richest description of the head (a real name over a bare email).
      const better = cur && cur.head.name !== cur.head.email ? cur.head : head;
      votes.set(k, { n: (cur?.n ?? 0) + 1, head: { ...better, title: better.title ?? head.title } });
    }
    if (votes.size) {
      const best = [...votes.values()].sort((a, b) => b.n - a.n)[0];
      out.push({ name, head: best.head, headSource: 'provider', size: members.length });
      continue;
    }

    // 2. Derived.
    const inDept = new Set(members.map((m) => key(m.email)));
    // Reports within the department (direct + indirect), with cycle protection.
    const reports = new Map<string, number>();
    for (const m of members) {
      const seen = new Set<string>([key(m.email)]);
      let cur = managerOf(m);
      while (cur && inDept.has(key(cur.email)) && !seen.has(key(cur.email))) {
        seen.add(key(cur.email));
        reports.set(key(cur.email), (reports.get(key(cur.email)) ?? 0) + 1);
        cur = managerOf(cur);
      }
    }
    let candidates = members.filter((m) => {
      const mgr = managerOf(m);
      return !mgr || !sameDept(mgr.department, name);
    });
    if (!candidates.length) candidates = members; // a reporting cycle — fall back to everyone

    const scored = candidates
      .map((m) => ({ m, title: titleSeniority(m.title), reps: reports.get(key(m.email)) ?? 0 }))
      .sort((a, b) => b.title - a.title || b.reps - a.reps || a.m.name.localeCompare(b.m.name));
    const top = scored[0];
    const second = scored[1];
    const noSignal = top && top.title === 0 && top.reps === 0;
    const tied = second && second.title === top.title && second.reps === top.reps;
    const head = top && (candidates.length === 1 || (!noSignal && !tied)) ? asHead(top.m) : undefined;
    out.push({ name, head, headSource: 'derived', size: members.length });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** People with managers linked + departments with heads — what the directory routes return. */
export function buildDirectory(people: NormPerson[], truncated = false): DirectoryResult {
  // Dedupe by email (some providers list a person once per job/position).
  const seen = new Set<string>();
  const unique = people.filter((p) => (seen.has(p.email) ? false : (seen.add(p.email), true)));
  const linked = linkManagers(unique);
  return { people: linked, departments: deriveDepartments(linked), ...(truncated ? { truncated } : {}) };
}
