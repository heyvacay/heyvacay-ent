/**
 * Transactional email templates (server-safe, pure functions).
 *
 * Each returns { subject, html, text }. Rendered by /api/email/send, which
 * delivers them through the configured provider (EMAIL_API_KEY) or returns a
 * preview when no key is set. Branded to match the HeyVacay look.
 */

const NAVY = '#0b1b2b';
const BRAND = '#23e3ef';
const INK = '#1b2537';

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Absolute base for email buttons (mirrors APP_BASE_URL in config.server). */
const APP_URL = (process.env.ENT_APP_BASE_URL || 'https://ent.stage.heyvacay.co').replace(/\/+$/, '');

/**
 * Email chrome matched to HeyVacay.co: a clean white card on a soft page, the
 * lowercase "heyvacay" wordmark with the brand cyan dot, Inter, and the same
 * footer the consumer site uses. Kept to inline styles + a table so it renders
 * the same in Gmail / Outlook / Apple Mail.
 */
function wrap(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;background:#eef2f6;font-family:Inter,-apple-system,Segoe UI,Arial,sans-serif;color:${INK}">
  <div style="max-width:560px;margin:0 auto;padding:28px 20px">
    <div style="text-align:center;padding:4px 0 20px">
      <span style="font-size:26px;font-weight:800;letter-spacing:-.02em;color:${NAVY}">heyvacay<span style="color:${BRAND}">.</span></span>
    </div>
    <div style="background:#fff;border-radius:20px;padding:30px;box-shadow:0 1px 3px rgba(15,23,42,.06);border:1px solid #e7edf3">
      <h1 style="margin:0 0 14px;font-size:21px;line-height:1.25;color:${NAVY};font-weight:800">${title}</h1>
      ${bodyHtml}
    </div>
    <p style="text-align:center;color:#8aa0b5;font-size:12px;line-height:1.6;margin-top:20px">
      HeyVacay, Inc. · Corporate travel &amp; expense, 100% free.<br/>
      Questions? <a href="mailto:support@heyvacay.co" style="color:#64748b;text-decoration:underline">support@heyvacay.co</a>
    </p>
  </div></body></html>`;
}

function kv(rows: [string, string][]): string {
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;background:#f8fafc;border-radius:12px">
    ${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:8px 14px;color:#64748b;font-size:14px">${k}</td><td style="padding:8px 14px;text-align:right;font-weight:600;font-size:14px">${v}</td></tr>`
      )
      .join('')}
  </table>`;
}

export interface TripEmailData {
  travelerName: string;
  title: string;
  roomType?: string;
  dates: string;
  total: number;
  savings: number;
  points: number;
  inPolicy: boolean;
}

export function confirmationEmail(d: TripEmailData): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.travelerName}, your trip is confirmed — have a great time!</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${d.title}</div>
    ${d.roomType ? `<div style="color:#64748b;font-size:14px">${d.roomType}</div>` : ''}
    ${kv([
      ['Dates', d.dates],
      ['Total', money(d.total)],
      ['Saved your company', money(d.savings)],
      ['Points earned', `+${d.points}`],
      ['Policy', d.inPolicy ? 'In policy ✓' : 'Policy note acknowledged'],
    ])}
    <p style="font-size:13px;color:#94a3b8">A copy of this itinerary is in your HeyVacay trips.</p>`;
  return {
    subject: `Your trip is confirmed — ${d.title}`,
    html: wrap('Booking confirmed 🎉', body),
    text: `Your trip is confirmed: ${d.title}, ${d.dates}. Total ${money(d.total)}, saved ${money(
      d.savings
    )}, +${d.points} pts.`,
  };
}

export function approvalPendingEmail(d: TripEmailData & { manager: string; note?: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.manager}, ${d.travelerName} submitted a trip that needs your approval.</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${d.title}</div>
    ${d.roomType ? `<div style="color:#64748b;font-size:14px">${d.roomType}</div>` : ''}
    ${kv([
      ['Traveler', d.travelerName],
      ['Dates', d.dates],
      ['Total', money(d.total)],
      ['Saves the company', money(d.savings)],
    ])}
    ${d.note ? `<p style="font-size:14px;color:#334155"><strong>Their note:</strong> ${d.note}</p>` : ''}
    <a href="${APP_URL}/app/approvals" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">Review &amp; decide</a>`;
  return {
    subject: `Approval needed — ${d.travelerName}: ${d.title}`,
    html: wrap('A trip needs your approval', body),
    text: `${d.travelerName} needs approval for ${d.title} (${d.dates}), total ${money(d.total)}.`,
  };
}

export function approvalDecidedEmail(d: {
  travelerName: string;
  title: string;
  approved: boolean;
  note?: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.travelerName}, your trip <strong>${d.title}</strong> was ${
      d.approved ? 'approved' : 'declined'
    }.</p>
    ${d.note ? `<p style="font-size:14px;color:#334155"><strong>Note from your manager:</strong> ${d.note}</p>` : ''}
    <p style="font-size:14px;color:#64748b">${
      d.approved ? "You're all set — see your trips for details." : 'Reach out to your manager if you have questions.'
    }</p>`;
  return {
    subject: `${d.approved ? 'Approved' : 'Declined'} — ${d.title}`,
    html: wrap(d.approved ? 'Your trip was approved ✓' : 'Your trip was declined', body),
    text: `Your trip ${d.title} was ${d.approved ? 'approved' : 'declined'}.`,
  };
}

export function eventAddedEmail(d: {
  name: string;
  event: string;
  city: string;
  dates: string;
  host: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, ${d.host} added you to a company trip.</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${d.event}</div>
    ${kv([
      ['Where', d.city],
      ['When', d.dates],
    ])}
    <p style="font-size:14px;color:#334155">Open HeyVacay to see the allowed hotels, chat with the group, and RSVP for the dinner.</p>
    <a href="${APP_URL}/app/events" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">View the event</a>`;
  return {
    subject: `You're going to ${d.event}`,
    html: wrap('You were added to an event', body),
    text: `${d.host} added you to ${d.event} — ${d.city}, ${d.dates}.`,
  };
}

export function dinnerInviteEmail(d: {
  name: string;
  event: string;
  date: string;
  time: string;
  city: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, there's a group dinner being planned for <strong>${d.event}</strong>.</p>
    ${kv([
      ['Date', d.date],
      ['Time', d.time],
      ['City', d.city],
    ])}
    <p style="font-size:14px;color:#334155">Can you make it? Please RSVP in the event so we can get the headcount right.</p>
    <a href="${APP_URL}/app/events" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">RSVP now</a>`;
  return {
    subject: `RSVP: group dinner for ${d.event}`,
    html: wrap('You’re invited to dinner', body),
    text: `Group dinner for ${d.event} on ${d.date} at ${d.time}. Please RSVP.`,
  };
}

export function dinnerReminderEmail(d: { name: string; event: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, a quick nudge — we still need your RSVP for the <strong>${d.event}</strong> group dinner.</p>
    <a href="${APP_URL}/app/events" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">RSVP now</a>`;
  return {
    subject: `Reminder: RSVP for the ${d.event} dinner`,
    html: wrap('Don’t forget to RSVP', body),
    text: `Reminder: please RSVP for the ${d.event} group dinner.`,
  };
}

export function dinnerBookedEmail(d: {
  name: string;
  restaurant: string;
  date: string;
  time: string;
  partySize: number;
  confirmation: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, the group dinner is booked — see you there!</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${d.restaurant}</div>
    ${kv([
      ['Date', d.date],
      ['Time', d.time],
      ['Party', `${d.partySize}`],
      ['Confirmation', d.confirmation],
    ])}`;
  return {
    subject: `Dinner booked — ${d.restaurant}`,
    html: wrap('Your group dinner is set 🍽️', body),
    text: `Dinner booked: ${d.restaurant} on ${d.date} at ${d.time}, party of ${d.partySize}. Confirmation ${d.confirmation}.`,
  };
}

export function net30KycEmail(d: {
  ownerName: string;
  company: string;
  rep: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.ownerName}, ${d.rep} is setting up <strong>Net 30 invoicing</strong> for ${d.company}.</p>
    <p style="font-size:14px;color:#334155">Before we can switch on Net 30, we need a quick Know-Your-Customer (KYC) form from the account owner — legal entity name, tax ID, billing contact, and an authorized signer. It takes about two minutes.</p>
    <a href="${APP_URL}/app/billing" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">Complete the KYC form</a>
    <p style="font-size:13px;color:#64748b;margin-top:12px">Open HeyVacay → Billing & payments to fill it in. Net 30 goes live as soon as it's approved.</p>`;
  return {
    subject: `Action needed: KYC form to enable Net 30 for ${d.company}`,
    html: wrap('Finish setting up Net 30', body),
    text: `${d.rep} started Net 30 setup for ${d.company}. Complete the KYC form in HeyVacay → Billing to enable it.`,
  };
}

export function verifyCodeEmail(d: {
  code: string;
  company?: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Here's your HeyVacay verification code${
      d.company ? ` for ${d.company}` : ''
    }. Enter it to confirm your email and continue.</p>
    <div style="margin:16px 0;text-align:center">
      <span style="display:inline-block;font-family:monospace;font-size:34px;font-weight:800;letter-spacing:10px;color:${NAVY};background:#f1f5f9;border-radius:12px;padding:14px 22px">${d.code}</span>
    </div>
    <p style="font-size:13px;color:#64748b">This code expires in 10 minutes. If you didn't request it, you can ignore this email.</p>`;
  return {
    subject: `Your HeyVacay verification code: ${d.code}`,
    html: wrap('Verify your email', body),
    text: `Your HeyVacay verification code is ${d.code}. It expires in 10 minutes.`,
  };
}

export function inviteEmail(d: {
  name: string;
  company: string;
  inviter: string;
  role: string;
  joinUrl: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, ${d.inviter} invited you to join <strong>${d.company}</strong> on HeyVacay — your company's travel &amp; expense platform.</p>
    ${kv([
      ['Company', d.company],
      ['Your access', d.role],
    ])}
    <p style="font-size:14px;color:#334155">Click below to set up your profile, verify your work email, and start booking in policy.</p>
    <a href="${d.joinUrl}" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">Accept your invite</a>
    <p style="font-size:13px;color:#64748b;margin-top:12px">Booking flights and hotels through HeyVacay keeps you in policy automatically and earns you reward points on every trip.</p>`;
  return {
    subject: `${d.inviter} invited you to ${d.company} on HeyVacay`,
    html: wrap(`You're invited to ${d.company}`, body),
    text: `${d.inviter} invited you to join ${d.company} on HeyVacay as ${d.role}. Accept: ${d.joinUrl}`,
  };
}

export function eventCancelledEmail(d: {
  name: string;
  event: string;
  city: string;
  dates: string;
  host: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${d.name}, ${d.host} has cancelled the company trip below.</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${d.event}</div>
    ${kv([
      ['Where', d.city],
      ['When', d.dates],
    ])}
    <p style="font-size:14px;color:#334155">Any event-only hotel allowances for this trip no longer apply. If you already booked travel, review it in HeyVacay — you may need to cancel it.</p>
    <a href="${APP_URL}/app/trips" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">Review my trips</a>`;
  return {
    subject: `Cancelled: ${d.event}`,
    html: wrap('An event was cancelled', body),
    text: `${d.host} cancelled ${d.event} — ${d.city}, ${d.dates}. Event-only hotel allowances no longer apply.`,
  };
}

export function passwordResetEmail(d: {
  name?: string;
  resetUrl: string;
}): { subject: string; html: string; text: string } {
  const hi = d.name ? `Hi ${d.name}, w` : 'W';
  const body = `
    <p style="font-size:15px;color:#334155">${hi}e received a request to reset your HeyVacay password. Click below to choose a new one.</p>
    <div style="margin:18px 0;text-align:center">
      <a href="${d.resetUrl}" style="display:inline-block;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px">Reset my password</a>
    </div>
    <p style="font-size:13px;color:#64748b">This link expires in 60 minutes and can be used once. If you didn't request a reset, you can safely ignore this email — your password won't change.</p>
    <p style="font-size:12px;color:#94a3b8;margin-top:14px;word-break:break-all">Or paste this link into your browser:<br/>${d.resetUrl}</p>`;
  return {
    subject: 'Reset your HeyVacay password',
    html: wrap('Reset your password', body),
    text: `Reset your HeyVacay password: ${d.resetUrl} (expires in 60 minutes, single use). If you didn't request this, ignore this email.`,
  };
}

/** Escape admin-entered text (department names, reasons) for email HTML. */
function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ctaButton = (href: string, label: string) =>
  `<a href="${href}" style="display:inline-block;margin-top:8px;background:${BRAND};color:${NAVY};font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px">${label}</a>`;

/** A department (or the company) crossed a budget threshold or is pacing over. */
export function budgetAlertEmail(d: {
  name?: string;
  company?: string;
  title?: string;
  message?: string;
  label?: string;
  kind?: 'pct80' | 'pct100' | 'pace';
  spent?: number;
  limit?: number;
  projected?: number;
  used?: number;
  /** Budget period the numbers cover, e.g. "2026", "Q4 2026", "November 2026". */
  period?: string;
}): { subject: string; html: string; text: string } {
  const over = d.kind === 'pct100';
  const usedPct = `${Math.round(Number(d.used ?? 0) * 100)}%`;
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${esc(d.name || 'there')}, a budget at ${esc(d.company || 'your company')} needs your attention.</p>
    <div style="margin:12px 0;padding:12px 14px;border-radius:12px;background:${over ? '#fef2f2' : '#fffbeb'};color:${over ? '#b91c1c' : '#b45309'};font-size:14px;font-weight:600">${esc(d.message)}</div>
    ${kv([
      ['Budget', esc(d.label)],
      [d.period ? `Budget for ${esc(d.period)}` : 'Budget', money(Number(d.limit ?? 0))],
      [d.period ? `Spent in ${esc(d.period)}` : 'Spent so far', `${money(Number(d.spent ?? 0))} (${usedPct})`],
      ['Projected at this pace', money(Number(d.projected ?? 0))],
    ])}
    <p style="font-size:13px;color:#64748b">We email once per threshold each budget period. With Auto policies on, HeyVacay can also rebalance department budgets and tighten rules to keep you on track.</p>
    ${ctaButton(`${APP_URL}/app/budgets`, 'Review budgets')}`;
  return {
    subject: `Budget alert: ${String(d.title ?? 'a budget needs attention')}`,
    html: wrap(over ? 'Over budget' : 'Budget alert', body),
    text: `${d.title ?? 'Budget alert'} — ${d.message ?? ''} Review budgets: ${APP_URL}/app/budgets`,
  };
}

/** An auto-policy change was made (or is recommended) to keep spend on budget. */
export function autoPolicyChangeEmail(d: {
  name?: string;
  company?: string;
  mode?: 'applied' | 'recommended';
  title?: string;
  reason?: string;
  changes?: { label: string; before: string; after: string }[];
}): { subject: string; html: string; text: string } {
  const applied = d.mode !== 'recommended';
  const rows = (Array.isArray(d.changes) ? d.changes : [])
    .map(
      (c) =>
        `<tr><td style="padding:8px 14px;color:#64748b;font-size:14px">${esc(c?.label)}</td><td style="padding:8px 14px;text-align:right;font-size:14px"><span style="color:#94a3b8;text-decoration:line-through">${esc(c?.before)}</span> &rarr; <b>${esc(c?.after)}</b></td></tr>`
    )
    .join('');
  const href = applied
    ? `${APP_URL}/app/budget-guard#change-log`
    : `${APP_URL}/app/budget-guard`;
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${esc(d.name || 'there')}, ${
      applied
        ? 'Auto policies made a change to keep your company inside its annual budget.'
        : 'Auto policies recommends a change to keep your company inside its annual budget.'
    }</p>
    <div style="font-weight:700;font-size:16px;color:${NAVY};margin-top:8px">${esc(d.title)}</div>
    <p style="font-size:14px;line-height:1.55;color:#475569">${esc(d.reason)}</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;background:#f8fafc;border-radius:12px">${rows}</table>
    <p style="font-size:13px;color:#64748b">Your company annual budget is never changed by auto policies.${
      applied ? ' Every change is in your change log, where you can undo it in one click.' : ''
    }</p>
    ${ctaButton(href, applied ? 'Review or undo' : 'Approve or dismiss')}`;
  return {
    subject: applied
      ? `Auto policy applied: ${String(d.title ?? '')}`
      : `Recommended: ${String(d.title ?? '')}`,
    html: wrap(applied ? 'Auto policy change' : 'Recommended budget change', body),
    text: `${applied ? 'Applied' : 'Recommended'}: ${d.title ?? ''}. ${d.reason ?? ''} ${
      applied ? 'Review or undo' : 'Approve or dismiss'
    }: ${href}`,
  };
}

/** A traveler booked a ride outside the company's ride policy (it was not held for approval). */
export function ridePolicyNoticeEmail(d: {
  name?: string;
  company?: string;
  traveler?: string;
  ride?: string;
  route?: string;
  fare?: string;
  reason?: string;
}): { subject: string; html: string; text: string } {
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${esc(d.name || 'there')}, ${esc(d.traveler || 'someone on your team')} just booked a ride that's outside ${esc(d.company || 'your company')}'s ride policy.</p>
    <div style="margin:12px 0;padding:12px 14px;border-radius:12px;background:#fffbeb;color:#b45309;font-size:14px;font-weight:600">${esc(d.reason || 'Outside ride policy')}</div>
    ${kv([
      ['Traveler', esc(d.traveler)],
      ['Ride', esc(d.ride)],
      ['Route', esc(d.route)],
      ['Estimated fare', esc(d.fare)],
    ])}
    <p style="font-size:13px;color:#64748b">Rides are never held for approval — nobody should wait at the curb — so this one was dispatched right away. This is a heads-up so you can follow up if it wasn't warranted, or adjust your ride policy.</p>
    ${ctaButton(`${APP_URL}/app/bookings`, 'View the ride')}`;
  return {
    subject: `Out-of-policy ride: ${String(d.traveler ?? 'a traveler')} · ${String(d.ride ?? '')}`,
    html: wrap('Ride outside policy', body),
    text: `${d.traveler ?? 'A traveler'} booked ${d.ride ?? 'a ride'} (${d.route ?? ''}, ${d.fare ?? ''}) outside your ride policy: ${d.reason ?? ''}. View: ${APP_URL}/app/bookings`,
  };
}

/** A manager proposed a change ("approve if changed") — the traveler accepts or declines. */
export function changeProposedEmail(d: {
  travelerName?: string;
  manager?: string;
  title?: string;
  note?: string;
  oldPrice?: number;
  newPrice?: number;
  newRoomType?: string;
}): { subject: string; html: string; text: string } {
  const rows: [string, string][] = [];
  if (d.newRoomType) rows.push(['New room', esc(d.newRoomType)]);
  if (d.newPrice != null) rows.push(['New price', `${money(Number(d.newPrice))}${d.oldPrice != null ? ` <span style="color:#94a3b8;text-decoration:line-through">${money(Number(d.oldPrice))}</span>` : ''}`]);
  const body = `
    <p style="font-size:15px;color:#334155">Hi ${esc(d.travelerName || 'there')}, ${esc(d.manager || 'your manager')} will approve <strong>${esc(d.title)}</strong> with a change.</p>
    ${d.note ? `<p style="font-size:14px;color:#334155"><strong>Their note:</strong> ${esc(d.note)}</p>` : ''}
    ${rows.length ? kv(rows) : ''}
    <p style="font-size:14px;color:#64748b">Accept it and the trip is booked as changed, or decline it.</p>
    ${ctaButton(`${APP_URL}/app/trips`, 'Review the change')}`;
  return {
    subject: `Change proposed — ${String(d.title ?? 'your trip')}`,
    html: wrap('Your manager proposed a change', body),
    text: `${d.manager ?? 'Your manager'} proposed a change to ${d.title ?? 'your trip'}: ${d.note ?? ''} Review: ${APP_URL}/app/trips`,
  };
}

export const TEMPLATES = {
  budgetAlert: budgetAlertEmail,
  autoPolicyChange: autoPolicyChangeEmail,
  ridePolicyNotice: ridePolicyNoticeEmail,
  changeProposed: changeProposedEmail,
  confirmation: confirmationEmail,
  approvalPending: approvalPendingEmail,
  approvalDecided: approvalDecidedEmail,
  eventAdded: eventAddedEmail,
  eventCancelled: eventCancelledEmail,
  dinnerInvite: dinnerInviteEmail,
  dinnerReminder: dinnerReminderEmail,
  dinnerBooked: dinnerBookedEmail,
  net30Kyc: net30KycEmail,
  verifyCode: verifyCodeEmail,
  invite: inviteEmail,
  passwordReset: passwordResetEmail,
} as const;

export type TemplateName = keyof typeof TEMPLATES;
