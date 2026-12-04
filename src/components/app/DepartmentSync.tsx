'use client';

import { useMemo, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { useStore } from '@/lib/store';
import { Badge, Button, Input, cn } from './ui';
import { Check, Shield } from '@/components/icons';
import { IntegrationLogo } from './IntegrationLogo';
import type { DepartmentHeadRef } from '@/lib/types';
import type { DirectoryDepartment, NormPerson } from '@/lib/integrations/directory';

/** HR / identity systems we can read departments from (same as roster sync). */
export const DEPARTMENT_SOURCES: { id: string; label: string }[] = [
  { id: 'workday', label: 'Workday' },
  { id: 'ukg', label: 'UKG Pro' },
  { id: 'bamboohr', label: 'BambooHR' },
  { id: 'rippling', label: 'Rippling' },
  { id: 'gusto', label: 'Gusto' },
  { id: 'google', label: 'Google Workspace' },
  { id: 'okta', label: 'Okta' },
];

/** Directory endpoint for a source (BambooHR has its own route). */
export const directoryUrl = (id: string, companyId: string) =>
  `${id === 'bamboohr' ? '/api/integrations/bamboohr' : `/api/integrations/roster/${id}`}/directory?companyId=${encodeURIComponent(companyId)}`;

/** What every directory route returns. */
export interface DirectoryResponse {
  people?: NormPerson[];
  departments?: DirectoryDepartment[];
  truncated?: boolean;
  error?: string;
}

/** Unique, tidy department names from a roster. */
export function departmentsFrom(people: { department?: string }[]): string[] {
  const out: string[] = [];
  for (const p of people) {
    const d = (p.department || '').trim();
    if (d && !out.some((x) => x.toLowerCase() === d.toLowerCase())) out.push(d);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/** Department → head map from a directory response (existing entries win). */
export function headsFromDirectory(
  departments: DirectoryDepartment[] | undefined,
  into: Record<string, DepartmentHeadRef> = {}
): Record<string, DepartmentHeadRef> {
  const out = { ...into };
  for (const d of departments ?? []) {
    if (!d.head) continue;
    const key = Object.keys(out).find((k) => k.toLowerCase() === d.name.toLowerCase()) ?? d.name;
    if (out[key]) continue;
    out[key] = { name: d.head.name, email: d.head.email, title: d.head.title, source: d.headSource };
  }
  return out;
}

/** Add incoming heads for departments that don't have one yet (never overwrite). */
export function mergeHeads(
  cur: Record<string, DepartmentHeadRef>,
  incoming: Record<string, DepartmentHeadRef>
): Record<string, DepartmentHeadRef> {
  const out = { ...cur };
  for (const [d, h] of Object.entries(incoming)) {
    if (!Object.keys(out).some((k) => k.toLowerCase() === d.toLowerCase())) out[d] = h;
  }
  return out;
}

/** Look a head up case-insensitively by department name. */
export const headFor = (heads: Record<string, DepartmentHeadRef> | undefined, dept: string) => {
  if (!heads) return undefined;
  const k = Object.keys(heads).find((x) => x.toLowerCase() === dept.toLowerCase());
  return k ? heads[k] : undefined;
};

/**
 * Apply a directory import to the workspace: invite new people, link managers
 * (managerId from the HR manager's email), add new departments and fill in
 * department heads that aren't set yet (an admin-set head is never replaced).
 * Returns the counts plus the heads now on file for the grant prompt.
 */
export function useDirectoryImport() {
  const { state, inviteUser, setCompanySetup, setManagersByEmail } = useStore();
  return (data: DirectoryResponse) => {
    const people = data.people ?? [];
    const setup = state.company.setup ?? {};
    const curDepts = setup.departments ?? [];
    const newDepts = departmentsFrom(people).filter((d) => !curDepts.some((x) => x.toLowerCase() === d.toLowerCase()));
    const heads = headsFromDirectory(data.departments, setup.departmentHeads ?? {});
    const headsChanged = Object.keys(heads).length !== Object.keys(setup.departmentHeads ?? {}).length;
    if (newDepts.length || headsChanged) {
      setCompanySetup({
        ...(newDepts.length ? { departments: [...curDepts, ...newDepts] } : {}),
        ...(headsChanged ? { departmentHeads: heads } : {}),
      });
    }
    const existing = new Set(state.users.map((u) => u.email.toLowerCase()));
    let added = 0;
    let skipped = 0;
    for (const p of people) {
      if (existing.has(p.email)) {
        skipped++;
        continue;
      }
      inviteUser({
        name: p.name,
        firstName: p.firstName || undefined,
        lastName: p.lastName || undefined,
        email: p.email,
        department: p.department || 'Unassigned',
        title: p.title || '',
        role: 'employee',
      });
      existing.add(p.email);
      added++;
    }
    // Reporting lines from the HR system (queued after the invites above, so
    // people added in this same sync are linked too).
    setManagersByEmail(
      people.filter((p) => p.managerEmail).map((p) => ({ email: p.email, managerEmail: p.managerEmail! }))
    );
    const linked = people.filter((p) => p.managerEmail).length;
    return { added, skipped, linked, heads };
  };
}

/**
 * "Sync departments from an integration": pick one or more HR/identity systems.
 * Connected ones can be imported right away; the rest are remembered and their
 * departments are pulled in as soon as they're connected (roster sync).
 * Each import also brings back each department's head and the people (for the
 * head picker).
 */
export function DepartmentSync({
  selected,
  onSelected,
  onImported,
}: {
  selected: string[];
  onSelected: (ids: string[]) => void;
  onImported: (
    departments: string[],
    detail: { heads: Record<string, DepartmentHeadRef>; people: NormPerson[] }
  ) => void;
}) {
  const { state } = useStore();
  const companyId = state.company.id;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: string[]; failed: string[]; found: number; heads: number } | null>(null);

  const isConnected = (id: string) => state.integrations.find((i) => i.id === id)?.status === 'connected';
  const toggle = (id: string) =>
    onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const connectedSelected = selected.filter(isConnected);
  const pendingSelected = selected.filter((id) => !isConnected(id));
  const label = (id: string) => DEPARTMENT_SOURCES.find((s) => s.id === id)?.label ?? id;

  const importNow = async () => {
    setBusy(true);
    setResult(null);
    const ok: string[] = [];
    const failed: string[] = [];
    const responses: { id: string; data: DirectoryResponse }[] = [];
    await Promise.all(
      connectedSelected.map(async (id) => {
        try {
          const res = await fetch(directoryUrl(id, companyId));
          const data = (await res.json()) as DirectoryResponse;
          if (!res.ok) throw new Error();
          responses.push({ id, data });
          ok.push(id);
        } catch {
          failed.push(id);
        }
      })
    );
    // Stable order (the selection order) so "first source wins" is predictable.
    responses.sort((a, b) => selected.indexOf(a.id) - selected.indexOf(b.id));
    const people: NormPerson[] = [];
    let heads: Record<string, DepartmentHeadRef> = {};
    for (const r of responses) {
      for (const p of r.data.people ?? []) if (!people.some((x) => x.email === p.email)) people.push(p);
      heads = headsFromDirectory(r.data.departments, heads);
    }
    const unique = departmentsFrom(people);
    onImported(unique, { heads, people });
    setResult({ ok, failed, found: unique.length, heads: Object.keys(heads).length });
    setBusy(false);
  };

  return (
    <div>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Which systems should we sync from?</p>
      <p className="mt-1 text-xs text-slate-500">
        Pick one or more. Departments and their heads stay in sync with these — new teams show up automatically.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {DEPARTMENT_SOURCES.map((s) => {
          const on = selected.includes(s.id);
          const connected = isConnected(s.id);
          return (
            <button
              key={s.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(s.id)}
              className={cn(
                'flex items-center gap-3 rounded-xl border p-2.5 text-left transition',
                on
                  ? 'border-brand bg-brand/5 ring-1 ring-brand/40'
                  : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
              )}
            >
              <IntegrationLogo id={s.id} name={s.label} className="h-9 w-9 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{s.label}</span>
                <span className={cn('block text-[11px]', connected ? 'text-emerald-600' : 'text-slate-400')}>
                  {connected ? 'Connected' : 'Not connected yet'}
                </span>
              </span>
              <span
                className={cn(
                  'grid h-5 w-5 shrink-0 place-items-center rounded-md border',
                  on ? 'border-brand bg-brand text-navy-deep' : 'border-slate-300 dark:border-slate-600'
                )}
              >
                {on && <Check className="h-3.5 w-3.5" />}
              </span>
            </button>
          );
        })}
      </div>

      {selected.length > 0 && (
        <div className="mt-3 space-y-2">
          {connectedSelected.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" onClick={importNow} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {busy ? 'Importing…' : `Import departments from ${connectedSelected.map(label).join(' & ')}`}
              </Button>
              {result && (
                <span className="text-xs text-slate-500">
                  {result.found
                    ? `Found ${result.found} department${result.found === 1 ? '' : 's'}${
                        result.heads ? ` and ${result.heads} head${result.heads === 1 ? '' : 's'}` : ''
                      }.`
                    : 'No departments found yet.'}
                  {result.failed.length ? ` Couldn’t read ${result.failed.map(label).join(', ')}.` : ''}
                </span>
              )}
            </div>
          )}
          {pendingSelected.length > 0 && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-white/5">
              {pendingSelected.map(label).join(', ')} {pendingSelected.length === 1 ? 'isn’t' : 'aren’t'} connected
              yet. Connect {pendingSelected.length === 1 ? 'it' : 'them'} on the Integrations page after setup and
              we&apos;ll pull the departments and their heads in automatically.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Department heads                                                    */
/* ------------------------------------------------------------------ */

interface Candidate {
  name: string;
  email: string;
  title?: string;
  department?: string;
}

const optionLabel = (c: { name: string; email: string }) => (c.email ? `${c.name} <${c.email}>` : c.name);
const SOURCE_LABEL: Record<NonNullable<DepartmentHeadRef['source']>, string> = {
  provider: 'From HR system',
  derived: 'Suggested from org chart',
  manual: 'Set by you',
};

/** Turn what the admin typed/picked into a head (null = cleared). */
export function parseHeadInput(raw: string, candidates: Candidate[]): DepartmentHeadRef | null {
  const text = raw.trim();
  if (!text) return null;
  const lc = text.toLowerCase();
  const hit =
    candidates.find((c) => optionLabel(c).toLowerCase() === lc) ||
    candidates.find((c) => c.email && c.email.toLowerCase() === lc) ||
    candidates.find((c) => c.name.toLowerCase() === lc);
  if (hit) return { name: hit.name, email: hit.email, title: hit.title || undefined, source: 'manual' };
  const m = text.match(/^(.*?)\s*<?([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>?$/);
  if (m) {
    const email = m[2].toLowerCase();
    return { name: m[1].trim() || email.split('@')[0], email, source: 'manual' };
  }
  return { name: text, email: '', source: 'manual' };
}

/**
 * Editable head per department. Suggestions come from the imported directory
 * and the people already in the workspace; the admin can also type any name or
 * email.
 */
export function DepartmentHeadsEditor({
  departments,
  heads,
  onChange,
  people = [],
}: {
  departments: string[];
  heads: Record<string, DepartmentHeadRef>;
  onChange: (next: Record<string, DepartmentHeadRef>) => void;
  people?: Candidate[];
}) {
  const { state } = useStore();
  const candidates = useMemo(() => {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const c of [
      ...people,
      ...state.users
        .filter((u) => u.status !== 'deactivated')
        .map((u) => ({ name: u.name, email: u.email, title: u.title, department: u.department })),
    ]) {
      const k = (c.email || c.name).toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [people, state.users]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const commit = (dept: string) => {
    const raw = drafts[dept];
    if (raw === undefined) return;
    const next = { ...heads };
    const key = Object.keys(next).find((k) => k.toLowerCase() === dept.toLowerCase()) ?? dept;
    const parsed = parseHeadInput(raw, candidates);
    if (parsed) next[key] = parsed;
    else delete next[key];
    onChange(next);
    setDrafts((d) => {
      const n = { ...d };
      delete n[dept];
      return n;
    });
  };

  if (!departments.length) return null;
  return (
    <div className="space-y-2" data-testid="department-heads">
      <datalist id="hv-dept-head-options">
        {candidates.map((c) => (
          <option key={c.email || c.name} value={optionLabel(c)}>
            {[c.title, c.department].filter(Boolean).join(' · ')}
          </option>
        ))}
      </datalist>
      {departments.map((d) => {
        const head = headFor(heads, d);
        const value = drafts[d] ?? (head ? optionLabel(head) : '');
        return (
          <div
            key={d}
            className="grid items-center gap-2 rounded-xl border border-slate-200 p-2.5 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] dark:border-slate-700"
          >
            <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{d}</span>
            <div className="min-w-0">
              <Input
                list="hv-dept-head-options"
                aria-label={`Head of ${d}`}
                placeholder="Department head — pick someone or type a name / email"
                value={value}
                onChange={(e) => setDrafts((cur) => ({ ...cur, [d]: e.target.value }))}
                onBlur={() => commit(d)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commit(d);
                  }
                }}
                className="py-2"
              />
              {head && drafts[d] === undefined && (
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                  {head.title && <span>{head.title}</span>}
                  {head.source && (
                    <Badge color={head.source === 'manual' ? 'slate' : head.source === 'provider' ? 'green' : 'brand'}>
                      {SOURCE_LABEL[head.source]}
                    </Badge>
                  )}
                  {!head.email && <span className="text-amber-600">Add an email so we can match them to a user.</span>}
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Department heads who are already HeyVacay users can set their department's
 * travel rules (canSetDepartmentRules) — but only once the admin confirms it
 * here; nothing is granted silently.
 */
export function DepartmentHeadGrant({
  heads,
  onLinked,
}: {
  heads: Record<string, DepartmentHeadRef>;
  /** Called with heads updated with the matched userIds after granting. */
  onLinked?: (next: Record<string, DepartmentHeadRef>) => void;
}) {
  const { state, updateUser } = useStore();
  const matches = useMemo(() => {
    const out: { dept: string; head: DepartmentHeadRef; userId: string; name: string; userDept: string; has: boolean }[] = [];
    for (const [dept, head] of Object.entries(heads)) {
      const u =
        (head.userId && state.users.find((x) => x.id === head.userId)) ||
        (head.email && state.users.find((x) => x.email.toLowerCase() === head.email.toLowerCase()));
      if (!u || u.status === 'deactivated') continue;
      out.push({ dept, head, userId: u.id, name: u.name, userDept: u.department, has: !!u.canSetDepartmentRules });
    }
    return out;
  }, [heads, state.users]);
  const pending = matches.filter((m) => !m.has);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<number | null>(null);

  if (!matches.length) return null;
  if (!pending.length) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-emerald-700">
        <Check className="h-3.5 w-3.5" />
        {done !== null
          ? `Done — ${done} department head${done === 1 ? '' : 's'} can now set their department’s travel rules.`
          : 'Every department head in HeyVacay can set their department’s travel rules.'}
      </p>
    );
  }

  const grant = () => {
    const chosen = pending.filter((m) => !unchecked.has(m.dept));
    for (const m of chosen) updateUser(m.userId, { canSetDepartmentRules: true });
    const next = { ...heads };
    for (const m of matches) next[m.dept] = { ...m.head, userId: m.userId };
    onLinked?.(next);
    setDone(chosen.length);
  };

  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
        <Shield className="h-4 w-4 text-amber-600" />
        Let department heads set their department&apos;s travel rules?
      </p>
      <p className="mt-1 text-xs text-slate-500">
        {pending.length === 1 ? 'This head is' : 'These heads are'} already in HeyVacay. They&apos;ll get a short setup
        to choose the approval rule for their own department — nobody else&apos;s. Untick anyone you&apos;d rather not.
      </p>
      <ul className="mt-3 space-y-1.5">
        {pending.map((m) => (
          <li key={m.dept}>
            <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={!unchecked.has(m.dept)}
                onChange={(e) =>
                  setUnchecked((cur) => {
                    const n = new Set(cur);
                    if (e.target.checked) n.delete(m.dept);
                    else n.add(m.dept);
                    return n;
                  })
                }
              />
              <span>
                <span className="font-semibold">{m.name}</span> — head of {m.dept}
                {m.userDept && m.userDept.toLowerCase() !== m.dept.toLowerCase() && (
                  <span className="ml-1 text-xs text-amber-700">(listed in HeyVacay under {m.userDept})</span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <Button size="sm" className="mt-3" onClick={grant} disabled={pending.every((m) => unchecked.has(m.dept))}>
        Give rules access
      </Button>
    </div>
  );
}
