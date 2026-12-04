import { DEMO_COMPANY_ID } from './tenantGuard';

/**
 * The company the browser is currently acting for (the active-account pointer
 * the store reads), sent to the server as `x-hv-company-id` on routes whose
 * body is a supplier payload (booking proxy, rides, dining, email). The server
 * checks it against the signed-in session (cross-company → 403); it is a
 * scoping hint, never a credential. Safe to import anywhere (returns '' off
 * the browser).
 */
export function activeCompanyId(): string {
  try {
    if (typeof window === 'undefined') return '';
    const raw = localStorage.getItem('hv_ent_active_account');
    const id = raw ? (JSON.parse(raw) as { id?: unknown })?.id : '';
    // No active-account pointer = the store is on the demo workspace.
    return typeof id === 'string' && id ? id : DEMO_COMPANY_ID;
  } catch {
    return '';
  }
}

export function companyHeaders(): Record<string, string> {
  const id = activeCompanyId();
  return id ? { 'x-hv-company-id': id } : {};
}
