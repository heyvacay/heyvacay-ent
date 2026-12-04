import 'server-only';

/**
 * Roster / directory sync providers — one registry behind one set of dynamic
 * routes (/api/integrations/roster/[provider]/…) and one shared UI panel. Each
 * provider normalizes its people to NormPerson so the client import is identical.
 *
 * Every provider returns, per person, their title, department and MANAGER
 * (id / email / name as the provider references them), and the directory routes
 * add per-department HEADS (provider-stated where the API has one, otherwise
 * derived from the reporting lines — see directory.ts). Every fetch paginates
 * to the end of the directory (capped at DIRECTORY_CAP people).
 *
 * Two connect styles:
 *  - apikey  : the admin pastes per-company credentials (no shared app, no IaC).
 *              e.g. Rippling, Okta, Workday, UKG Pro.
 *  - oauth   : the company authorizes a shared HeyVacay app (needs server
 *              secrets + IaC). e.g. Gusto, Google Workspace.
 */

import { GUSTO, GOOGLE_WS } from '@/lib/config.server';
import { signState, verifyState } from './oauthState.server';
import {
  getConnection,
  putConnection,
  patchConnection,
  deleteConnection,
  type IntegrationConnection,
  type IntegrationProvider,
} from './tokenStore.server';
import {
  DIRECTORY_CAP,
  buildDirectory,
  nextIfFull,
  nextLink,
  paginate,
  pick,
  type DirectoryResult,
  type NormPerson,
} from './directory';
import {
  isPerson,
  mapGoogle,
  mapGusto,
  mapOkta,
  mapRippling,
  mapUkg,
  mapWorkday,
  type GoogleUser,
} from './directoryMappers';

export type { NormPerson, DirectoryResult } from './directory';

export interface ApiKeyField {
  key: string;
  label: string;
  placeholder?: string;
  type?: 'text' | 'password';
}

const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** People fetched from a provider plus whether the cap cut it short. */
interface Fetched {
  people: NormPerson[];
  label: string;
  truncated?: boolean;
}

/** Pull an array out of `{ <key>: [...] }` or a bare array. */
function arrayOf(data: unknown, keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  const o = (data ?? {}) as Record<string, unknown>;
  for (const k of keys) if (Array.isArray(o[k])) return o[k] as Record<string, unknown>[];
  return [];
}

/* ------------------------------------------------------------------ */
/* API-key providers                                                   */
/* ------------------------------------------------------------------ */

interface ApiKeyProvider {
  kind: 'apikey';
  fields: ApiKeyField[];
  help?: string;
  /** Validate + fetch the whole directory; throws a friendly error on bad creds. */
  fetch(creds: Record<string, string>): Promise<Fetched>;
}

/**
 * Rippling Platform API — GET /platform/api/employees, offset/limit paging
 * (limit ≤ 100). Employee fields used: id, firstName, lastName, workEmail,
 * title, department, manager (the manager's employee id). Department may come
 * back as an id, so we also read /platform/api/departments to name it.
 */
const rippling: ApiKeyProvider = {
  kind: 'apikey',
  fields: [{ key: 'apiKey', label: 'API key', type: 'password', placeholder: 'Rippling API key' }],
  help: 'Create an API key in Rippling → Settings → API / Custom integrations.',
  async fetch(creds) {
    const h = { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' };
    const base = 'https://api.rippling.com/platform/api';
    const LIMIT = 100;
    const deptNames = new Map<string, string>();
    try {
      const d = await fetch(`${base}/departments?limit=1000`, { headers: h, cache: 'no-store' });
      if (d.ok) {
        for (const r of arrayOf(await d.json().catch(() => null), ['results', 'data'])) {
          const id = pick(r, ['id']);
          const name = pick(r, ['name']);
          if (id && name) deptNames.set(id, name);
        }
      }
    } catch {
      /* department names are a nicety */
    }
    const { items, truncated } = await paginate<Record<string, unknown>, number>(0, async (offset) => {
      const res = await fetch(`${base}/employees?limit=${LIMIT}&offset=${offset}`, { headers: h, cache: 'no-store' });
      if (res.status === 401 || res.status === 403) throw new Error('Rippling rejected the API key.');
      if (!res.ok) throw new Error(`Rippling API ${res.status}`);
      const rows = arrayOf(await res.json().catch(() => null), ['results', 'data']);
      return { items: rows, next: nextIfFull(rows.length, LIMIT, offset + rows.length) };
    });
    const people = items.map((e) => mapRippling(e, deptNames)).filter(isPerson);
    return { people, label: 'Rippling', truncated };
  },
};

/**
 * Okta Users API — GET /api/v1/users, cursor paging via the Link rel="next"
 * header (limit ≤ 200). Profile fields used: firstName, lastName, email/login,
 * title, department, managerId (often an employee number or Okta id), manager
 * (display name), employeeNumber.
 */
const okta: ApiKeyProvider = {
  kind: 'apikey',
  fields: [
    { key: 'domain', label: 'Okta domain', placeholder: 'yourco.okta.com' },
    { key: 'apiToken', label: 'API token', type: 'password', placeholder: 'Okta API token (SSWS)' },
  ],
  help: 'Create a token in Okta → Security → API → Tokens.',
  async fetch(creds) {
    const domain = creds.domain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    const origin = `https://${domain}`;
    const { items, truncated } = await paginate<Record<string, unknown>, string>(
      `${origin}/api/v1/users?limit=200`,
      async (url) => {
        // Only ever follow links on the tenant's own host.
        if (new URL(url).origin !== origin) return { items: [] };
        const res = await fetch(url, {
          headers: { Authorization: `SSWS ${creds.apiToken}`, Accept: 'application/json' },
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) throw new Error('Okta rejected the API token.');
        if (!res.ok) throw new Error(`Okta API ${res.status}`);
        const rows = arrayOf(await res.json().catch(() => null), []);
        return { items: rows, next: nextLink(res.headers.get('link')) };
      }
    );
    const people = items.map(mapOkta).filter(isPerson);
    return { people, label: domain, truncated };
  },
};

/**
 * Workday — a Report-as-a-Service (RaaS) custom report. RaaS returns the whole
 * report in one response (`Report_Entry`, no paging parameters), so there is
 * nothing to page; we still enforce the cap. The report should include the
 * worker's Manager (Workday's "Manager" = the supervisory organization's
 * manager) and, ideally, the Supervisory Organization's Manager column — when
 * present that is used directly as the department head.
 */
const workday: ApiKeyProvider = {
  kind: 'apikey',
  fields: [
    { key: 'reportUrl', label: 'RaaS report URL (JSON)', placeholder: 'https://…/ccx/service/customreport2/…' },
    { key: 'username', label: 'ISU username', placeholder: 'integration-user@tenant' },
    { key: 'password', label: 'ISU password', type: 'password' },
  ],
  help:
    'Use a Workday Report-as-a-Service (RaaS) report that outputs workers with Employee ID, name, work email, business title, supervisory organization (department), Manager (+ Manager email / ID) and the Supervisory Organization Manager, plus an Integration System User (ISU).',
  async fetch(creds) {
    const url = creds.reportUrl.includes('format=') ? creds.reportUrl : `${creds.reportUrl}${creds.reportUrl.includes('?') ? '&' : '?'}format=json`;
    const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
    const res = await fetch(url, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) throw new Error('Workday rejected the ISU credentials.');
    if (!res.ok) throw new Error(`Workday RaaS ${res.status}`);
    const data = (await res.json().catch(() => null)) as { Report_Entry?: Record<string, unknown>[] } | null;
    const all = data?.Report_Entry || [];
    const rows = all.slice(0, DIRECTORY_CAP);
    const people = rows.map(mapWorkday).filter(isPerson);
    return { people, label: 'Workday', truncated: all.length > rows.length };
  },
};

/**
 * UKG Pro — personnel REST API, page / per_page paging (per_page ≤ 100).
 * employee-demographic-details gives name + work email; employment-details
 * adds job title, org levels and the supervisor (supervisorEmployeeID,
 * supervisorFirstName/LastName). The two are joined on employeeID.
 */
const ukg: ApiKeyProvider = {
  kind: 'apikey',
  fields: [
    { key: 'serviceUrl', label: 'Service URL', placeholder: 'https://service5.ultipro.com' },
    { key: 'customerApiKey', label: 'Customer API key', type: 'password', placeholder: 'US-xxxxxxxxx' },
    { key: 'username', label: 'Service account username', placeholder: 'svc-integration' },
    { key: 'password', label: 'Service account password', type: 'password' },
  ],
  help:
    'In UKG Pro → System Configuration → Security → Web Services, create a service account and note its username/password, then copy your Customer API Key and your data-center Service URL (e.g. https://service5.ultipro.com). Read-only is enough (Employee Demographic Details + Employment Details).',
  async fetch(creds) {
    const base = (creds.serviceUrl || '').trim().replace(/^(?!https?:\/\/)/, 'https://').replace(/\/+$/, '');
    if (!base) throw new Error('A UKG Pro Service URL is required.');
    const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
    const headers = {
      'US-Customer-Api-Key': (creds.customerApiKey || '').trim(),
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
    };
    const PER = 100;
    const pages = (path: string, strict: boolean) =>
      paginate<Record<string, unknown>, number>(1, async (page) => {
        const res = await fetch(`${base}${path}?per_page=${PER}&page=${page}`, { headers, cache: 'no-store' });
        if (strict) {
          if (res.status === 401 || res.status === 403)
            throw new Error('UKG Pro rejected the credentials (check the Customer API Key and service account).');
          if (res.status === 404)
            throw new Error('UKG Pro endpoint not found — double-check the Service URL for your data center.');
          if (!res.ok) throw new Error(`UKG Pro API ${res.status}`);
        } else if (!res.ok) {
          return { items: [] };
        }
        const rows = arrayOf(await res.json().catch(() => null), ['employeeDetails', 'data', 'results']);
        return { items: rows, next: nextIfFull(rows.length, PER, page + 1) };
      });
    const demo = await pages('/personnel/v1/employee-demographic-details', true);
    // Employment details carry the supervisor; best-effort (older service
    // accounts may lack the permission — we still import names + departments).
    const empl = await pages('/personnel/v1/employment-details', false).catch(() => ({ items: [], truncated: false }));
    const byEmp = new Map<string, Record<string, unknown>>();
    for (const r of empl.items) {
      const id = pick(r, ['employeeID', 'employeeId']);
      if (id) byEmp.set(id.toLowerCase(), r);
    }
    const people = demo.items
      .map((e) => {
        const id = pick(e, ['employeeID', 'employeeId', 'EmployeeID']);
        return mapUkg({ ...(byEmp.get(id.toLowerCase()) || {}), ...e });
      })
      .filter(isPerson);
    return { people, label: 'UKG Pro', truncated: demo.truncated };
  },
};

/* ------------------------------------------------------------------ */
/* OAuth providers                                                     */
/* ------------------------------------------------------------------ */

interface OAuthProvider {
  kind: 'oauth';
  authProviderName: string;
  configured(): boolean;
  clientId(): string;
  clientSecret(): string;
  redirectUri(): string;
  authorizeUrl(): string;
  tokenUrl(): string;
  scope(): string;
  /** Extra authorize params (Google needs access_type/prompt). */
  authorizeExtra?(): Record<string, string>;
  /** Fetch the whole directory with a valid access token. */
  fetch(accessToken: string): Promise<Fetched>;
  /** Cheap display label right after connect (no full directory read). */
  describe?(accessToken: string): Promise<string>;
}

async function gustoCompany(accessToken: string): Promise<{ id?: string; name?: string }> {
  const h = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  const meRes = await fetch(`${GUSTO.apiBase}/v1/me`, { headers: h, cache: 'no-store' });
  if (!meRes.ok) throw new Error(`Gusto /me ${meRes.status}`);
  const me = (await meRes.json().catch(() => null)) as {
    roles?: { payroll_admin?: { companies?: { uuid?: string; id?: number; name?: string }[] } };
  } | null;
  const company = me?.roles?.payroll_admin?.companies?.[0];
  return { id: company?.uuid || (company?.id != null ? String(company.id) : undefined), name: company?.name };
}

/**
 * Gusto — GET /v1/companies/{id}/employees, page / per paging (per ≤ 100).
 * Fields used: uuid, first_name, last_name, work_email/email, department,
 * manager_uuid, jobs[] (primary job title). Gusto has no department-head
 * field, so heads are derived from manager_uuid.
 */
const gusto: OAuthProvider = {
  kind: 'oauth',
  authProviderName: 'Gusto',
  configured: () => GUSTO.configured,
  clientId: () => GUSTO.clientId,
  clientSecret: () => GUSTO.clientSecret,
  redirectUri: () => GUSTO.redirectUri,
  authorizeUrl: () => GUSTO.authorizeUrl || `${GUSTO.apiBase}/oauth/authorize`,
  tokenUrl: () => GUSTO.tokenUrl || `${GUSTO.apiBase}/oauth/token`,
  scope: () => '',
  async describe(accessToken) {
    return (await gustoCompany(accessToken)).name || 'Gusto';
  },
  async fetch(accessToken) {
    const h = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    const company = await gustoCompany(accessToken);
    if (!company.id) return { people: [], label: 'Gusto' };
    const PER = 100;
    const { items, truncated } = await paginate<Record<string, unknown>, number>(1, async (page) => {
      const res = await fetch(`${GUSTO.apiBase}/v1/companies/${encodeURIComponent(company.id!)}/employees?page=${page}&per=${PER}`, {
        headers: h,
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Gusto employees ${res.status}`);
      const rows = arrayOf(await res.json().catch(() => null), []);
      return { items: rows, next: nextIfFull(rows.length, PER, page + 1) };
    });
    const people = items.map(mapGusto).filter(isPerson);
    return { people, label: company.name || 'Gusto', truncated };
  },
};

/**
 * Google Workspace Admin SDK Directory — users.list, nextPageToken paging
 * (maxResults ≤ 500). Fields used: id, primaryEmail, name, organizations[]
 * (primary → title + department), relations[] where type = "manager" (value is
 * the manager's email), externalIds[] type = "organization" (employee id).
 */
const google: OAuthProvider = {
  kind: 'oauth',
  authProviderName: 'Google',
  configured: () => GOOGLE_WS.configured,
  clientId: () => GOOGLE_WS.clientId,
  clientSecret: () => GOOGLE_WS.clientSecret,
  redirectUri: () => GOOGLE_WS.redirectUri,
  authorizeUrl: () => GOOGLE_WS.authorizeUrl,
  tokenUrl: () => GOOGLE_WS.tokenUrl,
  scope: () => GOOGLE_WS.scope,
  authorizeExtra: () => ({ access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' }),
  async describe() {
    return 'Google Workspace';
  },
  async fetch(accessToken) {
    const { items, truncated } = await paginate<GoogleUser, string>('', async (pageToken) => {
      const u = new URL('https://admin.googleapis.com/admin/directory/v1/users');
      u.searchParams.set('customer', 'my_customer');
      u.searchParams.set('maxResults', '500');
      u.searchParams.set('orderBy', 'email');
      if (pageToken) u.searchParams.set('pageToken', pageToken);
      const res = await fetch(u.toString(), {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) throw new Error('Google rejected the request (the account must be a Workspace admin).');
      if (!res.ok) throw new Error(`Google Directory ${res.status}`);
      const data = (await res.json().catch(() => null)) as { users?: GoogleUser[]; nextPageToken?: string } | null;
      return { items: data?.users ?? [], next: data?.nextPageToken || null };
    });
    const people = items.map(mapGoogle).filter(isPerson);
    return { people, label: 'Google Workspace', truncated };
  },
};

/* ------------------------------------------------------------------ */
/* Registry                                                            */
/* ------------------------------------------------------------------ */

export const ROSTER_PROVIDERS: Record<string, ApiKeyProvider | OAuthProvider> = {
  rippling,
  okta,
  workday,
  ukg,
  gusto,
  google,
};

export function getRosterProvider(id: string): ApiKeyProvider | OAuthProvider | null {
  return ROSTER_PROVIDERS[id] || null;
}

/* ------------------------------------------------------------------ */
/* Shared operations                                                   */
/* ------------------------------------------------------------------ */

export async function rosterStatus(providerId: string, companyId: string) {
  const provider = getRosterProvider(providerId);
  if (!provider) return { error: 'Unknown provider.' };
  const conn = await getConnection(companyId, providerId as IntegrationProvider);
  return {
    kind: provider.kind,
    connected: conn?.status === 'connected',
    label: conn?.companyName || null,
    serverConfigured: provider.kind === 'oauth' ? provider.configured() : true,
    authProviderName: provider.kind === 'oauth' ? provider.authProviderName : undefined,
    fields: provider.kind === 'apikey' ? provider.fields : undefined,
    help: provider.kind === 'apikey' ? provider.help : undefined,
  };
}

/** API-key connect: validate creds against the live directory, then store. */
export async function rosterConnectApiKey(
  providerId: string,
  companyId: string,
  creds: Record<string, string>
): Promise<{ ok: boolean; error?: string; count?: number; label?: string }> {
  const provider = getRosterProvider(providerId);
  if (!provider || provider.kind !== 'apikey') return { ok: false, error: 'Not an API-key provider.' };
  for (const f of provider.fields) {
    if (!creds[f.key]?.trim()) return { ok: false, error: `${f.label} is required.` };
  }
  try {
    const { people, label } = await provider.fetch(creds);
    const existing = await getConnection(companyId, providerId as IntegrationProvider);
    const conn: IntegrationConnection = {
      companyId,
      provider: providerId as IntegrationProvider,
      accessToken: '',
      refreshToken: '',
      accessExpiresAt: 0,
      companyName: label,
      config: creds,
      status: 'connected',
      connectedAt: existing?.connectedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await putConnection(conn);
    return { ok: true, count: people.length, label };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Fetch + normalize the whole directory for a connected provider: people (with
 * manager linked) and departments (with head + where it came from).
 */
export async function rosterDirectory(providerId: string, companyId: string): Promise<DirectoryResult> {
  const provider = getRosterProvider(providerId);
  if (!provider) throw new Error('Unknown provider.');
  const conn = await getConnection(companyId, providerId as IntegrationProvider);
  if (!conn || conn.status !== 'connected') throw new Error(`${providerId} is not connected for this company.`);
  const fetched =
    provider.kind === 'apikey'
      ? await provider.fetch(conn.config || {})
      : await provider.fetch(await getValidOAuthToken(providerId, companyId));
  return buildDirectory(fetched.people, fetched.truncated);
}

export async function rosterDisconnect(providerId: string, companyId: string): Promise<void> {
  await deleteConnection(companyId, providerId as IntegrationProvider);
}

/* ------------------------------------------------------------------ */
/* OAuth helpers (Gusto, Google)                                       */
/* ------------------------------------------------------------------ */

export function rosterAuthorizeUrl(providerId: string, companyId: string): string | null {
  const provider = getRosterProvider(providerId);
  if (!provider || provider.kind !== 'oauth') return null;
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: provider.clientId(),
    redirect_uri: provider.redirectUri(),
    state: signState(companyId, providerId),
    ...(provider.scope() ? { scope: provider.scope() } : {}),
    ...(provider.authorizeExtra?.() || {}),
  });
  return `${provider.authorizeUrl()}?${params.toString()}`;
}

interface TokenResp {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

async function exchangeOAuth(provider: OAuthProvider, body: Record<string, string>): Promise<TokenResp> {
  const res = await fetch(provider.tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: provider.clientId(),
      client_secret: provider.clientSecret(),
      ...body,
    }).toString(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`token exchange failed (${res.status}): ${text.slice(0, 200)}`);
  return JSON.parse(text) as TokenResp;
}

export async function rosterHandleCallback(
  providerId: string,
  code: string,
  state: string
): Promise<{ ok: boolean; companyId?: string; label?: string; error?: string }> {
  const provider = getRosterProvider(providerId);
  if (!provider || provider.kind !== 'oauth') return { ok: false, error: 'Not an OAuth provider.' };
  const companyId = verifyState(state, providerId);
  if (!companyId) return { ok: false, error: 'invalid_state' };
  try {
    const tok = await exchangeOAuth(provider, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: provider.redirectUri(),
    });
    const now = Date.now();
    let label = provider.authProviderName;
    try {
      label = (provider.describe ? await provider.describe(tok.access_token) : '') || label;
    } catch {
      /* non-fatal; store anyway */
    }
    const existing = await getConnection(companyId, providerId as IntegrationProvider);
    await putConnection({
      companyId,
      provider: providerId as IntegrationProvider,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || existing?.refreshToken || '',
      accessExpiresAt: now + (tok.expires_in || 3600) * 1000,
      companyName: label,
      status: 'connected',
      connectedAt: existing?.connectedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, companyId, label };
  } catch (err) {
    return { ok: false, companyId, error: (err as Error).message };
  }
}

async function getValidOAuthToken(providerId: string, companyId: string): Promise<string> {
  const provider = getRosterProvider(providerId);
  if (!provider || provider.kind !== 'oauth') throw new Error('Not an OAuth provider.');
  const conn = await getConnection(companyId, providerId as IntegrationProvider);
  if (!conn || conn.status !== 'connected') throw new Error('Not connected.');
  if (Date.now() < conn.accessExpiresAt - REFRESH_SKEW_MS) return conn.accessToken;
  if (!conn.refreshToken) return conn.accessToken; // no refresh available; try as-is
  const tok = await exchangeOAuth(provider, { grant_type: 'refresh_token', refresh_token: conn.refreshToken });
  const updated = await patchConnection(companyId, providerId as IntegrationProvider, {
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || conn.refreshToken,
    accessExpiresAt: Date.now() + (tok.expires_in || 3600) * 1000,
  });
  return updated?.accessToken || tok.access_token;
}
