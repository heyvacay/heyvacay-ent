import 'server-only';

/**
 * Xero integration — real OAuth2 + Accounting API (same shape as QuickBooks).
 *
 *   1. buildAuthorizeUrl(companyId)  -> Xero consent screen (signed state)
 *   2. exchangeCode(companyId, code) -> tokens + tenant (organisation), persisted
 *   3. getValidAccessToken(companyId) -> fresh bearer, auto-refreshing
 *   4. listAccounts(companyId) -> chart of accounts (expense codes + bank accounts)
 *   5. createSpend(companyId, {...}) -> posts an expense as a SPEND bank transaction
 *
 * Note on identifiers: Xero line items reference an account by its CODE, while a
 * bank account is referenced by its AccountID (GUID). So listAccounts returns
 * expense options keyed by Code and payment options keyed by AccountID, and the
 * mapping stores exactly what each call needs.
 */

import { XERO } from '@/lib/config.server';
import { signState, verifyState } from './oauthState.server';
import {
  getConnection,
  putConnection,
  patchConnection,
  type IntegrationConnection,
} from './tokenStore.server';
import { compactKey } from './ledgerCore';

const PROVIDER = 'xero' as const;
const REFRESH_SKEW_MS = 5 * 60 * 1000;

export { verifyState };

/** Consent URL; `nonce` binds the state to the admin's browser (cookie set by the connect route). */
export function buildAuthorizeUrl(companyId: string, nonce?: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: XERO.clientId,
    redirect_uri: XERO.redirectUri,
    scope: XERO.scope,
    state: signState(companyId, PROVIDER, nonce),
  });
  return `${XERO.authorizeUrl}?${params.toString()}`;
}

function basicAuth(): string {
  return `Basic ${Buffer.from(`${XERO.clientId}:${XERO.clientSecret}`).toString('base64')}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function requestToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(XERO.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Xero token request failed (${res.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text) as TokenResponse;
}

interface XeroTenant {
  tenantId: string;
  tenantName?: string;
  tenantType?: string;
}

async function fetchTenants(accessToken: string): Promise<XeroTenant[]> {
  const res = await fetch(`${XERO.apiBase}/connections`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => null)) as XeroTenant[] | null;
  return Array.isArray(data) ? data : [];
}

/** Organisation tenants only (Xero also grants PRACTICEMANAGER etc.). */
function orgTenants(all: XeroTenant[]): XeroTenant[] {
  return all.filter((t) => t.tenantId && (!t.tenantType || t.tenantType === 'ORGANISATION'));
}

/**
 * Exchange the code, then decide which organisation's books to use:
 *  - exactly one organisation granted → use it;
 *  - several → DON'T guess (taking the first is how a company ended up posting
 *    into another company's books). Store the choices with status
 *    'pending_tenant'; the admin picks one explicitly (selectTenant).
 */
export async function exchangeCode(companyId: string, code: string): Promise<IntegrationConnection> {
  const tok = await requestToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: XERO.redirectUri,
  });
  const now = Date.now();
  const tenants = orgTenants(await fetchTenants(tok.access_token));
  const existing = await getConnection(companyId, PROVIDER);
  const only = tenants.length === 1 ? tenants[0] : undefined;
  const sameOrg = !!only && only.tenantId === existing?.tenantId;
  const conn: IntegrationConnection = {
    companyId,
    provider: PROVIDER,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token,
    accessExpiresAt: now + tok.expires_in * 1000,
    tenantId: only?.tenantId,
    companyName: only?.tenantName,
    tenantChoices:
      tenants.length > 1 ? tenants.map((t) => ({ tenantId: t.tenantId, tenantName: t.tenantName })) : undefined,
    // A mapping belongs to one organisation's chart of accounts — keep it only
    // when we're reconnecting the same organisation.
    accountMap: sameOrg ? existing?.accountMap : undefined,
    paymentAccountId: sameOrg ? existing?.paymentAccountId : undefined,
    status: only ? 'connected' : tenants.length > 1 ? 'pending_tenant' : 'error',
    connectedAt: existing?.connectedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await putConnection(conn);
  return conn;
}

/**
 * The admin's explicit organisation choice after a multi-org consent. The id is
 * re-checked against Xero's live /connections for these tokens (never trusted
 * from the browser alone), then stored and used on every API call.
 */
export async function selectTenant(companyId: string, tenantId: string): Promise<IntegrationConnection> {
  const conn = await getConnection(companyId, PROVIDER);
  if (!conn || (conn.status !== 'pending_tenant' && conn.status !== 'connected')) {
    throw new Error('Xero is not connected for this company.');
  }
  const fresh = await freshTokens(conn);
  const granted = orgTenants(await fetchTenants(fresh.accessToken));
  const pick = granted.find((t) => t.tenantId === tenantId);
  if (!pick) throw new Error('That organisation is not part of this Xero connection — reconnect and grant it.');
  const changed = conn.tenantId !== pick.tenantId;
  const updated: IntegrationConnection = {
    ...fresh,
    tenantId: pick.tenantId,
    companyName: pick.tenantName,
    tenantChoices: undefined,
    accountMap: changed ? undefined : fresh.accountMap,
    paymentAccountId: changed ? undefined : fresh.paymentAccountId,
    status: 'connected',
  };
  await putConnection(updated);
  return updated;
}

/** Refresh the tokens if they're near expiry (independent of tenant choice). */
async function freshTokens(conn: IntegrationConnection): Promise<IntegrationConnection> {
  if (Date.now() < conn.accessExpiresAt - REFRESH_SKEW_MS) return conn;
  return refreshTokens(conn);
}

async function refreshTokens(conn: IntegrationConnection): Promise<IntegrationConnection> {
  const tok = await requestToken({ grant_type: 'refresh_token', refresh_token: conn.refreshToken });
  const now = Date.now();
  const updated = await patchConnection(conn.companyId, PROVIDER, {
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || conn.refreshToken,
    accessExpiresAt: now + tok.expires_in * 1000,
    // Still awaiting an organisation choice → stay pending.
    status: conn.status === 'pending_tenant' ? 'pending_tenant' : 'connected',
  });
  return updated ?? conn;
}

export async function getValidAccessToken(
  companyId: string
): Promise<{ accessToken: string; tenantId: string }> {
  const conn = await getConnection(companyId, PROVIDER);
  if (conn?.status === 'pending_tenant') {
    throw new Error('Choose which Xero organisation to use before syncing.');
  }
  if (!conn || conn.status === 'revoked' || !conn.tenantId) {
    throw new Error('Xero is not connected for this company.');
  }
  if (Date.now() < conn.accessExpiresAt - REFRESH_SKEW_MS) {
    return { accessToken: conn.accessToken, tenantId: conn.tenantId };
  }
  try {
    const refreshed = await refreshTokens(conn);
    return { accessToken: refreshed.accessToken, tenantId: refreshed.tenantId || conn.tenantId };
  } catch (err) {
    await patchConnection(companyId, PROVIDER, { status: 'error' });
    throw new Error(`Xero session expired and could not be refreshed — reconnect required. (${(err as Error).message})`);
  }
}

async function xeroFetch(
  companyId: string,
  path: string,
  init?: RequestInit
): Promise<unknown> {
  const { accessToken, tenantId } = await getValidAccessToken(companyId);
  const res = await fetch(`${XERO.apiBase}/api.xro/2.0/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Xero-Tenant-Id': tenantId,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Xero API ${res.status} on ${path}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

export interface XeroAccount {
  AccountID: string;
  Code?: string;
  Name: string;
  Type: string; // BANK, EXPENSE, OVERHEADS, …
  Class?: string; // ASSET, EXPENSE, LIABILITY, …
  BankAccountNumber?: string;
}

/** Expense accounts (keyed by Code) + bank/payment accounts (keyed by AccountID). */
export async function listAccounts(companyId: string): Promise<{
  expense: Array<{ id: string; name: string; type: string; subType?: string }>;
  payment: Array<{ id: string; name: string; type: string }>;
}> {
  const data = (await xeroFetch(companyId, 'Accounts')) as { Accounts?: XeroAccount[] };
  const accounts = data?.Accounts ?? [];
  const expense = accounts
    .filter((a) => (a.Class === 'EXPENSE' || ['EXPENSE', 'OVERHEADS', 'DIRECTCOSTS'].includes(a.Type)) && a.Code)
    .map((a) => ({ id: a.Code as string, name: a.Name, type: a.Type, subType: a.Type }));
  const payment = accounts
    .filter((a) => a.Type === 'BANK')
    .map((a) => ({ id: a.AccountID, name: a.Name, type: 'Bank' }));
  return { expense, payment };
}

export function referenceFor(expenseId: string): string {
  return `HV-${expenseId}`;
}

function viewUrlFor(id: string): string {
  return `https://go.xero.com/Bank/ViewTransaction.aspx?bankTransactionID=${id}`;
}

async function findByReference(
  companyId: string,
  reference: string
): Promise<{ id: string } | null> {
  // Ignore spends already DELETED (a rejected-then-re-approved expense must post again).
  const where = encodeURIComponent(`Reference=="${reference.replace(/"/g, '')}" AND Status!="DELETED"`);
  const data = (await xeroFetch(companyId, `BankTransactions?where=${where}`)) as {
    BankTransactions?: Array<{ BankTransactionID: string }>;
  };
  const hit = data?.BankTransactions?.[0];
  return hit ? { id: hit.BankTransactionID } : null;
}

export interface CreateSpendInput {
  expenseId: string;
  /** Expense account CODE (from listAccounts expense option id). */
  expenseAccountCode: string;
  /** Bank account AccountID (from listAccounts payment option id). */
  paymentAccountId: string;
  amount: number;
  txnDate: string; // YYYY-MM-DD
  merchant: string;
  description?: string;
  /** Stable idempotency key (hv-<companyId>-<expenseId>) — sent as Xero's
   *  `Idempotency-Key` header so a retried POST can't create a second spend. */
  idempotencyKey?: string;
}

export interface CreateSpendResult {
  id: string;
  reference: string;
  viewUrl: string;
  verified: boolean;
  verifyNote?: string;
  duplicate?: boolean;
}

/** Post an approved expense to Xero as a SPEND bank transaction (idempotent + verified). */
export async function createSpend(
  companyId: string,
  input: CreateSpendInput
): Promise<CreateSpendResult> {
  const reference = referenceFor(input.expenseId);
  const amount = Number(input.amount.toFixed(2));

  const existing = await findByReference(companyId, reference);
  if (existing) {
    return { id: existing.id, reference, viewUrl: viewUrlFor(existing.id), verified: true, duplicate: true };
  }

  const body = {
    Type: 'SPEND',
    Reference: reference,
    Date: input.txnDate,
    LineAmountTypes: 'NoTax',
    BankAccount: { AccountID: input.paymentAccountId },
    LineItems: [
      {
        Description: `${input.merchant}${input.description ? ` — ${input.description}` : ''}`.slice(0, 4000),
        Quantity: 1,
        UnitAmount: amount,
        AccountCode: input.expenseAccountCode,
      },
    ],
  };
  const data = (await xeroFetch(companyId, 'BankTransactions', {
    method: 'POST',
    body: JSON.stringify(body),
    ...(input.idempotencyKey ? { headers: { 'Idempotency-Key': compactKey(input.idempotencyKey, 128) } } : {}),
  })) as {
    BankTransactions?: Array<{
      BankTransactionID: string;
      Total?: number;
      LineItems?: Array<{ AccountCode?: string }>;
    }>;
  };
  const tx = data?.BankTransactions?.[0];
  const id = tx?.BankTransactionID || '';

  const issues: string[] = [];
  if (typeof tx?.Total === 'number' && Math.abs(tx.Total - amount) > 0.005) {
    issues.push(`amount posted as ${tx.Total}, expected ${amount}`);
  }
  const postedCode = tx?.LineItems?.[0]?.AccountCode;
  if (postedCode && postedCode !== input.expenseAccountCode) {
    issues.push('posted to a different account than mapped');
  }

  return {
    id,
    reference,
    viewUrl: viewUrlFor(id),
    verified: issues.length === 0,
    verifyNote: issues.length ? issues.join('; ') : undefined,
  };
}

export interface DeleteSpendResult {
  removed: boolean;
  id?: string;
  reference: string;
  notFound?: boolean;
}

/**
 * Remove an expense from Xero — used when a posted expense is later rejected.
 * Finds the SPEND bank transaction by its HeyVacay Reference and marks it
 * DELETED. Idempotent: a no-op when nothing matches.
 */
export async function deleteSpend(
  companyId: string,
  expenseId: string
): Promise<DeleteSpendResult> {
  const reference = referenceFor(expenseId);
  const existing = await findByReference(companyId, reference);
  if (!existing) {
    return { removed: false, notFound: true, reference };
  }
  await xeroFetch(companyId, 'BankTransactions', {
    method: 'POST',
    body: JSON.stringify({
      BankTransactions: [{ BankTransactionID: existing.id, Status: 'DELETED' }],
    }),
  });
  return { removed: true, id: existing.id, reference };
}
