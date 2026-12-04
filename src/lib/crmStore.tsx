'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  SEED_COMPANIES,
  SEED_REPS,
  ONBOARDING_TEMPLATE,
  PROVISION_INTEGRATIONS,
  STAGE_PROBABILITY,
  DEFAULT_COMMISSION,
  REP_COMMISSION_DOWN,
  REP_COMMISSION_UP,
  ME,
  type AccountStatus,
  type AccountIntake,
  type CommissionState,
  type CommissionHistoryEntry,
  type CommissionApproval,
  type RepRole,
  type Contact,
  type Contract,
  type ContractTerms,
  type CrmTask,
  type Deal,
  type DealStage,
  type Rep,
  type SalesCompany,
  type TaskType,
  type Tier,
} from './crm';
import { todayISO, uid } from './format';
import { sendEmail } from './email';
import { SyncEngine } from './sync/client';
import { CRM_SCHEMA, fromUnits, sortKeysFor, toUnits } from './sync/schemas';
import { mergeUnits, same, type Units } from './sync/units';

const KEY = 'hv_crm_demo_v2';
const REPS_KEY = 'hv_crm_reps_v1';
const COMMISSION_KEY = 'hv_crm_commission_v1';
const ME_KEY = 'hv_crm_me_v1';

interface CrmApi {
  companies: SalesCompany[];
  /** True once the local CRM book has loaded — guards "not found" flashes. */
  hydrated: boolean;
  companyById: (id: string) => SalesCompany | undefined;
  addCompany: (data: {
    name: string;
    domain: string;
    website?: string;
    industry: string;
    tier: Tier;
    employees: number;
    hq: string;
    annualSpend: number;
    accountManager?: string;
    contacts?: Contact[];
    domainJoin?: boolean;
  }) => SalesCompany;
  updateCompany: (id: string, patch: Partial<SalesCompany>) => void;
  setStatus: (id: string, status: AccountStatus) => void;
  assignManager: (id: string, rep: string | undefined) => void;
  toggleStep: (id: string, key: string) => void;
  logActivity: (id: string, text: string) => void;

  addContact: (id: string, contact: Contact) => void;
  addNote: (id: string, text: string) => void;

  addDeal: (
    id: string,
    data: { name: string; value: number; stage: DealStage; closeDate: string }
  ) => void;
  moveDeal: (companyId: string, dealId: string, stage: DealStage) => void;

  addTask: (
    id: string,
    data: { title: string; type: TaskType; due: string }
  ) => void;
  toggleTask: (companyId: string, taskId: string) => void;

  addContract: (
    id: string,
    data: { title: string; terms: ContractTerms; value: number }
  ) => Contract;
  setContractStatus: (companyId: string, contractId: string, status: Contract['status']) => void;
  signContract: (contractId: string, party: 'heyvacay' | 'customer', name: string) => void;

  reps: Rep[];
  addRep: (rep: Rep) => void;
  updateRep: (name: string, patch: Partial<Rep>) => void;
  removeRep: (name: string) => void;

  /** Global commission config (star fallback + region/hotel overrides). */
  commission: CommissionState;
  upsertStarRule: (starRating: number, commissionPercent: number, reason?: string) => void;
  removeStarRule: (starRating: number, reason?: string) => void;
  upsertOverride: (args: {
    scope: 'hotel' | 'region';
    hotelHid?: number | null;
    regionId?: number | null;
    targetLabel: string;
    commissionPercent: number;
    reason?: string;
  }) => void;
  removeOverride: (args: {
    scope: 'hotel' | 'region';
    hotelHid?: number | null;
    regionId?: number | null;
    targetLabel: string;
    reason?: string;
  }) => void;

  /** The signed-in Nova rep, and a setter to switch identity. */
  currentRep: string;
  setCurrentRep: (name: string) => void;
  /** The signed-in rep's role — gates commission management (C-Suite only globally). */
  viewerRole: RepRole;
  /** Provision a lead into a real account (creates the workspace). An optional
   *  intake captures the champion, the integrations to queue, a go-live target
   *  and kickoff notes — all recorded on the account. */
  provisionAccount: (id: string, intake?: AccountIntake) => void;
  /** Effective global star-rate for a rating. */
  globalStarRate: (starRating: number) => number;
  /** Turn a company's own commission on/off (seeds from global on enable). */
  setCompanyCustomCommission: (id: string, on: boolean) => void;
  /**
   * Set a company's star-rate. Reps can move it within [global-1, global+2];
   * beyond that it's filed for C-Suite approval instead of applied. Returns
   * what happened.
   */
  setCompanyStarRate: (
    id: string,
    starRating: number,
    pct: number
  ) => 'applied' | 'approval_requested';
  commissionApprovals: CommissionApproval[];
  resolveCommissionApproval: (approvalId: string, approve: boolean) => void;

  reset: () => void;
}

const Ctx = createContext<CrmApi | null>(null);

/** Back-fill arrays/fields added after an older browser last saved. */
function hydrateCompany(c: Partial<SalesCompany>): SalesCompany {
  return {
    ...(c as SalesCompany),
    deals: c.deals ?? [],
    contracts: c.contracts ?? [],
    tasks: c.tasks ?? [],
    notes: c.notes ?? [],
    activity: c.activity ?? [],
    contacts: c.contacts ?? [],
    onboarding: c.onboarding ?? ONBOARDING_TEMPLATE.map((s) => ({ ...s, done: false })),
    health: c.health ?? 60,
  };
}

export function CrmProvider({ children }: { children: ReactNode }) {
  const [companies, setCompanies] = useState<SalesCompany[]>(SEED_COMPANIES);
  const [reps, setReps] = useState<Rep[]>(SEED_REPS);
  const [commission, setCommissionState] = useState<CommissionState>(DEFAULT_COMMISSION);
  // Who is signed in to Nova. The viewer's role is DERIVED from this rep, so
  // C-Suite access is known from the identity, never guessed.
  const [currentRep, setCurrentRepState] = useState<string>(ME);
  const [commissionApprovals, setCommissionApprovals] = useState<CommissionApproval[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      hadCacheRef.current = !!raw;
      if (raw) {
        const parsed = JSON.parse(raw) as SalesCompany[];
        if (Array.isArray(parsed)) setCompanies(parsed.map(hydrateCompany));
      }
      const rawReps = localStorage.getItem(REPS_KEY);
      if (rawReps) {
        const parsed = JSON.parse(rawReps) as Rep[];
        if (Array.isArray(parsed) && parsed.length) setReps(parsed);
      }
      const rawComm = localStorage.getItem(COMMISSION_KEY);
      if (rawComm) {
        const parsed = JSON.parse(rawComm) as CommissionState;
        if (parsed?.starRules) setCommissionState(parsed);
      }
      const rawMe = localStorage.getItem(ME_KEY);
      if (rawMe) setCurrentRepState(rawMe);
    } catch {
      /* ignore */
    }
    setHydrated(true);
  }, []);

  // The shared Nova book lives in the database. This device keeps a cache
  // (above), pushes only what it changed and picks up every other rep's changes
  // within seconds. The signed-in rep (currentRep) stays per-device.
  const docRef = useRef({ companies, reps, commission, commissionApprovals });
  docRef.current = { companies, reps, commission, commissionApprovals };
  const engineRef = useRef<SyncEngine | null>(null);
  const hadCacheRef = useRef(false);
  useEffect(() => {
    if (!hydrated) return;
    const owns = (k: string) => !k.startsWith('c:novaBookings:');
    const asDoc = () => docRef.current as unknown as Record<string, unknown>;
    const units = (d: Record<string, unknown>): Units => {
      const u = toUnits(CRM_SCHEMA, d);
      for (const k of Object.keys(u)) if (!owns(k)) delete u[k];
      return u;
    };
    const eng = new SyncEngine(
      {
        doc: 'crm',
        id: 'crm',
        owns,
        getLocal: () => units(asDoc()),
        sortKeys: (newKeys, ord) => sortKeysFor(CRM_SCHEMA, asDoc(), ord, newKeys),
        applyRemote: (base, remote, ord) => {
          const local = units(asDoc());
          const merged = mergeUnits(base, local, remote);
          if (same(merged, local)) return false;
          const next = fromUnits(CRM_SCHEMA, merged, asDoc(), ord) as unknown as {
            companies: SalesCompany[];
            reps: Rep[];
            commission?: CommissionState;
            commissionApprovals?: CommissionApproval[];
          };
          setCompanies(next.companies.map(hydrateCompany));
          setReps(next.reps);
          setCommissionState(next.commission?.starRules ? next.commission : DEFAULT_COMMISSION);
          setCommissionApprovals(next.commissionApprovals ?? []);
          return true;
        },
        firstSync: hadCacheRef.current ? 'legacy' : 'adopt',
      },
      'book',
    );
    engineRef.current = eng;
    eng.start();
    const flush = () => eng.flush(true);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      eng.flush(true);
      eng.stop();
      engineRef.current = null;
    };
  }, [hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(companies));
      localStorage.setItem(REPS_KEY, JSON.stringify(reps));
      localStorage.setItem(COMMISSION_KEY, JSON.stringify(commission));
      localStorage.setItem(ME_KEY, currentRep);
    } catch {
      /* ignore */
    }
    engineRef.current?.localChanged();
  }, [companies, reps, commission, currentRep, commissionApprovals, hydrated]);

  const setCurrentRep = useCallback((name: string) => setCurrentRepState(name), []);
  // The signed-in rep's role drives all gating (commission management, etc.).
  const viewerRole: RepRole =
    reps.find((r) => r.name === currentRep)?.role ?? 'Account Executive';

  const addRep = useCallback(
    (rep: Rep) => setReps((rs) => (rs.some((r) => r.name === rep.name) ? rs : [...rs, rep])),
    []
  );
  const updateRep = useCallback(
    (name: string, patch: Partial<Rep>) =>
      setReps((rs) => rs.map((r) => (r.name === name ? { ...r, ...patch } : r))),
    []
  );
  const removeRep = useCallback((name: string) => {
    setReps((rs) => rs.filter((r) => r.name !== name));
  }, []);

  const companyById = useCallback(
    (id: string) => companies.find((c) => c.id === id),
    [companies]
  );

  const patch = useCallback(
    (id: string, fn: (c: SalesCompany) => SalesCompany) =>
      setCompanies((cs) => cs.map((c) => (c.id === id ? fn(c) : c))),
    []
  );

  const log = (c: SalesCompany, text: string): SalesCompany => ({
    ...c,
    activity: [{ date: todayISO(), text }, ...c.activity],
  });

  const addCompany: CrmApi['addCompany'] = useCallback((data) => {
    const co: SalesCompany = {
      id: uid('co'),
      name: data.name,
      domain: data.domain,
      website: data.website,
      status: 'lead',
      industry: data.industry,
      tier: data.tier,
      employees: data.employees,
      hq: data.hq,
      accountManager: data.accountManager,
      annualSpend: data.annualSpend,
      savings: 0,
      health: 60,
      nextStep: 'Qualify budget + authority',
      createdAt: todayISO(),
      domainJoin: data.domainJoin,
      onboarding: ONBOARDING_TEMPLATE.map((s) => ({ ...s, done: false })),
      contacts: data.contacts ?? [],
      deals: [],
      contracts: [],
      tasks: [],
      notes: [],
      activity: [{ date: todayISO(), text: 'Company created' }],
    };
    setCompanies((cs) => [co, ...cs]);
    return co;
  }, []);

  const updateCompany: CrmApi['updateCompany'] = useCallback(
    (id, p) => patch(id, (c) => ({ ...c, ...p })),
    [patch]
  );

  const setStatus: CrmApi['setStatus'] = useCallback(
    (id, status) => patch(id, (c) => log({ ...c, status }, `Status → ${status}`)),
    [patch]
  );

  const assignManager: CrmApi['assignManager'] = useCallback(
    (id, rep) =>
      patch(id, (c) =>
        log(
          { ...c, accountManager: rep },
          rep ? `Account manager → ${rep}` : 'Account manager cleared'
        )
      ),
    [patch]
  );

  const provisionAccount: CrmApi['provisionAccount'] = useCallback(
    (id, intake) => {
      // Side effect: email EVERY champion an invite so each of them can access
      // the account and run their own setup. Fired once, when provisioning a
      // lead. Recipients = every contact flagged as a champion, plus the intake
      // champion — deduped by email.
      const target = companies.find((c) => c.id === id);
      if (target && target.status === 'lead') {
        const recipients = new Map<string, string>(); // email(lower) -> display name
        for (const ct of target.contacts) {
          const e = (ct.email ?? '').trim();
          if (ct.champion && e) recipients.set(e.toLowerCase(), ct.name || 'there');
        }
        const icEmail = (intake?.championEmail ?? '').trim();
        if (icEmail) recipients.set(icEmail.toLowerCase(), (intake?.championName ?? '').trim() || 'there');
        for (const extra of intake?.champions ?? []) {
          const e = (extra.email ?? '').trim();
          if (e) recipients.set(e.toLowerCase(), (extra.name ?? '').trim() || 'there');
        }
        if (recipients.size > 0) {
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          for (const [email, name] of recipients) {
            try {
              const joinUrl = `${origin}/join?email=${encodeURIComponent(email)}&company=${encodeURIComponent(target.id)}`;
              void sendEmail('invite', email, {
                name,
                company: target.name,
                inviter: currentRep,
                role: 'Account owner (Admin)',
                joinUrl,
              });
            } catch {
              /* non-fatal — provisioning still proceeds */
            }
          }
        }
      }
      return patch(id, (c) => {
        // Only a lead needs provisioning; anything further along already has an
        // account. Moving to "onboarding" creates the workspace the rep enters.
        if (c.status !== 'lead') return c;

        // Fold the champion(s) into contacts. Multiple champions are supported:
        // we never unset an existing champion flag — we flag the matched contact
        // (or append a new one) for the primary champion and each extra champion.
        let contacts = c.contacts;
        const foldChampion = (name?: string, title?: string, email?: string, phone?: string) => {
          const e = (email ?? '').trim().toLowerCase();
          const existing = contacts.find((ct) => e && ct.email.trim().toLowerCase() === e);
          if (existing) {
            contacts = contacts.map((ct) => (ct === existing ? { ...ct, champion: true } : ct));
          } else if ((name ?? '').trim() || e) {
            contacts = [
              ...contacts,
              { name: name ?? '', title: title ?? '', email: email ?? '', phone, champion: true },
            ];
          }
        };
        if (intake?.championEmail || intake?.championName) {
          foldChampion(intake.championName, intake.championTitle, intake.championEmail, intake.championPhone);
        }
        for (const extra of intake?.champions ?? []) {
          foldChampion(extra.name, extra.title, extra.email, extra.phone);
        }

        // Queue integrations: mark the kickoff step done, and the integrations
        // step done only once the rep has picked at least one to connect.
        const queued = intake?.integrations ?? [];
        const onboarding = c.onboarding.map((s) =>
          s.key === 'kickoff'
            ? { ...s, done: true }
            : s.key === 'integrations' && queued.length > 0
              ? { ...s, done: false }
              : s
        );

        const intakeLines: string[] = [];
        if (intake?.championName)
          intakeLines.push(`Champion: ${intake.championName}${intake.championTitle ? ` (${intake.championTitle})` : ''}`);
        if (queued.length)
          intakeLines.push(
            `Integrations queued: ${queued
              .map((k) => PROVISION_INTEGRATIONS.find((i) => i.key === k)?.label ?? k)
              .join(', ')}`
          );
        if (intake?.goLive) intakeLines.push(`Target go-live: ${intake.goLive}`);
        if (intake?.notes) intakeLines.push(intake.notes);

        const notes = intakeLines.length
          ? [
              { id: uid('n'), text: intakeLines.join(' · '), author: ME, date: todayISO() },
              ...c.notes,
            ]
          : c.notes;

        return log(
          {
            ...c,
            status: 'onboarding',
            accountManager: c.accountManager ?? currentRep,
            contacts,
            onboarding,
            notes,
            nextStep:
              intake?.championName
                ? `Kickoff with ${intake.championName}`
                : 'Kickoff call + policy setup',
          },
          `Account created by ${currentRep}${
            intake?.championName ? ` · champion ${intake.championName}` : ''
          }`
        );
      });
    },
    [patch, currentRep, companies]
  );

  const toggleStep: CrmApi['toggleStep'] = useCallback(
    (id, key) =>
      patch(id, (c) => ({
        ...c,
        onboarding: c.onboarding.map((s) =>
          s.key === key ? { ...s, done: !s.done } : s
        ),
      })),
    [patch]
  );

  const logActivity: CrmApi['logActivity'] = useCallback(
    (id, text) => patch(id, (c) => log(c, text)),
    [patch]
  );

  const addContact: CrmApi['addContact'] = useCallback(
    (id, contact) =>
      patch(id, (c) =>
        log({ ...c, contacts: [...c.contacts, contact] }, `Contact added — ${contact.name}`)
      ),
    [patch]
  );

  const addNote: CrmApi['addNote'] = useCallback(
    (id, text) =>
      patch(id, (c) => ({
        ...c,
        notes: [
          { id: uid('n'), text, author: ME, date: todayISO() },
          ...c.notes,
        ],
      })),
    [patch]
  );

  const addDeal: CrmApi['addDeal'] = useCallback(
    (id, data) =>
      patch(id, (c) =>
        log(
          {
            ...c,
            deals: [
              {
                id: uid('d'),
                companyId: id,
                name: data.name,
                stage: data.stage,
                value: data.value,
                probability: STAGE_PROBABILITY[data.stage],
                closeDate: data.closeDate,
                owner: c.accountManager ?? ME,
                createdAt: todayISO(),
              },
              ...c.deals,
            ],
          },
          `Deal created — ${data.name}`
        )
      ),
    [patch]
  );

  const moveDeal: CrmApi['moveDeal'] = useCallback(
    (companyId, dealId, stage) =>
      patch(companyId, (c) => {
        const deal = c.deals.find((d) => d.id === dealId);
        return log(
          {
            ...c,
            deals: c.deals.map((d) =>
              d.id === dealId
                ? { ...d, stage, probability: STAGE_PROBABILITY[stage] }
                : d
            ),
          },
          `${deal?.name ?? 'Deal'} → ${stage}`
        );
      }),
    [patch]
  );

  const addTask: CrmApi['addTask'] = useCallback(
    (id, data) =>
      patch(id, (c) => ({
        ...c,
        tasks: [
          {
            id: uid('t'),
            companyId: id,
            title: data.title,
            type: data.type,
            due: data.due,
            done: false,
            owner: c.accountManager ?? ME,
            createdAt: todayISO(),
          },
          ...c.tasks,
        ],
      })),
    [patch]
  );

  const toggleTask: CrmApi['toggleTask'] = useCallback(
    (companyId, taskId) =>
      patch(companyId, (c) => ({
        ...c,
        tasks: c.tasks.map((t) =>
          t.id === taskId ? { ...t, done: !t.done } : t
        ),
      })),
    [patch]
  );

  const addContract: CrmApi['addContract'] = useCallback(
    (id, data) => {
      const contract: Contract = {
        id: uid('ct'),
        companyId: id,
        title: data.title,
        status: 'draft',
        terms: data.terms,
        value: data.value,
        createdAt: todayISO(),
        createdBy: ME,
      };
      patch(id, (c) =>
        log({ ...c, contracts: [contract, ...c.contracts] }, `Contract drafted — ${data.title}`)
      );
      return contract;
    },
    [patch]
  );

  const setContractStatus: CrmApi['setContractStatus'] = useCallback(
    (companyId, contractId, status) =>
      patch(companyId, (c) => {
        const ct = c.contracts.find((x) => x.id === contractId);
        return log(
          {
            ...c,
            contracts: c.contracts.map((x) =>
              x.id === contractId ? { ...x, status } : x
            ),
          },
          `${ct?.title ?? 'Contract'} → ${status}`
        );
      }),
    [patch]
  );

  const signContract: CrmApi['signContract'] = useCallback(
    (contractId, party, name) =>
      setCompanies((cs) =>
        cs.map((c) => {
          if (!c.contracts.some((x) => x.id === contractId)) return c;
          return {
            ...c,
            contracts: c.contracts.map((x) => {
              if (x.id !== contractId) return x;
              const signatures = {
                ...x.signatures,
                [party]: { name, date: todayISO() },
              };
              const bothSigned = Boolean(signatures.heyvacay && signatures.customer);
              return {
                ...x,
                signatures,
                status: bothSigned ? ('signed' as const) : x.status === 'draft' ? ('sent' as const) : x.status,
              };
            }),
            activity: [
              { date: todayISO(), text: `${party === 'heyvacay' ? 'HeyVacay' : 'Customer'} signed — ${name}` },
              ...c.activity,
            ],
          };
        })
      ),
    []
  );

  const hist = (
    e: Omit<CommissionHistoryEntry, 'id' | 'changedBy' | 'changedAt'>
  ): CommissionHistoryEntry => ({
    id: uid('ch'),
    changedBy: ME,
    changedAt: new Date().toISOString(),
    ...e,
  });

  const upsertStarRule: CrmApi['upsertStarRule'] = useCallback(
    (starRating, commissionPercent, reason) =>
      setCommissionState((s) => {
        const existing = s.starRules.find((r) => r.starRating === starRating);
        const starRules = existing
          ? s.starRules.map((r) => (r.starRating === starRating ? { ...r, commissionPercent } : r))
          : [...s.starRules, { starRating, commissionPercent }];
        return {
          ...s,
          starRules,
          history: [
            hist({
              scope: 'star',
              targetLabel: `${starRating}★`,
              action: existing ? 'updated' : 'created',
              oldPercent: existing?.commissionPercent ?? null,
              newPercent: commissionPercent,
              reason,
            }),
            ...s.history,
          ],
        };
      }),
    []
  );

  const removeStarRule: CrmApi['removeStarRule'] = useCallback(
    (starRating, reason) =>
      setCommissionState((s) => {
        const existing = s.starRules.find((r) => r.starRating === starRating);
        if (!existing) return s;
        return {
          ...s,
          starRules: s.starRules.filter((r) => r.starRating !== starRating),
          history: [
            hist({
              scope: 'star',
              targetLabel: `${starRating}★`,
              action: 'removed',
              oldPercent: existing.commissionPercent,
              newPercent: null,
              reason,
            }),
            ...s.history,
          ],
        };
      }),
    []
  );

  const overrideKey = (o: { scope: string; hotelHid?: number | null; regionId?: number | null }) =>
    o.scope === 'hotel' ? `hotel-${o.hotelHid}` : `region-${o.regionId}`;

  const upsertOverride: CrmApi['upsertOverride'] = useCallback(
    ({ scope, hotelHid, regionId, targetLabel, commissionPercent, reason }) =>
      setCommissionState((s) => {
        const key = overrideKey({ scope, hotelHid, regionId });
        const existing = s.overrides.find((o) => overrideKey(o) === key);
        const now = new Date().toISOString();
        const overrides = existing
          ? s.overrides.map((o) =>
              overrideKey(o) === key
                ? { ...o, commissionPercent, targetLabel, lastChangedBy: ME, lastChangedAt: now }
                : o
            )
          : [
              ...s.overrides,
              {
                id: uid('cov'),
                scope,
                hotelHid: scope === 'hotel' ? hotelHid ?? null : null,
                regionId: scope === 'region' ? regionId ?? null : null,
                targetLabel,
                commissionPercent,
                lastChangedBy: ME,
                lastChangedAt: now,
              },
            ];
        return {
          ...s,
          overrides,
          history: [
            hist({
              scope,
              targetLabel,
              action: existing ? 'updated' : 'created',
              oldPercent: existing?.commissionPercent ?? null,
              newPercent: commissionPercent,
              reason,
            }),
            ...s.history,
          ],
        };
      }),
    []
  );

  const removeOverride: CrmApi['removeOverride'] = useCallback(
    ({ scope, hotelHid, regionId, targetLabel, reason }) =>
      setCommissionState((s) => {
        const key = overrideKey({ scope, hotelHid, regionId });
        const existing = s.overrides.find((o) => overrideKey(o) === key);
        if (!existing) return s;
        return {
          ...s,
          overrides: s.overrides.filter((o) => overrideKey(o) !== key),
          history: [
            hist({
              scope,
              targetLabel: targetLabel || existing.targetLabel,
              action: 'removed',
              oldPercent: existing.commissionPercent,
              newPercent: null,
              reason,
            }),
            ...s.history,
          ],
        };
      }),
    []
  );

  const globalStarRate: CrmApi['globalStarRate'] = useCallback(
    (starRating) =>
      commission.starRules.find((r) => r.starRating === starRating)?.commissionPercent ?? 0,
    [commission]
  );

  const setCompanyCustomCommission: CrmApi['setCompanyCustomCommission'] = useCallback(
    (id, on) =>
      patch(id, (c) => {
        if (on && !c.commissionStars) {
          const stars: Record<string, number> = {};
          commission.starRules.forEach((r) => {
            stars[String(r.starRating)] = r.commissionPercent;
          });
          return { ...c, customCommission: true, commissionStars: stars };
        }
        return { ...c, customCommission: on };
      }),
    [patch, commission]
  );

  const setCompanyStarRate: CrmApi['setCompanyStarRate'] = useCallback(
    (id, starRating, pct) => {
      const company = companies.find((c) => c.id === id);
      const globalPct =
        commission.starRules.find((r) => r.starRating === starRating)?.commissionPercent ?? 0;
      const withinBand =
        pct >= globalPct - REP_COMMISSION_DOWN && pct <= globalPct + REP_COMMISSION_UP;
      if (viewerRole !== 'C-Suite' && !withinBand) {
        // File for C-Suite approval; notify every C-Suite member.
        const approval: CommissionApproval = {
          id: uid('capp'),
          companyId: id,
          companyName: company?.name ?? id,
          starRating,
          fromPercent: company?.commissionStars?.[String(starRating)] ?? globalPct,
          toPercent: pct,
          globalPercent: globalPct,
          requestedBy: currentRep,
          requestedAt: new Date().toISOString(),
          status: 'pending',
        };
        setCommissionApprovals((a) => [approval, ...a]);
        reps
          .filter((r) => r.role === 'C-Suite' && r.email)
          .forEach((r) =>
            sendEmail('approvalPending', r.email as string, {
              manager: r.name,
              travelerName: currentRep,
              title: `Commission change — ${company?.name ?? id} ${starRating}★`,
              dates: `${pct}% (global ${globalPct}%)`,
              total: 0,
              savings: 0,
            })
          );
        return 'approval_requested';
      }
      patch(id, (c) => ({
        ...c,
        customCommission: true,
        commissionStars: { ...(c.commissionStars ?? {}), [String(starRating)]: pct },
      }));
      return 'applied';
    },
    [companies, commission, viewerRole, reps, patch, currentRep]
  );

  const resolveCommissionApproval: CrmApi['resolveCommissionApproval'] = useCallback(
    (approvalId, approve) =>
      setCommissionApprovals((list) =>
        list.map((a) => {
          if (a.id !== approvalId || a.status !== 'pending') return a;
          if (approve) {
            setCompanies((cs) =>
              cs.map((c) =>
                c.id === a.companyId
                  ? {
                      ...c,
                      customCommission: true,
                      commissionStars: {
                        ...(c.commissionStars ?? {}),
                        [String(a.starRating)]: a.toPercent,
                      },
                    }
                  : c
              )
            );
          }
          return { ...a, status: approve ? 'approved' : 'rejected' };
        })
      ),
    []
  );

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(KEY);
      localStorage.removeItem(REPS_KEY);
      localStorage.removeItem(COMMISSION_KEY);
    } catch {
      /* ignore */
    }
    setCompanies(SEED_COMPANIES);
    setReps(SEED_REPS);
    setCommissionState(DEFAULT_COMMISSION);
    setCommissionApprovals([]);
  }, []);

  return (
    <Ctx.Provider
      value={{
        companies,
        hydrated,
        companyById,
        addCompany,
        updateCompany,
        setStatus,
        assignManager,
        toggleStep,
        logActivity,
        addContact,
        addNote,
        addDeal,
        moveDeal,
        addTask,
        toggleTask,
        addContract,
        setContractStatus,
        signContract,
        reps,
        addRep,
        updateRep,
        removeRep,
        commission,
        upsertStarRule,
        removeStarRule,
        upsertOverride,
        removeOverride,
        currentRep,
        setCurrentRep,
        viewerRole,
        provisionAccount,
        globalStarRate,
        setCompanyCustomCommission,
        setCompanyStarRate,
        commissionApprovals,
        resolveCommissionApproval,
        reset,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useCrm(): CrmApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useCrm must be used within CrmProvider');
  return v;
}
