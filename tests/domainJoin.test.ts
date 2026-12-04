/**
 * Domain self-join rules (employee sign-up by work-email domain).
 * Run: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canProveDomain,
  emailDomain,
  isClaimableDomain,
  normalizeDomain,
  selfJoinDomains,
  statusFor,
  type DomainClaim,
} from '../src/lib/auth/domainJoin';

test('normalizes domains and emails', () => {
  assert.equal(normalizeDomain(' @Acme.COM. '), 'acme.com');
  assert.equal(normalizeDomain('not a domain'), '');
  assert.equal(normalizeDomain('acme'), '');
  assert.equal(emailDomain('Jo@Sub.Acme.co.uk'), 'sub.acme.co.uk');
  assert.equal(emailDomain('nope'), '');
});

test('public mailbox domains can never be used', () => {
  for (const d of ['gmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'proton.me']) {
    assert.equal(isClaimableDomain(d), false, d);
  }
  assert.equal(isClaimableDomain('acme.com'), true);
});

test('only switched-on, valid, non-public domains count', () => {
  assert.deepEqual(selfJoinDomains(undefined), []);
  assert.deepEqual(selfJoinDomains({ domainSelfJoin: { enabled: false, domains: ['acme.com'] } }), []);
  assert.deepEqual(
    selfJoinDomains({ domainSelfJoin: { enabled: true, domains: ['@Acme.com', 'gmail.com', 'acme.com', 'bad'] } }),
    ['acme.com'],
  );
});

test('a domain is proven by staff or an admin signed in with that domain', () => {
  assert.equal(canProveDomain({ kind: 'staff' }, 'acme.com'), 'staff');
  assert.equal(canProveDomain({ kind: 'user', admin: true, email: 'ceo@acme.com' }, 'acme.com'), 'admin_email');
  // admin, but a different domain → not proof (can't claim someone else's domain)
  assert.equal(canProveDomain({ kind: 'user', admin: true, email: 'ceo@acme.com' }, 'bigcorp.com'), false);
  // employee at the domain → not enough
  assert.equal(canProveDomain({ kind: 'user', admin: false, email: 'jo@acme.com' }, 'acme.com'), false);
  assert.equal(canProveDomain({ kind: 'anonymous' }, 'acme.com'), false);
  // even staff can't claim a public mailbox domain
  assert.equal(canProveDomain({ kind: 'staff' }, 'gmail.com'), false);
});

test('status per domain', () => {
  const claim = (companyId: string, enabled = true): DomainClaim => ({
    domain: 'acme.com', companyId, companyName: 'Acme', enabled, proof: 'admin_email',
    claimedBy: 'x', claimedAt: '', updatedAt: '',
  });
  assert.equal(statusFor('c1', 'acme.com', null), 'needs_verification');
  assert.equal(statusFor('c1', 'acme.com', claim('c1')), 'active');
  assert.equal(statusFor('c1', 'acme.com', claim('c1', false)), 'needs_verification');
  assert.equal(statusFor('c1', 'acme.com', claim('c2')), 'taken');
  assert.equal(statusFor('c1', 'gmail.com', null), 'invalid');
});
