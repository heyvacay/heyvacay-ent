'use client';

import { sendEmail } from './email';
import type { OutgoingEmail } from './autoPolicy';

/**
 * Send Budget Guard emails, claiming each deduplicated one on the server first
 * (/api/budget-alerts/claim) so several admin browsers — or a browser whose
 * local "already sent" record was reset — never email the same alert twice.
 * Emails without a dedupeKey are sent as before. If the claim service can't be
 * reached, we fall back to the local once-per-period record and send.
 */
export async function sendGuardEmails(companyId: string, emails: OutgoingEmail[]): Promise<void> {
  const plain = emails.filter((e) => !e.dedupeKey);
  const keyed = emails.filter((e) => e.dedupeKey);
  for (const e of plain) sendEmail(e.template, e.to, e.data);
  if (!keyed.length) return;
  let allowed: Set<string> | null = null;
  try {
    const res = await fetch('/api/budget-alerts/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, keys: keyed.map((e) => e.dedupeKey) }),
    });
    if (res.ok) {
      const json = (await res.json()) as { claimed?: string[] };
      allowed = new Set(Array.isArray(json.claimed) ? json.claimed : []);
    }
  } catch {
    allowed = null;
  }
  for (const e of keyed) {
    if (allowed && !allowed.has(e.dedupeKey!)) continue;
    sendEmail(e.template, e.to, e.data);
  }
}
