/**
 * At-rest encryption for integration credentials (OAuth access/refresh tokens,
 * pasted API keys / passwords / webhook URLs). AES-256-GCM via node:crypto.
 *
 * Key: env INTEGRATION_TOKEN_KEY — 32 random bytes as base64 or hex, e.g.
 *   openssl rand -base64 32
 * If it's missing we log a loud warning and fall back to a key derived (HKDF-
 * SHA256) from the configured server secret (AUTH_SESSION_SECRET, else
 * ENT_BACKEND_SERVICE_TOKEN — config.server.ts CONFIGURED_SERVER_SECRET; in
 * production with neither, a random per-process key, never a repo value),
 * so tokens are never written in plain text even before the dedicated key is
 * wired. Each ciphertext records which key sealed it ("k" = env | derived), so
 * setting INTEGRATION_TOKEN_KEY later still reads (and re-seals) old records.
 *
 * Kept free of `server-only` so tests can exercise it directly; it is only ever
 * imported from server modules.
 */

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'crypto';

export type KeyId = 'env' | 'derived';

export interface SealedBlob {
  v: 1;
  k: KeyId;
  iv: string; // base64, 12 bytes
  tag: string; // base64, 16 bytes
  ct: string; // base64
}

/** Parse a 32-byte key given as base64 or hex. Returns null when unusable. */
export function parseKey(raw: string | undefined): Buffer | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  try {
    const b = Buffer.from(s, 'base64');
    if (b.length === 32) return b;
  } catch {
    /* fall through */
  }
  return null;
}

/** HKDF a 32-byte key from a server secret (fallback path only). */
export function deriveKey(secret: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('hv-ent-integration-tokens'), Buffer.from('aes-256-gcm v1'), 32)
  );
}

export interface KeyRing {
  /** Key new records are sealed with. */
  current: { id: KeyId; key: Buffer };
  /** Every key we can open records with. */
  byId: Partial<Record<KeyId, Buffer>>;
}

let warned = false;

/** Build the key ring from the environment (memoized by the caller). */
/**
 * Build the key ring. `env.SERVER_SECRET` is the raw configured server secret
 * (config.server.ts CONFIGURED_SERVER_SECRET) — never a repo-visible default.
 * Fallback order for the derived key: SERVER_SECRET → (non-production only) a
 * fixed dev value → (production, nothing configured) a loudly-logged random
 * per-process key, so tokens are never sealed with a key anyone can read in
 * the repo (they then don't survive a restart and need a reconnect).
 */
export function keyRingFromEnv(env: {
  INTEGRATION_TOKEN_KEY?: string;
  SERVER_SECRET?: string;
  NODE_ENV?: string;
}): KeyRing {
  const envKey = parseKey(env.INTEGRATION_TOKEN_KEY);
  if (env.INTEGRATION_TOKEN_KEY && !envKey) {
    console.error('[integrations] INTEGRATION_TOKEN_KEY is set but is not 32 bytes of base64/hex — ignoring it.');
  }
  let derived: Buffer;
  if (env.SERVER_SECRET) {
    derived = deriveKey(env.SERVER_SECRET);
  } else if (env.NODE_ENV !== 'production') {
    derived = deriveKey('hv-ent-integration-token-dev-only');
  } else {
    derived = randomBytes(32);
    if (!envKey) {
      console.error(
        '\n[integrations] 🚨 No INTEGRATION_TOKEN_KEY and no AUTH_SESSION_SECRET / ENT_BACKEND_SERVICE_TOKEN in ' +
          'PRODUCTION — integration tokens are sealed with a random per-process key and will need reconnecting ' +
          'after a restart. Set INTEGRATION_TOKEN_KEY.\n'
      );
    }
  }
  if (!envKey && !warned) {
    warned = true;
    console.warn(
      '\n[integrations] ⚠️  INTEGRATION_TOKEN_KEY is not set. Integration tokens are being encrypted with a key ' +
        'DERIVED from AUTH_SESSION_SECRET / ENT_BACKEND_SERVICE_TOKEN. Set INTEGRATION_TOKEN_KEY ' +
        '(openssl rand -base64 32) in Secrets Manager for a dedicated key — existing records are re-sealed on next read.\n'
    );
  }
  return {
    current: envKey ? { id: 'env', key: envKey } : { id: 'derived', key: derived },
    byId: { ...(envKey ? { env: envKey } : {}), derived },
  };
}

export function seal(plain: string, ring: KeyRing): SealedBlob {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', ring.current.key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { v: 1, k: ring.current.id, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

/** Throws if the blob was sealed with a key we don't hold or was tampered with. */
export function open(blob: SealedBlob, ring: KeyRing): string {
  const key = ring.byId[blob.k];
  if (!key) throw new Error(`No key "${blob.k}" available to decrypt integration secrets.`);
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
  d.setAuthTag(Buffer.from(blob.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(blob.ct, 'base64')), d.final()]).toString('utf8');
}

export function isSealed(v: unknown): v is SealedBlob {
  const b = v as SealedBlob | null;
  return !!b && typeof b === 'object' && b.v === 1 && typeof b.ct === 'string' && typeof b.iv === 'string';
}

/** Short fingerprint of the active key (for diagnostics; never the key). */
export function keyFingerprint(ring: KeyRing): string {
  return `${ring.current.id}:${createHash('sha256').update(ring.current.key).digest('hex').slice(0, 8)}`;
}
