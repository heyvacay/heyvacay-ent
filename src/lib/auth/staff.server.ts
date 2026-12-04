import 'server-only';

/**
 * Internal-staff (Nova / HeyVacay team) credential.
 *
 * Nova has no per-rep login yet, so staff access is a single shared secret,
 * NOVA_STAFF_TOKEN, presented either
 *   • as the `x-hv-staff-token` header (scripts, curl, server-to-server), or
 *   • once, on the Nova "Staff access" page (/sales/staff-access), which
 *     exchanges it for a signed, httpOnly `hv_staff_session` cookie (12 h).
 *
 * When NOVA_STAFF_TOKEN is unset, staff access is simply unavailable (Nova keeps
 * working through the anonymous fallback while ENT_REQUIRE_AUTH is off).
 * Replace with real per-rep SSO when Nova gets one.
 */

import { createHmac, timingSafeEqual } from 'crypto';
import { cookies, headers } from 'next/headers';
import { AUTH_SESSION_SECRET } from '@/lib/config.server';

export const STAFF_COOKIE = 'hv_staff_session';
export const STAFF_HEADER = 'x-hv-staff-token';
const STAFF_TTL_MS = 12 * 60 * 60 * 1000;

const STAFF_TOKEN = (process.env.NOVA_STAFF_TOKEN || '').trim();

export function staffConfigured(): boolean {
  return STAFF_TOKEN.length >= 16;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Constant-time check of a presented staff token. */
export function staffTokenMatches(presented: string | null | undefined): boolean {
  if (!staffConfigured() || !presented) return false;
  return safeEqual(presented.trim(), STAFF_TOKEN);
}

// Bind the cookie to the current token, so rotating NOVA_STAFF_TOKEN ends every
// staff cookie at once.
const sign = (payload: string) =>
  createHmac('sha256', `${AUTH_SESSION_SECRET}:staff:${STAFF_TOKEN}`).update(payload).digest('hex');

export interface StaffSession {
  name: string;
  iat: number;
  exp: number;
}

function verifyStaffCookie(value: string | undefined): StaffSession | null {
  if (!value || !staffConfigured()) return null;
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const body = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  try {
    if (!safeEqual(sig, sign(body))) return null;
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StaffSession;
    if (!s?.exp || Date.now() > s.exp) return null;
    return s;
  } catch {
    return null;
  }
}

/** The staff identity on this request (header or cookie), or null. */
export async function getStaff(): Promise<StaffSession | null> {
  if (!staffConfigured()) return null;
  const h = await headers();
  if (staffTokenMatches(h.get(STAFF_HEADER))) {
    const now = Date.now();
    return { name: 'staff-token', iat: now, exp: now + 60_000 };
  }
  const jar = await cookies();
  return verifyStaffCookie(jar.get(STAFF_COOKIE)?.value);
}

export async function setStaffCookie(name: string): Promise<void> {
  const now = Date.now();
  const s: StaffSession = { name: name.slice(0, 80) || 'HeyVacay staff', iat: now, exp: now + STAFF_TTL_MS };
  const body = Buffer.from(JSON.stringify(s)).toString('base64url');
  const jar = await cookies();
  jar.set(STAFF_COOKIE, `${body}.${sign(body)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: Math.floor(STAFF_TTL_MS / 1000),
  });
}

export async function clearStaffCookie(): Promise<void> {
  const jar = await cookies();
  jar.set(STAFF_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
}
