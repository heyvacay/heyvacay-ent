'use client';

import { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { useStore } from '@/lib/store';
import { Button, cn } from './ui';
import { Check } from '@/components/icons';
import { IntegrationLogo } from './IntegrationLogo';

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

/** Unique, tidy department names from a roster. */
export function departmentsFrom(people: { department?: string }[]): string[] {
  const out: string[] = [];
  for (const p of people) {
    const d = (p.department || '').trim();
    if (d && !out.some((x) => x.toLowerCase() === d.toLowerCase())) out.push(d);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/**
 * "Sync departments from an integration": pick one or more HR/identity systems.
 * Connected ones can be imported right away; the rest are remembered and their
 * departments are pulled in as soon as they're connected (roster sync).
 */
export function DepartmentSync({
  selected,
  onSelected,
  onImported,
}: {
  selected: string[];
  onSelected: (ids: string[]) => void;
  onImported: (departments: string[]) => void;
}) {
  const { state } = useStore();
  const companyId = state.company.id;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: string[]; failed: string[]; found: number } | null>(null);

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
    const all: string[] = [];
    await Promise.all(
      connectedSelected.map(async (id) => {
        try {
          const res = await fetch(directoryUrl(id, companyId));
          const data = (await res.json()) as { people?: { department?: string }[] };
          if (!res.ok) throw new Error();
          all.push(...departmentsFrom(data.people ?? []));
          ok.push(id);
        } catch {
          failed.push(id);
        }
      })
    );
    const unique = departmentsFrom(all.map((department) => ({ department })));
    onImported(unique);
    setResult({ ok, failed, found: unique.length });
    setBusy(false);
  };

  return (
    <div>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Which systems should we sync from?</p>
      <p className="mt-1 text-xs text-slate-500">
        Pick one or more. Departments stay in sync with these — new teams show up automatically.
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
                    ? `Found ${result.found} department${result.found === 1 ? '' : 's'}.`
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
              we&apos;ll pull the departments in automatically.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
