import 'server-only';

/**
 * Sensitive workspace fields — kept OUT of the workspace blob that every
 * employee's browser downloads.
 *
 * The workspace is synced whole between the browser and /api/workspace, so
 * anything inside it reaches every member of the company. Three things must not:
 *   • the Net-30 owner/guarantor SSN  → stored only in `secret#kyc`; the
 *     workspace carries a masked "•••-••-1234" (last 4) for everyone;
 *   • the company Tax ID / EIN (and the drawn signature) → only returned to
 *     admins / HeyVacay staff, preserved server-side for everyone else;
 *   • the Stripe customer + payment-method ids of the company card → stored
 *     only in `secret#card`; the workspace keeps brand/last4/expiry for display,
 *     and the charge / setup routes read the ids server-side.
 *
 * Secret rows live in the company partition under the `secret#` prefix, which
 * saveWorkspace() never manages (so a workspace push can't delete them) and
 * loadWorkspace() never returns.
 */

import { loadCollectionItem, putCollectionItem } from '@/lib/workspaceStore.server';
import type { AppState, Billing, User } from '@/lib/types';
import type { Actor } from '@/lib/auth/tenant.server';
import { actorIsPrivileged } from '@/lib/auth/tenant.server';

const SECRET = 'secret';

export interface KycSecret {
  ssn?: string;
  taxId?: string;
  updatedAt: string;
}
export interface CardSecret {
  customerId?: string;
  paymentMethodId?: string;
  updatedAt: string;
}

export const loadKycSecret = (companyId: string) =>
  loadCollectionItem<KycSecret>(companyId, SECRET, 'kyc');
export const loadCardSecret = (companyId: string) =>
  loadCollectionItem<CardSecret>(companyId, SECRET, 'card');

export async function saveKycSecret(companyId: string, patch: Partial<KycSecret>): Promise<void> {
  const prev = (await loadKycSecret(companyId)) ?? { updatedAt: '' };
  await putCollectionItem(companyId, SECRET, 'kyc', { ...prev, ...patch, updatedAt: new Date().toISOString() });
}
export async function saveCardSecret(companyId: string, patch: Partial<CardSecret>): Promise<void> {
  const prev = (await loadCardSecret(companyId)) ?? { updatedAt: '' };
  await putCollectionItem(companyId, SECRET, 'card', { ...prev, ...patch, updatedAt: new Date().toISOString() });
}

const digits = (s: string | undefined | null) => String(s ?? '').replace(/\D/g, '');

/** "•••-••-1234" — the only form an SSN ever leaves the server in. */
export function maskSsn(ssn: string | undefined | null): string {
  const d = digits(ssn);
  return d.length >= 4 ? `•••-••-${d.slice(-4)}` : '';
}
const isFullSsn = (s: string | undefined | null) => digits(s).length === 9 && !String(s).includes('•');

/* ------------------------------------------------------------------ */
/* Outbound: what a caller may see                                     */
/* ------------------------------------------------------------------ */

/** Strip secrets from a workspace before it is returned to `actor`. */
export function redactWorkspace(state: AppState, actor: Actor): AppState {
  const billing = state.billing;
  if (!billing) return state;
  const next: Billing = { ...billing };
  if (next.companyCard) {
    next.companyCard = { ...next.companyCard, customerId: '', paymentMethodId: '' };
  }
  if (next.netKyc?.fields) {
    const f = { ...next.netKyc.fields, ssn: maskSsn(next.netKyc.fields.ssn) };
    if (!actorIsPrivileged(actor)) {
      f.taxId = '';
      delete f.signatureImage;
    }
    next.netKyc = { ...next.netKyc, fields: f };
  }
  return { ...state, billing: next };
}

/* ------------------------------------------------------------------ */
/* Inbound: what a push may change                                     */
/* ------------------------------------------------------------------ */

const PRIVILEGE_FIELDS = ['role', 'superAdmin', 'fullAccess', 'status', 'canSetDepartmentRules'] as const;

/**
 * Prepare a pushed workspace for storage:
 *   1. a non-admin customer can't change billing (incl. KYC) or anyone's
 *      role / admin flags / status — those are restored from the stored copy,
 *      and users they add are plain employees;
 *   2. a full SSN is moved to `secret#kyc` and masked in the workspace;
 *   3. company-card Stripe ids are moved to `secret#card` and blanked;
 *   4. redacted values (blank Tax ID, missing signature) never overwrite the
 *      stored real ones.
 */
export async function sanitizeIncomingWorkspace(
  companyId: string,
  incoming: AppState,
  stored: AppState | null,
  actor: Actor,
): Promise<AppState> {
  const state: AppState = { ...incoming };

  if (actor.kind === 'user' && !actor.admin && stored) {
    state.billing = stored.billing;
    const before = new Map((stored.users ?? []).map((u) => [u.id, u]));
    state.users = (state.users ?? []).map((u) => {
      const prev = before.get(u.id);
      if (!prev) {
        return { ...u, role: 'employee', superAdmin: false, fullAccess: false, canSetDepartmentRules: false } as User;
      }
      const fixed = { ...u } as Record<string, unknown>;
      for (const k of PRIVILEGE_FIELDS) fixed[k] = (prev as unknown as Record<string, unknown>)[k];
      return fixed as unknown as User;
    });
  }

  const billing = state.billing ? { ...state.billing } : undefined;
  const storedBilling = stored?.billing;
  if (billing) {
    // SSN → secret store, masked in the workspace.
    const kyc = billing.netKyc;
    const storedFields = storedBilling?.netKyc?.fields;
    if (kyc?.fields) {
      const f = { ...kyc.fields };
      const secret: Partial<KycSecret> = {};
      if (isFullSsn(f.ssn)) secret.ssn = digits(f.ssn);
      else if (isFullSsn(storedFields?.ssn)) secret.ssn = digits(storedFields!.ssn); // legacy row
      f.ssn = maskSsn(f.ssn) || maskSsn(storedFields?.ssn);
      // A redacted copy (non-admin view) must not wipe the real values.
      if (!f.taxId && storedFields?.taxId) f.taxId = storedFields.taxId;
      if (!f.signatureImage && storedFields?.signatureImage) f.signatureImage = storedFields.signatureImage;
      if (f.taxId) secret.taxId = f.taxId;
      if (secret.ssn) await saveKycSecret(companyId, secret);
      billing.netKyc = { ...kyc, fields: f };
    }

    // Card ids → secret store, blank in the workspace.
    const card = billing.companyCard;
    const storedCard = storedBilling?.companyCard;
    if (card) {
      const customerId = card.customerId || storedCard?.customerId || '';
      const paymentMethodId = card.paymentMethodId || storedCard?.paymentMethodId || '';
      // Migrate legacy ids once; never let a stale browser copy overwrite the
      // card saved through /api/billing/save-card.
      const existing = customerId || paymentMethodId ? await loadCardSecret(companyId) : null;
      if ((customerId || paymentMethodId) && !existing?.paymentMethodId) {
        await saveCardSecret(companyId, {
          ...(customerId ? { customerId } : {}),
          ...(paymentMethodId ? { paymentMethodId } : {}),
        });
      }
      billing.companyCard = { ...card, customerId: '', paymentMethodId: '' };
    }
    state.billing = billing;
  }
  return state;
}
