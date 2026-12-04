/**
 * Chat notification events (Slack / Microsoft Teams) and their message text.
 * Shared by the client helper (src/lib/notify.ts) and the server route
 * (/api/integrations/notify). Pure — no I/O.
 */

export type ChatEventKind =
  | 'approval_requested'
  | 'approval_decided'
  | 'booking_confirmed'
  | 'booking_changed'
  | 'booking_cancelled'
  | 'price_change'
  | 'expense_status';

export interface ChatEvent {
  kind: ChatEventKind;
  /** Traveler / employee the event is about. */
  traveler?: string;
  /** Booking / trip / expense title. */
  title?: string;
  dates?: string;
  amount?: number;
  oldAmount?: number;
  /** Approver(s) the request is routed to (name + email). */
  approvers?: { name: string; email?: string }[];
  approved?: boolean;
  /** expense_status: submitted | approved | rejected | reimbursed … */
  status?: string;
  note?: string;
  /** In-app path for a deep link (must start with /app/). */
  href?: string;
}

const KINDS: ChatEventKind[] = [
  'approval_requested',
  'approval_decided',
  'booking_confirmed',
  'booking_changed',
  'booking_cancelled',
  'price_change',
  'expense_status',
];

/** Strip control chars + chat markup so client-supplied text can't inject links/mentions. */
export function clean(v: unknown, max = 200): string {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>|*_~`[\]]/g, '')
    .replace(/@(channel|here|everyone)\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const money = (n?: number) =>
  typeof n === 'number' && Number.isFinite(n) ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '';

/** Validate + normalize an event posted by the browser. Null when unusable. */
export function parseChatEvent(raw: unknown): ChatEvent | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!KINDS.includes(r.kind as ChatEventKind)) return null;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const approvers = Array.isArray(r.approvers)
    ? (r.approvers as Record<string, unknown>[])
        .slice(0, 5)
        .map((a) => ({ name: clean(a?.name, 80), email: clean(a?.email, 120) || undefined }))
        .filter((a) => a.name)
    : undefined;
  const href = typeof r.href === 'string' && /^\/app\/[\w\-/?=&.%]*$/.test(r.href) ? r.href : undefined;
  return {
    kind: r.kind as ChatEventKind,
    traveler: clean(r.traveler, 80) || undefined,
    title: clean(r.title, 160) || undefined,
    dates: clean(r.dates, 80) || undefined,
    amount: num(r.amount),
    oldAmount: num(r.oldAmount),
    approvers,
    approved: typeof r.approved === 'boolean' ? r.approved : undefined,
    status: clean(r.status, 30) || undefined,
    note: clean(r.note, 300) || undefined,
    href,
  };
}

/** One-line-ish plain text for Slack (mrkdwn-safe) and Teams. */
export function formatChatEvent(e: ChatEvent, appBaseUrl?: string): string {
  const who = e.traveler || 'A traveler';
  const what = e.title || 'a trip';
  const when = e.dates ? ` (${e.dates})` : '';
  const amt = money(e.amount);
  const note = e.note ? `\nNote: ${e.note}` : '';
  const link = e.href && appBaseUrl ? `\n${appBaseUrl.replace(/\/+$/, '')}${e.href}` : '';
  let line: string;
  switch (e.kind) {
    case 'approval_requested': {
      const to = (e.approvers || []).map((a) => (a.email ? `${a.name} (${a.email})` : a.name)).join(', ');
      line = `🕒 Approval needed${to ? ` from ${to}` : ''}: ${who} requested ${what}${when}${amt ? ` · ${amt}` : ''}.`;
      break;
    }
    case 'approval_decided':
      line = e.approved
        ? `✅ Approved: ${what} for ${who}${when}.`
        : `❌ Declined: ${what} for ${who}${when}.`;
      break;
    case 'booking_confirmed':
      line = `✈️ Booking confirmed: ${what} for ${who}${when}${amt ? ` · ${amt}` : ''}.`;
      break;
    case 'booking_changed':
      line = `🔁 Booking changed: ${what} for ${who}${when}${amt ? ` · now ${amt}` : ''}.`;
      break;
    case 'booking_cancelled':
      line = `🚫 Booking cancelled: ${what} for ${who}${when}${amt ? ` · refund ${amt}` : ''}.`;
      break;
    case 'price_change': {
      const from = money(e.oldAmount);
      line = `💲 Price change on ${what} for ${who}: ${from ? `${from} → ` : ''}${amt || 'new price'}.`;
      break;
    }
    case 'expense_status':
      line = `🧾 Expense ${e.status || 'updated'}: ${what} for ${who}${amt ? ` · ${amt}` : ''}.`;
      break;
    default:
      line = `${what} for ${who}${when}.`;
  }
  return `${line}${note}${link}`;
}
