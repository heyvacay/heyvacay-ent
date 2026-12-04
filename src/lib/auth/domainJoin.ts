/**
 * Domain self-join — pure rules shared by the server routes and tests.
 *
 * A company can let anyone with a verified work email at its domain(s) join as
 * an employee (setup.domainSelfJoin). A domain only works for joining once it is
 * PROVEN for that company: claimed by an admin of the company who signed in with
 * an email at that domain, or by HeyVacay staff. One domain belongs to at most
 * one company, and public mailbox domains can never be claimed.
 */

/** Public / consumer mailbox providers — never a company's domain. */
export const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com',
  'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'mail.com',
  'zoho.com', 'yandex.com', 'yandex.ru', 'hey.com', 'fastmail.com', 'tutanota.com', 'qq.com',
  '163.com', 'web.de', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net',
]);

const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "@Acme.com " → "acme.com"; '' when it isn't a plausible domain. */
export function normalizeDomain(raw: string | undefined | null): string {
  const d = String(raw ?? '').trim().toLowerCase().replace(/^@+/, '').replace(/\.$/, '');
  return DOMAIN_RE.test(d) ? d : '';
}

/** The domain part of an email, normalized ('' if none). */
export function emailDomain(email: string | undefined | null): string {
  const e = String(email ?? '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  return at > 0 ? normalizeDomain(e.slice(at + 1)) : '';
}

export const isFreeMailDomain = (domain: string) => FREE_MAIL_DOMAINS.has(normalizeDomain(domain));

/** A domain a company may use for self-join at all (well-formed, not public mail). */
export const isClaimableDomain = (domain: string) => {
  const d = normalizeDomain(domain);
  return !!d && !FREE_MAIL_DOMAINS.has(d);
};

/** Domains the company currently has self-join switched on for. */
export function selfJoinDomains(setup: { domainSelfJoin?: { enabled: boolean; domains: string[] } } | undefined): string[] {
  const sj = setup?.domainSelfJoin;
  if (!sj?.enabled) return [];
  return Array.from(new Set((sj.domains ?? []).map(normalizeDomain).filter(isClaimableDomain)));
}

/** The stored owner of a domain (global, one per domain). */
export interface DomainClaim {
  domain: string;
  companyId: string;
  companyName: string;
  /** Joining is on for this domain right now. */
  enabled: boolean;
  /** How the company proved the domain. */
  proof: 'admin_email' | 'staff';
  claimedBy: string;
  claimedAt: string;
  updatedAt: string;
}

export type DomainStatus = 'active' | 'needs_verification' | 'taken' | 'invalid';

/**
 * Who may claim an unclaimed domain for a company: HeyVacay staff, or a signed-in
 * admin of that company whose own (verified) email is at that domain.
 */
export function canProveDomain(
  actor: { kind: 'staff' } | { kind: 'user'; admin: boolean; email: string } | { kind: 'anonymous' },
  domain: string,
): false | DomainClaim['proof'] {
  if (!isClaimableDomain(domain)) return false;
  if (actor.kind === 'staff') return 'staff';
  if (actor.kind === 'user' && actor.admin && emailDomain(actor.email) === normalizeDomain(domain)) {
    return 'admin_email';
  }
  return false;
}

/** Status of one wanted domain given its stored claim. */
export function statusFor(companyId: string, domain: string, claim: DomainClaim | null): DomainStatus {
  if (!isClaimableDomain(domain)) return 'invalid';
  if (!claim) return 'needs_verification';
  if (claim.companyId !== companyId) return 'taken';
  return claim.enabled ? 'active' : 'needs_verification';
}
