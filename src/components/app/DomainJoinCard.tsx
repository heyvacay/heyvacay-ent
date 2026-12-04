'use client';

import { useCallback, useEffect, useState } from 'react';
import { useStore } from '@/lib/store';
import { activeCompanyId } from '@/lib/companyContext';
import { Badge, Button, Card, Input } from '@/components/app/ui';
import { Globe } from '@/components/icons';
import { isClaimableDomain, normalizeDomain, type DomainStatus } from '@/lib/auth/domainJoin';

const STATUS: Record<DomainStatus, { label: string; tone: 'green' | 'amber' | 'red' | 'slate'; help: string }> = {
  active: { label: 'Active', tone: 'green', help: 'People with this email can join now.' },
  needs_verification: {
    label: 'Needs verification',
    tone: 'amber',
    help: 'An admin signed in with an email at this domain confirms it automatically (open this page while signed in as them), or ask HeyVacay support.',
  },
  taken: { label: 'Used by another company', tone: 'red', help: 'Another company on HeyVacay already uses this domain. Contact HeyVacay support.' },
  invalid: { label: 'Not allowed', tone: 'slate', help: 'Personal email providers can’t be used for self-join.' },
};

/**
 * Admin control for domain self-join: on/off, which email domains, and whether
 * each domain is live. Joining itself happens on /join.
 */
export function DomainJoinCard() {
  const { state, setCompanySetup } = useStore();
  const setup = state.company.setup ?? {};
  const sj = setup.domainSelfJoin ?? { enabled: false, domains: state.company.domain ? [state.company.domain] : [] };
  const [input, setInput] = useState('');
  const [statuses, setStatuses] = useState<Record<string, DomainStatus>>({});
  const [err, setErr] = useState('');
  const companyId = activeCompanyId();

  const refresh = useCallback(async () => {
    if (!companyId) return;
    try {
      const r = await fetch(`/api/workspace/domains?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = (await r.json()) as { domains: { domain: string; status: DomainStatus }[] };
      setStatuses(Object.fromEntries(j.domains.map((d) => [d.domain, d.status])));
    } catch {
      /* offline */
    }
  }, [companyId]);

  // The workspace save that carries a change is debounced (~1.2 s), so check
  // shortly after any change.
  const key = `${sj.enabled}|${sj.domains.join(',')}`;
  useEffect(() => {
    void refresh();
    const t = setTimeout(refresh, 2500);
    return () => clearTimeout(t);
  }, [key, refresh]);

  const save = (patch: Partial<typeof sj>) =>
    setCompanySetup({
      domainSelfJoin: { ...sj, ...patch },
      ...(patch.enabled ? { signInMethod: 'domain_join' as const } : {}),
    });

  const add = () => {
    const d = normalizeDomain(input);
    if (!d) return setErr('Enter a domain like company.com');
    if (!isClaimableDomain(d)) return setErr('Personal email providers can’t be used.');
    setErr('');
    setInput('');
    if (!sj.domains.includes(d)) save({ domains: [...sj.domains, d] });
  };

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            <Globe className="h-4 w-4 text-brand-dark" /> Join with a work email
          </h2>
          <p className="mt-1 max-w-xl text-sm text-slate-500">
            When this is on, anyone who signs up at <span className="font-medium">/join</span> with a verified email at
            one of these domains joins {state.company.name} as a traveler — no invite needed.
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
          <input
            type="checkbox"
            className="h-4 w-4 accent-brand"
            checked={sj.enabled}
            onChange={(e) => save({ enabled: e.target.checked })}
          />
          {sj.enabled ? 'On' : 'Off'}
        </label>
      </div>

      <ul className="mt-4 space-y-2">
        {sj.domains.map((d) => {
          const st = sj.enabled ? statuses[normalizeDomain(d)] : undefined;
          const meta = st ? STATUS[st] : null;
          return (
            <li key={d} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm">
              <span className="font-medium text-slate-800">@{d}</span>
              {!sj.enabled ? (
                <Badge color="slate">Off</Badge>
              ) : meta ? (
                <Badge color={meta.tone}>{meta.label}</Badge>
              ) : (
                <Badge color="slate">Checking…</Badge>
              )}
              {meta && st !== 'active' && <span className="w-full text-xs text-slate-500 sm:w-auto sm:flex-1">{meta.help}</span>}
              <button
                type="button"
                onClick={() => save({ domains: sj.domains.filter((x) => x !== d) })}
                className="ml-auto text-xs font-medium text-slate-400 hover:text-rose-600"
              >
                Remove
              </button>
            </li>
          );
        })}
        {sj.domains.length === 0 && <li className="text-sm text-slate-400">No domains yet.</li>}
      </ul>

      <div className="mt-3 flex max-w-md gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          placeholder="company.com"
        />
        <Button variant="outline" className="shrink-0 whitespace-nowrap" onClick={add}>Add domain</Button>
      </div>
      {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
    </Card>
  );
}
