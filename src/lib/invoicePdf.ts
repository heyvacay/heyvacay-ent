/**
 * Branded invoice PDF (jsPDF, client-side — no print dialog).
 *
 * Replaces the old Enterprise "Generate & pay" which called window.print():
 * the global print stylesheet hides everything except `.hv-print-overlay`
 * (Nova's print modal), so on the Invoice Center the printed page — and any
 * "Save as PDF" — came out blank. This builds a real document instead.
 *
 * Contents: HeyVacay logo header, bill-to company, invoice # / billing period /
 * issue + due dates / terms, one line per booking (traveler, dates, nights),
 * totals (no tax — hotel rates already include taxes and fees), late fee,
 * payments received, balance, payment status and bank remittance details.
 */
import { jsPDF } from 'jspdf';
import { LOGO_WHITE_PNG, LOGO_RATIO } from './logoData';
import {
  REMIT,
  TAX_NOTE,
  lateFeeCountLabel,
  lateFeeRuleText,
  periodLabel,
  viewInvoice,
  type InvoiceView,
  type SharedInvoice,
} from './sharedInvoices';

type RGB = [number, number, number];
const NAVY: RGB = [10, 20, 38];
const BRAND: RGB = [16, 195, 212];
const INK: RGB = [15, 23, 42];
const SLATE: RGB = [71, 85, 105];
const MUTED: RGB = [100, 116, 139];
const LIGHT: RGB = [148, 163, 184];
const LINE: RGB = [226, 232, 240];
const ZEBRA: RGB = [248, 250, 252];
const RED: RGB = [220, 38, 38];
const RED_BG: RGB = [254, 242, 242];
const GREEN: RGB = [5, 150, 105];
const GREEN_BG: RGB = [236, 253, 245];
const AMBER: RGB = [180, 83, 9];
const AMBER_BG: RGB = [255, 251, 235];
const CYAN: RGB = [14, 116, 144];
const CYAN_BG: RGB = [236, 254, 255];

const PAGE_W = 612; // US Letter, pt
const PAGE_H = 792;
const M = 48;
const CW = PAGE_W - M * 2;
const FOOT = 50;

/** Standard PDF fonts are Latin-1: map typographic characters to safe ones. */
function clean(s: string | undefined | null): string {
  return String(s ?? '')
    .replace(/[→➔⟶]/g, '->')
    .replace(/[–—−]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/•/g, '·')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, '');
}

const usd = (n: number) =>
  `${n < 0 ? '-' : ''}$${Math.abs(Number(n) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function longDate(iso?: string): string {
  if (!iso) return '-';
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  if (!m[4]) return day;
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

function shortRange(a?: string, b?: string): string {
  if (!a) return '';
  if (!b || a === b) return longDate(a);
  return `${longDate(a)} - ${longDate(b)}`;
}

const STATUS_PILL: Record<InvoiceView['status'], { label: string; fg: RGB; bg: RGB }> = {
  draft: { label: 'ACCRUING', fg: MUTED, bg: ZEBRA },
  open: { label: 'BALANCE DUE', fg: AMBER, bg: AMBER_BG },
  overdue: { label: 'PAST DUE', fg: RED, bg: RED_BG },
  partial: { label: 'PARTIALLY PAID', fg: AMBER, bg: AMBER_BG },
  reported: { label: 'PAYMENT REPORTED', fg: CYAN, bg: CYAN_BG },
  paid: { label: 'PAID', fg: GREEN, bg: GREEN_BG },
  void: { label: 'VOID', fg: MUTED, bg: ZEBRA },
};

interface Ctx {
  pdf: jsPDF;
  y: number;
}

function text(
  c: Ctx,
  s: string,
  x: number,
  y: number,
  o: { size?: number; bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center' } = {}
) {
  c.pdf.setFont('helvetica', o.bold ? 'bold' : 'normal');
  c.pdf.setFontSize(o.size ?? 9);
  c.pdf.setTextColor(...(o.color ?? INK));
  c.pdf.text(clean(s), x, y, { align: o.align ?? 'left' });
}

function wrap(c: Ctx, s: string, width: number, size: number): string[] {
  c.pdf.setFontSize(size);
  return c.pdf.splitTextToSize(clean(s), width) as string[];
}

function ensure(c: Ctx, needed: number, onNewPage?: () => void) {
  if (c.y + needed > PAGE_H - FOOT) {
    c.pdf.addPage();
    c.y = M;
    onNewPage?.();
  }
}

function label(c: Ctx, s: string, x: number, y: number) {
  text(c, s.toUpperCase(), x, y, { size: 7, bold: true, color: LIGHT });
}

/* ------------------------------------------------------------------ */

function header(c: Ctx, inv: SharedInvoice, v: InvoiceView) {
  const { pdf } = c;
  pdf.setFillColor(...NAVY);
  pdf.rect(0, 0, PAGE_W, 104, 'F');
  pdf.setFillColor(...BRAND);
  pdf.rect(0, 104, PAGE_W, 3, 'F');

  const logoH = 28;
  const logoW = logoH * LOGO_RATIO;
  try {
    pdf.addImage(LOGO_WHITE_PNG, 'PNG', M, 26, logoW, logoH, 'hvlogo', 'FAST');
  } catch {
    text(c, 'heyvacay', M, 48, { size: 20, bold: true, color: [255, 255, 255] });
  }
  text(c, 'ENTERPRISE', M + logoW + 8, 26 + logoH - 3, { size: 7.5, bold: true, color: BRAND });
  text(c, 'Corporate travel & expense', M, 76, { size: 8.5, color: [180, 196, 214] });

  text(c, 'INVOICE', PAGE_W - M, 50, { size: 26, bold: true, color: [255, 255, 255], align: 'right' });
  text(c, inv.number, PAGE_W - M, 70, { size: 11, bold: true, color: BRAND, align: 'right' });

  // Status pill
  const pill = STATUS_PILL[v.status];
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  const w = pdf.getTextWidth(pill.label) + 18;
  pdf.setFillColor(...pill.bg);
  pdf.roundedRect(PAGE_W - M - w, 80, w, 15, 7.5, 7.5, 'F');
  text(c, pill.label, PAGE_W - M - w / 2, 90.5, { size: 7.5, bold: true, color: pill.fg, align: 'center' });

  c.y = 136;
}

function parties(c: Ctx, inv: SharedInvoice) {
  const colW = CW / 3;
  const top = c.y;

  // From
  label(c, 'From', M, top);
  let y = top + 15;
  text(c, REMIT.entity, M, y, { size: 10, bold: true });
  y += 13;
  for (const l of REMIT.addressLines) {
    text(c, l, M, y, { size: 8.5, color: SLATE });
    y += 11;
  }
  text(c, REMIT.phone, M, y, { size: 8.5, color: SLATE });
  y += 11;
  text(c, REMIT.email, M, y, { size: 8.5, color: SLATE });
  const fromEnd = y;

  // Bill to
  const bx = M + colW;
  label(c, 'Bill to', bx, top);
  y = top + 15;
  for (const ln of wrap(c, inv.billTo?.name || 'Customer', colW - 14, 10).slice(0, 2)) {
    text(c, ln, bx, y, { size: 10, bold: true });
    y += 13;
  }
  if (inv.billTo?.attn) {
    text(c, `Attn: ${inv.billTo.attn}`, bx, y, { size: 8.5, color: SLATE });
    y += 11;
  }
  for (const part of (inv.billTo?.address || '').split('\n').filter(Boolean)) {
    for (const ln of wrap(c, part, colW - 14, 8.5)) {
      text(c, ln, bx, y, { size: 8.5, color: SLATE });
      y += 11;
    }
  }
  if (inv.billTo?.email) {
    text(c, inv.billTo.email, bx, y, { size: 8.5, color: SLATE });
    y += 11;
  }
  const billEnd = y;

  // Details box
  const dx = M + colW * 2;
  const rows: [string, string][] = [
    ['Invoice #', inv.number],
    [inv.kind === 'period' ? 'Billing period' : 'Type', inv.kind === 'period' ? periodLabel(inv.period) : 'Custom invoice'],
    ['Issue date', longDate(inv.issued)],
    ['Due date', longDate(inv.due)],
    ['Terms', inv.terms],
  ];
  if (inv.poNumber) rows.push(['PO number', inv.poNumber]);
  const boxH = 14 + rows.length * 14;
  c.pdf.setFillColor(...ZEBRA);
  c.pdf.roundedRect(dx - 8, top - 12, colW + 8, boxH, 6, 6, 'F');
  y = top + 2;
  for (const [k, val] of rows) {
    text(c, k, dx, y, { size: 8, color: MUTED });
    text(c, val, PAGE_W - M - 8, y, { size: 8.5, bold: true, align: 'right' });
    y += 14;
  }
  c.y = Math.max(fromEnd, billEnd, top - 12 + boxH) + 22;
}

function amountBanner(c: Ctx, inv: SharedInvoice, v: InvoiceView) {
  const paidUp = v.status === 'paid';
  const bg: RGB = paidUp ? GREEN : v.overdue ? RED : v.status === 'void' ? MUTED : NAVY;
  c.pdf.setFillColor(...bg);
  c.pdf.roundedRect(M, c.y, CW, 46, 8, 8, 'F');
  const lbl = paidUp
    ? 'PAID IN FULL'
    : v.status === 'void'
      ? 'VOID - NOTHING DUE'
      : v.status === 'reported'
        ? 'BALANCE (PAYMENT REPORTED)'
        : 'AMOUNT DUE';
  text(c, lbl, M + 16, c.y + 19, { size: 8, bold: true, color: [255, 255, 255] });
  const sub = paidUp
    ? `Thank you - received ${usd(v.paid)}`
    : v.status === 'void'
      ? 'This invoice was cancelled'
      : v.overdue
        ? `${v.daysOverdue} day${v.daysOverdue === 1 ? '' : 's'} past due - was due ${longDate(inv.due)}`
        : `Due by ${longDate(inv.due)}`;
  text(c, sub, M + 16, c.y + 33, { size: 8.5, color: [226, 232, 240] });
  const big = paidUp ? usd(v.paid) : v.status === 'void' ? usd(0) : usd(Math.max(0, v.balance));
  text(c, big, PAGE_W - M - 16, c.y + 30, { size: 20, bold: true, color: [255, 255, 255], align: 'right' });
  c.y += 66;
}

function lineTable(c: Ctx, inv: SharedInvoice) {
  const X = { n: M + 8, desc: M + 30, cat: M + CW - 170, amt: PAGE_W - M - 8 };
  const descW = X.cat - X.desc - 12;

  const head = () => {
    c.pdf.setFillColor(241, 245, 249);
    c.pdf.rect(M, c.y, CW, 20, 'F');
    const y = c.y + 13;
    text(c, '#', X.n, y, { size: 7.5, bold: true, color: MUTED });
    text(c, 'DESCRIPTION', X.desc, y, { size: 7.5, bold: true, color: MUTED });
    text(c, 'CATEGORY', X.cat, y, { size: 7.5, bold: true, color: MUTED });
    text(c, 'AMOUNT', X.amt, y, { size: 7.5, bold: true, color: MUTED, align: 'right' });
    c.y += 20;
  };

  head();
  if (inv.lines.length === 0) {
    text(c, 'No line items on this invoice.', M + CW / 2, c.y + 22, { size: 9, color: LIGHT, align: 'center' });
    c.y += 40;
    return;
  }

  inv.lines.forEach((l, i) => {
    const title = wrap(c, l.description, descW, 9);
    const detailParts = [
      l.traveler,
      l.department,
      l.startDate ? shortRange(l.startDate, l.endDate) : '',
      l.nights ? `${l.nights} night${l.nights === 1 ? '' : 's'}` : '',
      l.quantity !== 1 ? `${l.quantity} x ${usd(l.unitAmount)}` : '',
    ].filter(Boolean) as string[];
    const detail = detailParts.length ? wrap(c, detailParts.join('  ·  '), descW, 7.5) : [];
    const rowH = 10 + title.length * 11 + detail.length * 10;
    ensure(c, rowH, head);
    if (i % 2 === 1) {
      c.pdf.setFillColor(...ZEBRA);
      c.pdf.rect(M, c.y, CW, rowH, 'F');
    }
    let y = c.y + 14;
    text(c, String(i + 1), X.n, y, { size: 8, color: LIGHT });
    for (const ln of title) {
      text(c, ln, X.desc, y, { size: 9, bold: true });
      y += 11;
    }
    for (const ln of detail) {
      text(c, ln, X.desc, y - 1, { size: 7.5, color: MUTED });
      y += 10;
    }
    text(c, l.category, X.cat, c.y + 14, { size: 8, color: SLATE });
    text(c, usd(l.amount), X.amt, c.y + 14, { size: 9, bold: true, align: 'right' });
    c.y += rowH;
    c.pdf.setDrawColor(...LINE);
    c.pdf.setLineWidth(0.5);
    c.pdf.line(M, c.y, PAGE_W - M, c.y);
  });
  c.y += 14;
}

function totals(c: Ctx, inv: SharedInvoice, v: InvoiceView) {
  const rows: { k: string; v: string; color?: RGB; bold?: boolean; italic?: boolean }[] = [
    { k: 'Subtotal', v: usd(inv.subtotal) },
    { k: 'Taxes & fees', v: 'Included in hotel rates', color: MUTED },
  ];
  if (v.lateFee > 0)
    rows.push({
      k: `Late fee (${lateFeeCountLabel(v).replace(/×/g, 'x')})`,
      v: usd(v.lateFee),
      color: RED,
    });
  else if (inv.lateFeeWaived) rows.push({ k: 'Late fee', v: 'Waived', color: GREEN });
  const payments = inv.payments ?? [];
  const needed = 24 + rows.length * 15 + 22 + payments.length * 14 + 30;
  ensure(c, needed);

  const x0 = PAGE_W - M - 236;
  const xr = PAGE_W - M - 8;
  let y = c.y + 4;
  for (const r of rows) {
    text(c, r.k, x0, y, { size: 9, color: SLATE });
    text(c, r.v, xr, y, { size: 9, bold: !r.color || r.color !== MUTED, color: r.color ?? INK, align: 'right' });
    y += 15;
  }
  c.pdf.setDrawColor(...INK);
  c.pdf.setLineWidth(1.2);
  c.pdf.line(x0, y - 6, PAGE_W - M, y - 6);
  y += 8;
  text(c, 'Total', x0, y, { size: 11, bold: true });
  text(c, usd(v.amountDue), xr, y, { size: 11, bold: true, align: 'right' });
  y += 16;
  for (const p of payments) {
    text(c, `Payment received ${longDate(p.receivedAt.slice(0, 10))}`, x0, y, { size: 8.5, color: GREEN });
    text(c, `-${usd(p.amount)}`, xr, y, { size: 8.5, bold: true, color: GREEN, align: 'right' });
    y += 14;
  }
  const balance = v.status === 'void' ? 0 : v.balance;
  c.pdf.setFillColor(...(v.overdue ? RED_BG : balance <= 0.005 ? GREEN_BG : ZEBRA));
  c.pdf.roundedRect(x0 - 8, y - 4, PAGE_W - M - x0 + 8, 22, 5, 5, 'F');
  const balColor = v.overdue ? RED : balance <= 0.005 ? GREEN : INK;
  text(c, balance < -0.005 ? 'Credit (overpaid)' : 'Balance due', x0, y + 11, { size: 10, bold: true, color: balColor });
  text(c, usd(Math.abs(balance) < 0.005 ? 0 : Math.abs(balance)), xr, y + 11, {
    size: 10,
    bold: true,
    color: balColor,
    align: 'right',
  });

  // Tax note on the left, aligned with the totals.
  const noteY = c.y + 4;
  text(c, 'No sales tax is added by HeyVacay.', M, noteY, { size: 8, bold: true, color: SLATE });
  const lines = wrap(
    c,
    `${TAX_NOTE}: every hotel price already includes all applicable taxes and fees, so the invoice total is the sum of your bookings.`,
    CW - 270,
    8
  );
  lines.forEach((ln, i) => text(c, ln, M, noteY + 12 + i * 10, { size: 8, color: MUTED }));

  c.y = y + 32;
}

function statusSection(c: Ctx, inv: SharedInvoice, v: InvoiceView) {
  const msgs: { s: string; color: RGB; bold?: boolean }[] = [];
  const pr = v.pendingReport;
  if (v.status === 'void' && inv.voided) {
    msgs.push({ s: `VOID - cancelled ${longDate(inv.voided.at.slice(0, 10))}: ${inv.voided.reason}.`, color: MUTED, bold: true });
  } else if (v.status === 'paid') {
    const last = v.lastReceipt;
    msgs.push({
      s: `Paid in full. ${usd(v.paid)} received${last ? ` - last payment ${longDate(last.receivedAt)}` : ''}${
        last?.method ? ` by ${last.method}` : ''
      }. Confirmed by HeyVacay.`,
      color: GREEN,
      bold: true,
    });
  } else if (pr) {
    msgs.push({
      s: `Payment reported ${longDate(pr.reportedAt.slice(0, 10))} by ${pr.reportedBy}: ${usd(pr.amount)} by ${pr.method}, sent ${longDate(pr.sentDate)}, memo "${pr.memo}". Awaiting HeyVacay confirmation.`,
      color: CYAN,
      bold: true,
    });
  } else if (v.overdue) {
    msgs.push({
      s: `This invoice is ${v.daysOverdue} day${v.daysOverdue === 1 ? '' : 's'} past due. Late fee per your contract: ${lateFeeRuleText(
        v.terms
      ).replace(/^N/, 'n')}${v.paid > 0 ? `; ${usd(v.paid)} has been received so far` : ''}.`,
      color: RED,
      bold: true,
    });
  } else if (v.status === 'partial') {
    msgs.push({ s: `Partially paid: ${usd(v.paid)} received, ${usd(v.balance)} remaining by ${longDate(inv.due)}.`, color: AMBER, bold: true });
  } else if (v.status === 'draft') {
    msgs.push({ s: `This billing period is still open. The invoice is issued on ${longDate(inv.issued)}.`, color: SLATE, bold: true });
  } else {
    msgs.push({ s: `Please pay ${usd(v.balance)} by ${longDate(inv.due)}.`, color: INK, bold: true });
  }
  if (v.rejectedReport && !pr && v.status !== 'paid') {
    msgs.push({
      s: `Your payment report of ${longDate(v.rejectedReport.sentDate)} could not be matched: ${v.rejectedReport.reviewNote ?? ''}`,
      color: RED,
    });
  }

  ensure(c, 40);
  label(c, 'Payment status', M, c.y);
  c.y += 13;
  for (const m of msgs) {
    for (const ln of wrap(c, m.s, CW, 9)) {
      ensure(c, 12);
      text(c, ln, M, c.y, { size: 9, bold: m.bold, color: m.color });
      c.y += 12;
    }
    c.y += 2;
  }
  c.y += 12;
}

function remittance(c: Ctx, inv: SharedInvoice) {
  ensure(c, 100);
  const top = c.y;
  c.pdf.setDrawColor(...LINE);
  c.pdf.setLineWidth(0.8);
  c.pdf.roundedRect(M, top, CW, 92, 8, 8, 'S');
  label(c, 'How to pay - ACH (direct deposit) only', M + 14, top + 18);
  const rows: [string, string][] = [
    ['Beneficiary', REMIT.entity],
    ['Bank', REMIT.bankName],
    ['Routing (ABA)', REMIT.routing],
    ['Account', REMIT.account],
  ];
  let y = top + 36;
  for (const [k, val] of rows) {
    text(c, k, M + 14, y, { size: 8.5, color: MUTED });
    text(c, val, M + 110, y, { size: 8.5, bold: true });
    y += 14;
  }
  const rx = M + CW / 2 + 10;
  text(c, 'Memo / reference', rx, top + 36, { size: 8.5, color: MUTED });
  text(c, inv.number, rx + 92, top + 36, { size: 8.5, bold: true, color: CYAN });
  text(c, 'Remit to', rx, top + 50, { size: 8.5, color: MUTED });
  text(c, `${REMIT.addressLines[0]}`, rx + 92, top + 50, { size: 8.5 });
  text(c, `${REMIT.addressLines[1]}`, rx + 92, top + 62, { size: 8.5 });
  text(c, 'Questions', rx, top + 78, { size: 8.5, color: MUTED });
  text(c, `${REMIT.email} - ${REMIT.phone}`, rx + 92, top + 78, { size: 8.5 });
  c.y = top + 106;

  if (inv.notes) {
    ensure(c, 30);
    label(c, 'Notes', M, c.y);
    c.y += 12;
    for (const ln of wrap(c, inv.notes, CW, 8.5)) {
      ensure(c, 11);
      text(c, ln, M, c.y, { size: 8.5, color: SLATE });
      c.y += 11;
    }
  }
}

function footer(c: Ctx, inv: SharedInvoice) {
  const pages = c.pdf.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    c.pdf.setPage(p);
    c.pdf.setDrawColor(...LINE);
    c.pdf.setLineWidth(0.5);
    c.pdf.line(M, PAGE_H - 40, PAGE_W - M, PAGE_H - 40);
    text(c, `${REMIT.entity} · ${REMIT.web} · ${REMIT.email} · ${TAX_NOTE}`, M, PAGE_H - 26, {
      size: 7.5,
      color: LIGHT,
    });
    text(c, `${inv.number} · Page ${p} of ${pages}`, PAGE_W - M, PAGE_H - 26, {
      size: 7.5,
      color: LIGHT,
      align: 'right',
    });
  }
}

/** Build the invoice PDF document. */
export function buildInvoicePdf(inv: SharedInvoice, now: number = Date.now()): jsPDF {
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
  pdf.setProperties({
    title: `Invoice ${inv.number}`,
    subject: `HeyVacay invoice ${inv.number} for ${inv.billTo?.name ?? ''}`,
    author: REMIT.entity,
    creator: 'HeyVacay Enterprise',
  });
  const v = viewInvoice(inv, now);
  // Due date + terms recomputed from the company's payment terms.
  inv = v.inv;
  const c: Ctx = { pdf, y: 0 };
  header(c, inv, v);
  parties(c, inv);
  amountBanner(c, inv, v);
  lineTable(c, inv);
  totals(c, inv, v);
  statusSection(c, inv, v);
  remittance(c, inv);
  footer(c, inv);
  return pdf;
}

export function invoiceFileName(inv: SharedInvoice): string {
  const who = (inv.billTo?.name || 'invoice')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `HeyVacay-${inv.number}-${who}.pdf`;
}

/** Generate and download the invoice PDF. */
export function downloadInvoicePdf(inv: SharedInvoice): void {
  buildInvoicePdf(inv).save(invoiceFileName(inv));
}
