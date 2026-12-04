'use client';

import type { ChatEvent } from './integrations/chatMessages';

export type { ChatEvent } from './integrations/chatMessages';

/**
 * Fire-and-forget Slack / Microsoft Teams notification for the company — the
 * chat twin of sendEmail(). Posts to whichever chat integrations the company
 * has connected (server decides; no-op when none). `dedupeKey` makes the same
 * event from several tabs post once.
 */
export function notifyChat(companyId: string | undefined, event: ChatEvent, dedupeKey?: string): void {
  if (!companyId) return;
  try {
    fetch('/api/integrations/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, event, dedupeKey }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}
