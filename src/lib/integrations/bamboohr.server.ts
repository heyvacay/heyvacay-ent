import 'server-only';

/**
 * BambooHR integration — per-company API key + subdomain, reads the employee
 * directory so an admin can import their roster into HeyVacay.
 *
 * Unlike QuickBooks/Xero there's no shared app: each company pastes its own
 * BambooHR API key (every BambooHR account issues its own), so the key lives in
 * the per-company connection (DynamoDB), not in server secrets. Auth is HTTP
 * Basic with the API key as the username and any password.
 *
 * Manager / department-head data: the public `/employees/directory` endpoint
 * only carries the supervisor's display NAME. So we read a custom report
 * (`POST /reports/custom`) with id, workEmail, jobTitle, department,
 * supervisorEId (the supervisor's employee id) and supervisorEmail, and fall
 * back to the directory when the key can't run reports. Both endpoints return
 * the whole company in one response (BambooHR doesn't page them); the shared
 * DIRECTORY_CAP still applies.
 */

import {
  getConnection,
  putConnection,
  deleteConnection,
  type IntegrationConnection,
} from './tokenStore.server';
import { DIRECTORY_CAP, buildDirectory, pick, type DirectoryResult, type NormPerson } from './directory';
import { isPerson, mapBamboo } from './directoryMappers';

const PROVIDER = 'bamboohr' as const;

function authHeader(apiKey: string): string {
  return `Basic ${Buffer.from(`${apiKey}:x`).toString('base64')}`;
}

function base(subdomain: string): string {
  return `https://api.bamboohr.com/api/gateway.php/${encodeURIComponent(subdomain)}/v1`;
}

export interface BambooEmployee {
  id: string;
  employeeNumber?: string;
  firstName?: string;
  lastName?: string;
  displayName?: string;
  workEmail?: string;
  jobTitle?: string;
  department?: string;
  /** Supervisor display name ("Last, First" or "First Last"). */
  supervisor?: string;
  /** Supervisor's BambooHR employee id. */
  supervisorEId?: string;
  supervisorEmail?: string;
  status?: string;
}

/** Fields requested from the custom report. */
const REPORT_FIELDS = [
  'id',
  'employeeNumber',
  'firstName',
  'lastName',
  'displayName',
  'workEmail',
  'jobTitle',
  'department',
  'supervisor',
  'supervisorEId',
  'supervisorEmail',
  'status',
];

/** Fetch the company directory. Throws with a friendly message on auth failure. */
export async function fetchDirectory(
  subdomain: string,
  apiKey: string
): Promise<BambooEmployee[]> {
  const res = await fetch(`${base(subdomain)}/employees/directory`, {
    headers: { Authorization: authHeader(apiKey), Accept: 'application/json' },
    cache: 'no-store',
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error('BambooHR rejected the API key (check the key and subdomain).');
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`BambooHR directory failed (${res.status}): ${t.slice(0, 200)}`);
  }
  const data = (await res.json().catch(() => null)) as { employees?: BambooEmployee[] } | null;
  return Array.isArray(data?.employees) ? data!.employees! : [];
}

/** Custom report with supervisor ids/emails; null when the key can't run reports. */
async function fetchReport(subdomain: string, apiKey: string): Promise<BambooEmployee[] | null> {
  try {
    const res = await fetch(`${base(subdomain)}/reports/custom?format=JSON&onlyCurrent=true`, {
      method: 'POST',
      headers: { Authorization: authHeader(apiKey), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HeyVacay directory', fields: REPORT_FIELDS }),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { employees?: Record<string, unknown>[] } | null;
    if (!Array.isArray(data?.employees)) return null;
    return data!.employees!.map((e) => ({
      id: pick(e, ['id']),
      employeeNumber: pick(e, ['employeeNumber']),
      firstName: pick(e, ['firstName']),
      lastName: pick(e, ['lastName']),
      displayName: pick(e, ['displayName']),
      workEmail: pick(e, ['workEmail']),
      jobTitle: pick(e, ['jobTitle']),
      department: pick(e, ['department']),
      supervisor: pick(e, ['supervisor']),
      supervisorEId: pick(e, ['supervisorEId']),
      supervisorEmail: pick(e, ['supervisorEmail']),
      status: pick(e, ['status']),
    }));
  } catch {
    return null;
  }
}

export function normalizeBamboo(employees: BambooEmployee[]): NormPerson[] {
  return employees
    .slice(0, DIRECTORY_CAP)
    .map((e) => mapBamboo(e as unknown as Record<string, unknown>))
    .filter(isPerson);
}

/** Validate creds by hitting the directory, then persist the connection. */
export async function connect(
  companyId: string,
  subdomain: string,
  apiKey: string
): Promise<{ count: number }> {
  const employees = await fetchDirectory(subdomain, apiKey);
  const existing = await getConnection(companyId, PROVIDER);
  const conn: IntegrationConnection = {
    companyId,
    provider: PROVIDER,
    accessToken: apiKey, // API key stored as the connection credential (encrypted at rest)
    refreshToken: '',
    accessExpiresAt: 0,
    companyName: subdomain,
    config: { subdomain },
    status: 'connected',
    connectedAt: existing?.connectedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await putConnection(conn);
  return { count: employees.length };
}

async function creds(companyId: string): Promise<{ subdomain: string; apiKey: string }> {
  const conn = await getConnection(companyId, PROVIDER);
  if (!conn || conn.status !== 'connected' || !conn.config?.subdomain || !conn.accessToken) {
    throw new Error('BambooHR is not connected for this company.');
  }
  return { subdomain: conn.config.subdomain, apiKey: conn.accessToken };
}

export async function getDirectory(companyId: string): Promise<BambooEmployee[]> {
  const { subdomain, apiKey } = await creds(companyId);
  return (await fetchReport(subdomain, apiKey)) ?? (await fetchDirectory(subdomain, apiKey));
}

/** People (supervisor linked) + departments with heads (derived from supervisors). */
export async function getDirectoryResult(companyId: string): Promise<DirectoryResult> {
  const employees = await getDirectory(companyId);
  return buildDirectory(normalizeBamboo(employees), employees.length > DIRECTORY_CAP);
}

export async function disconnect(companyId: string): Promise<void> {
  await deleteConnection(companyId, PROVIDER);
}
