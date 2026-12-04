import { NextResponse } from 'next/server';
import { authorizeCompany } from '@/lib/auth/tenant.server';
import { APP_BASE_URL } from '@/lib/config.server';
import { notify as notifySlack } from '@/lib/integrations/slack.server';
import { notify as notifyTeams } from '@/lib/integrations/teams.server';
import { getConnection } from '@/lib/integrations/tokenStore.server';
import { claimOnce } from '@/lib/integrations/syncLedger.server';
import { formatChatEvent, parseChatEvent } from '@/lib/integrations/chatMessages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Real Slack / Microsoft Teams notifications for travel + expense events
 * (approval requested / decided, booking confirmed / changed / cancelled, price
 * change, expense status). Called fire-and-forget from the same client flows
 * that send the matching email (src/lib/notify.ts). Posts to whichever of the
 * company's chat integrations are connected; a no-op when none are.
 *
 * `dedupeKey` (e.g. "bk_123:approved") is claimed once server-side, so the same
 * event fired from two admin tabs is only posted once.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '').trim();
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  const event = parseChatEvent(body.event);
  if (!event) return NextResponse.json({ error: 'Unknown event.' }, { status: 400 });

  const [slack, teams] = await Promise.all([getConnection(companyId, 'slack'), getConnection(companyId, 'teams')]);
  const targets = [
    slack?.status === 'connected' ? ('slack' as const) : null,
    teams?.status === 'connected' ? ('teams' as const) : null,
  ].filter((x): x is 'slack' | 'teams' => !!x);
  if (!targets.length) return NextResponse.json({ ok: true, sent: [], skipped: 'no_chat_connected' });

  const dedupeKey = typeof body.dedupeKey === 'string' ? body.dedupeKey.slice(0, 160) : '';
  if (dedupeKey && !(await claimOnce(companyId, `${event.kind}:${dedupeKey}`))) {
    return NextResponse.json({ ok: true, sent: [], skipped: 'duplicate' });
  }

  const text = formatChatEvent(event, APP_BASE_URL);
  const results = await Promise.all(
    targets.map(async (t) => ({ t, r: await (t === 'slack' ? notifySlack(companyId, text) : notifyTeams(companyId, text)) }))
  );
  const sent = results.filter((x) => x.r.ok).map((x) => x.t);
  const failed = results.filter((x) => !x.r.ok).map((x) => ({ provider: x.t, error: x.r.error }));
  return NextResponse.json({ ok: failed.length === 0, sent, failed });
}
