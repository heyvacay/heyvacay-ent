import 'server-only';

/**
 * Per-company integration connection store.
 *
 * This is the ENTERPRISE app's first real server-side datastore — everything
 * else is per-browser localStorage. OAuth tokens genuinely need to live here:
 * an expense is approved now and posts to QuickBooks later (a different request,
 * possibly a different container), so the access/refresh tokens must persist
 * across requests and restarts, and the access token has to be refreshed on a
 * schedule the browser can't drive.
 *
 * Backing store: a single DynamoDB table, partition key `pk` = `${companyId}#${provider}`.
 * The ENT ECS task role is granted GetItem/PutItem/DeleteItem on just this table.
 * When DynamoDB is unconfigured or unreachable (local dev, build, missing IAM),
 * we fall back to an in-process Map so nothing crashes — tokens simply don't
 * survive a restart in that mode, which is fine for local work.
 *
 * Encryption at rest: the secret fields (accessToken, refreshToken and the
 * `config` bag, which holds pasted API keys / passwords / webhook URLs) are
 * sealed with AES-256-GCM into a single `secrets` attribute before they reach
 * DynamoDB — see tokenCrypto.ts for the key (env INTEGRATION_TOKEN_KEY, with a
 * loudly-logged derived fallback). Legacy plaintext rows are read transparently
 * and re-saved encrypted on first read.
 */

import { INTEGRATIONS_TABLE, AWS_REGION, CONFIGURED_SERVER_SECRET, INTEGRATION_TOKEN_KEY } from '@/lib/config.server';
import { isSealed, keyRingFromEnv, open, seal, type KeyRing, type SealedBlob } from './tokenCrypto';

export type IntegrationProvider =
  | 'quickbooks'
  | 'xero'
  | 'netsuite'
  | 'bamboohr'
  | 'slack'
  | 'teams'
  | 'rippling'
  | 'okta'
  | 'workday'
  | 'ukg'
  | 'gusto'
  | 'google'
  | 'ramp'
  | 'brex'
  | 'expensify';

export interface IntegrationConnection {
  companyId: string;
  provider: IntegrationProvider;
  /** OAuth access token (short-lived; refreshed automatically). Empty for
   *  API-key / webhook providers (BambooHR, Slack). */
  accessToken: string;
  /** OAuth refresh token (long-lived). */
  refreshToken: string;
  /** Epoch ms when the access token expires. */
  accessExpiresAt: number;
  /** Epoch ms when the refresh token expires (QBO ~100 days). */
  refreshExpiresAt?: number;
  /** QuickBooks company (realm) id the tokens are scoped to. */
  realmId?: string;
  /** Xero tenant (organisation) id the tokens are scoped to. */
  tenantId?: string;
  /** Xero: organisations granted by the last consent when more than one was —
   *  the admin must pick one explicitly (status 'pending_tenant' until then). */
  tenantChoices?: { tenantId: string; tenantName?: string }[];
  /** Human-friendly company / organisation name, fetched once for display. */
  companyName?: string;
  /** Category -> accounting Account id (the GL/code each category posts to). */
  accountMap?: Record<string, string>;
  /** The bank/credit-card Account id purchases are paid from. */
  paymentAccountId?: string;
  /** Default Vendor/Contact id used when an expense has no matched vendor. */
  defaultVendorId?: string;
  /** Generic per-provider config bag (e.g. BambooHR subdomain, Slack webhook,
   *  stored API key). Kept flexible so API-key/webhook providers reuse the
   *  same store without new columns. */
  config?: Record<string, string>;
  /** 'pending_tenant': authorized, but the admin still has to choose which
   *  organisation's books to use (Xero multi-org consent). */
  status: 'connected' | 'revoked' | 'error' | 'pending_tenant';
  connectedAt: string;
  updatedAt: string;
}

const pk = (companyId: string, provider: IntegrationProvider) =>
  `${companyId}#${provider}`;

/* ------------------------------------------------------------------ */
/* In-process fallback (local dev / build / no IAM)                    */
/* ------------------------------------------------------------------ */

// Survives hot-reload within a single Node process via globalThis.
const mem: Map<string, IntegrationConnection> = (() => {
  const g = globalThis as unknown as {
    __hvEntIntegrations?: Map<string, IntegrationConnection>;
  };
  if (!g.__hvEntIntegrations) g.__hvEntIntegrations = new Map();
  return g.__hvEntIntegrations;
})();

/* ------------------------------------------------------------------ */
/* DynamoDB document client (lazy — only if the SDK is installed)      */
/* ------------------------------------------------------------------ */

type DocClient = {
  get: (args: unknown) => Promise<{ Item?: Record<string, unknown> }>;
  put: (args: unknown) => Promise<unknown>;
  delete: (args: unknown) => Promise<unknown>;
};

let docClientPromise: Promise<DocClient | null> | null = null;

async function getDocClient(): Promise<DocClient | null> {
  if (!INTEGRATIONS_TABLE) return null;
  if (docClientPromise) return docClientPromise;
  docClientPromise = (async () => {
    try {
      // Dynamic import so the app builds/runs even if the AWS SDK isn't present
      // (e.g. a trimmed local install). Resolved once, cached.
      const [{ DynamoDBClient }, lib] = await Promise.all([
        import('@aws-sdk/client-dynamodb'),
        import('@aws-sdk/lib-dynamodb'),
      ]);
      const base = new DynamoDBClient({ region: AWS_REGION });
      const doc = lib.DynamoDBDocumentClient.from(base, {
        marshallOptions: { removeUndefinedValues: true },
      });
      return {
        get: (args: unknown) =>
          doc.send(new lib.GetCommand(args as never)) as Promise<{
            Item?: Record<string, unknown>;
          }>,
        put: (args: unknown) => doc.send(new lib.PutCommand(args as never)),
        delete: (args: unknown) =>
          doc.send(new lib.DeleteCommand(args as never)),
      };
    } catch (err) {
      console.warn(
        '[integrations] DynamoDB unavailable, using in-memory token store:',
        (err as Error)?.message
      );
      return null;
    }
  })();
  return docClientPromise;
}

/* ------------------------------------------------------------------ */
/* Sealing (AES-256-GCM, see tokenCrypto.ts)                           */
/* ------------------------------------------------------------------ */

let ring: KeyRing | null = null;
const keyRing = () => (ring ??= keyRingFromEnv({ INTEGRATION_TOKEN_KEY, SERVER_SECRET: CONFIGURED_SERVER_SECRET, NODE_ENV: process.env.NODE_ENV }));

interface SecretFields {
  accessToken: string;
  refreshToken: string;
  config?: Record<string, string>;
}

/** Row written to DynamoDB: non-secret fields flat, secrets sealed. */
function toRow(key: string, conn: IntegrationConnection): Record<string, unknown> {
  const { accessToken, refreshToken, config, ...rest } = conn;
  const secrets: SecretFields = { accessToken: accessToken || '', refreshToken: refreshToken || '', config };
  return { pk: key, ...rest, accessToken: '', refreshToken: '', secrets: seal(JSON.stringify(secrets), keyRing()) };
}

/** Decode a stored row; `legacy` = it was plaintext (or sealed with an older key) and should be re-saved. */
function fromRow(item: Record<string, unknown>): { conn: IntegrationConnection; legacy: boolean } {
  const { pk: _pk, secrets, ...rest } = item;
  void _pk;
  const base = rest as unknown as IntegrationConnection;
  if (!isSealed(secrets)) {
    const hasSecret = !!(base.accessToken || base.refreshToken || (base.config && Object.keys(base.config).length));
    return { conn: base, legacy: hasSecret };
  }
  try {
    const s = JSON.parse(open(secrets as SealedBlob, keyRing())) as SecretFields;
    return {
      conn: { ...base, accessToken: s.accessToken || '', refreshToken: s.refreshToken || '', config: s.config },
      legacy: (secrets as SealedBlob).k !== keyRing().current.id,
    };
  } catch (err) {
    console.error('[integrations] could not decrypt stored credentials — reconnect required:', (err as Error)?.message);
    return { conn: { ...base, accessToken: '', refreshToken: '', config: undefined, status: 'error' }, legacy: false };
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export async function getConnection(
  companyId: string,
  provider: IntegrationProvider
): Promise<IntegrationConnection | null> {
  if (!companyId) return null;
  const key = pk(companyId, provider);
  const doc = await getDocClient();
  if (!doc) return mem.get(key) ?? null;
  try {
    const res = await doc.get({
      TableName: INTEGRATIONS_TABLE,
      Key: { pk: key },
    });
    // No row in DDB, but this task may hold a just-written connection in memory
    // (DDB write lagged or the SDK fell back) — prefer that over "disconnected".
    if (!res.Item) return mem.get(key) ?? null;
    // Stored flat; `pk` is the only synthetic field, `secrets` the sealed blob.
    const { conn, legacy } = fromRow(res.Item as Record<string, unknown>);
    if (legacy) {
      // Plaintext row from before encryption — re-save it sealed (best-effort).
      void putConnection(conn).catch(() => {});
    } else {
      mem.set(key, conn);
    }
    return conn;
  } catch (err) {
    console.error('[integrations] getConnection failed:', (err as Error)?.message);
    // Fall back to memory so a transient DDB error doesn't look "disconnected".
    return mem.get(key) ?? null;
  }
}

export async function putConnection(
  conn: IntegrationConnection
): Promise<void> {
  const key = pk(conn.companyId, conn.provider);
  const record: IntegrationConnection = { ...conn, updatedAt: new Date().toISOString() };
  mem.set(key, record);
  const doc = await getDocClient();
  if (!doc) return;
  try {
    await doc.put({
      TableName: INTEGRATIONS_TABLE,
      Item: toRow(key, record),
    });
  } catch (err) {
    console.error('[integrations] putConnection failed:', (err as Error)?.message);
    // Keep the in-memory copy; surface nothing to the caller (best-effort).
  }
}

export async function deleteConnection(
  companyId: string,
  provider: IntegrationProvider
): Promise<void> {
  const key = pk(companyId, provider);
  mem.delete(key);
  const doc = await getDocClient();
  if (!doc) return;
  try {
    await doc.delete({ TableName: INTEGRATIONS_TABLE, Key: { pk: key } });
  } catch (err) {
    console.error('[integrations] deleteConnection failed:', (err as Error)?.message);
  }
}

/** Shallow-merge a patch onto an existing connection and persist it. */
export async function patchConnection(
  companyId: string,
  provider: IntegrationProvider,
  patch: Partial<IntegrationConnection>
): Promise<IntegrationConnection | null> {
  const existing = await getConnection(companyId, provider);
  if (!existing) return null;
  const merged = { ...existing, ...patch };
  await putConnection(merged);
  return merged;
}
