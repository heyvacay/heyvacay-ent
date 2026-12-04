/**
 * Demo invoices for the seeded demo company (Northwind Robotics), covering every
 * state the Invoice Center and Nova handle: paid, paid in installments, open,
 * overdue, partially paid + overdue, payment reported (with proof), and deleted.
 *
 * Dates are relative to "now" so the overdue ones stay overdue whenever the
 * demo is opened. Seeded once per company by /api/workspace/invoices (a seed
 * marker stops it re-seeding after people act on them).
 */
import {
  REMIT,
  addDaysISO,
  isoDate,
  sumLines,
  type InvoiceLineItem,
  type InvoiceTerms,
  type SharedInvoice,
} from './sharedInvoices';

export const DEMO_INVOICE_COMPANIES = new Set(['co_northwind']);

/** The demo company's "signed contract" terms: Net 30, overdue amounts accrue
 *  1.5% per 30 days (the MSA's interest clause). Real companies get NO late
 *  fee until HeyVacay staff enter their contract's terms in Nova. */
export const DEMO_INVOICE_TERMS: InvoiceTerms = {
  dueDays: 30,
  lateFeePct: 1.5,
  lateFeeInterval: 'month',
  graceDays: 0,
  note: 'Demo contract — 1.5% per month on overdue amounts',
};

type L = Omit<InvoiceLineItem, 'id' | 'quantity' | 'unitAmount' | 'amount'> & { amount: number };

function lines(prefix: string, rows: L[]): InvoiceLineItem[] {
  return rows.map((r, i) => ({
    ...r,
    id: `${prefix}_${i + 1}`,
    quantity: 1,
    unitAmount: r.amount,
  }));
}

function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

function monthBounds(period: string): { start: string; end: string } {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${period}-01`, end: `${period}-${String(last).padStart(2, '0')}` };
}

/**
 * A small, realistic "bank confirmation" PDF used as the demo proof of payment.
 * (A PDF, not an SVG: proof files are restricted to PDF/PNG/JPEG/WebP because
 * an SVG can carry script.) Hand-built single-page PDF with Helvetica text.
 */
function proofPdf(o: { amount: string; ref: string; date: string; from: string }): string {
  const ascii = (t: string) => t.replace(/[^\x20-\x7e]/g, '*').replace(/([()\\])/g, '\\$1');
  const lines: [number, number, string][] = [
    [18, 760, 'ACH Transfer Confirmation'],
    [12, 720, 'Status: Completed'],
    [12, 700, `Amount: ${o.amount}`],
    [12, 680, `From account: ${o.from}`],
    [12, 660, `Beneficiary: ${REMIT.entity} **${REMIT.account.slice(-4)}`],
    [12, 640, `Memo / reference: ${o.ref}`],
    [12, 620, `Sent: ${o.date}`],
    [9, 590, 'Fed reference 20261123MMQFMP2K000417 - Keep this confirmation for your records.'],
  ];
  const stream = lines.map(([size, y, t]) => `BT /F1 ${size} Tf 56 ${y} Td (${ascii(t)}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return `data:application/pdf;base64,${btoa(pdf)}`;
}

export function buildDemoInvoices(
  companyId: string,
  now: number = Date.now()
): { invoices: SharedInvoice[]; proofs: { id: string; dataUrl: string }[] } {
  const T = isoDate(now);
  const at = (offsetDays: number, hhmm = '10:00') => `${addDaysISO(T, offsetDays)}T${hhmm}`;
  const iso = (offsetDays: number, hhmm = '10:00') =>
    new Date(`${addDaysISO(T, offsetDays)}T${hhmm}:00`).toISOString();
  const billTo = {
    name: 'Northwind Robotics, Inc.',
    attn: 'Nadia Khan, VP Finance',
    email: 'ap@northwind.co',
    address: '500 Howard St, Suite 300\nSan Francisco, CA 94105',
  };
  const sys = 'HeyVacay billing';

  const base = (
    o: Partial<SharedInvoice> & Pick<SharedInvoice, 'id' | 'number' | 'kind' | 'issued' | 'due' | 'lines'>
  ): SharedInvoice => {
    const total = sumLines(o.lines);
    const createdAt = new Date(`${o.issued}T09:00:00`).toISOString();
    return {
      companyId,
      billTo,
      terms: 'Net 30',
      subtotal: total,
      total,
      reports: [],
      payments: [],
      createdBy: sys,
      createdAt,
      updatedAt: createdAt,
      rev: 1,
      audit: [{ at: createdAt, by: sys, side: 'system', action: 'Invoice generated' }],
      ...o,
    };
  };

  const period = (offsetDays: number) => {
    const p = monthKey(addDaysISO(T, offsetDays));
    const b = monthBounds(p);
    return { period: p, periodStart: b.start, periodEnd: b.end };
  };

  /* 1 — paid on time, three months ago */
  const p1 = period(-120);
  const inv1 = base({
    id: 'inv_demo_1',
    kind: 'period',
    ...p1,
    number: `HV-${p1.period.replace('-', '')}`,
    issued: addDaysISO(T, -115),
    due: addDaysISO(T, -85),
    lines: lines('d1', [
      { category: 'Flight', description: 'AUS → ORD · United · Economy', traveler: 'Nadia Khan', department: 'Finance', startDate: addDaysISO(T, -128), endDate: addDaysISO(T, -125), amount: 486 },
      { category: 'Hotel', description: 'The Langham, Chicago · King', traveler: 'Nadia Khan', department: 'Finance', startDate: addDaysISO(T, -128), endDate: addDaysISO(T, -125), nights: 3, amount: 1134 },
      { category: 'Flight', description: 'SFO → SEA · Alaska · Economy', traveler: 'Dana Ruiz', department: 'Sales', startDate: addDaysISO(T, -110), endDate: addDaysISO(T, -108), amount: 312 },
      { category: 'Hotel', description: 'Thompson Seattle · Queen', traveler: 'Dana Ruiz', department: 'Sales', startDate: addDaysISO(T, -110), endDate: addDaysISO(T, -108), nights: 2, amount: 698 },
    ]),
  });
  inv1.reports = [
    { id: 'rep_d1', reportedBy: 'Nadia Khan', reportedByEmail: 'nadia@northwind.co', reportedAt: iso(-88, '15:12'), method: 'ACH', memo: `${inv1.number} Northwind`, amount: inv1.total, sentDate: addDaysISO(T, -88), status: 'confirmed', reviewedBy: 'Danil B.', reviewedAt: iso(-86, '09:40') },
  ];
  inv1.payments = [
    { id: 'pay_d1', receivedAt: at(-86, '09:14'), amount: inv1.total, comments: 'ACH matched in Chase — memo correct.', confirmedBy: 'Danil B.', confirmedAt: iso(-86, '09:40'), reportId: 'rep_d1', method: 'ACH', memo: `${inv1.number} Northwind` },
  ];
  inv1.audit.push(
    { at: iso(-88, '15:12'), by: 'Nadia Khan', side: 'customer', action: 'Payment reported', detail: `ACH · memo “${inv1.number} Northwind”` },
    { at: iso(-86, '09:40'), by: 'Danil B.', side: 'heyvacay', action: 'Payment confirmed', detail: 'paid in full' }
  );

  /* 2 — paid in two installments */
  const p2 = period(-90);
  const inv2 = base({
    id: 'inv_demo_2',
    kind: 'period',
    ...p2,
    number: `HV-${p2.period.replace('-', '')}`,
    issued: addDaysISO(T, -84),
    due: addDaysISO(T, -54),
    lines: lines('d2', [
      { category: 'Flight', description: 'JFK → LHR · Delta · Premium economy', traveler: 'Marcus Bell', department: 'Sales', startDate: addDaysISO(T, -80), endDate: addDaysISO(T, -73), amount: 1684 },
      { category: 'Hotel', description: 'citizenM London Shoreditch · Double', traveler: 'Marcus Bell', department: 'Sales', startDate: addDaysISO(T, -80), endDate: addDaysISO(T, -73), nights: 7, amount: 1792 },
      { category: 'Car rental', description: 'Hertz · Compact', traveler: 'Leo Fontaine', department: 'Engineering', startDate: addDaysISO(T, -70), endDate: addDaysISO(T, -67), amount: 214 },
    ]),
  });
  const half = 2000;
  inv2.payments = [
    { id: 'pay_d2a', receivedAt: at(-58, '11:02'), amount: half, comments: 'First installment by ACH, per AP schedule.', confirmedBy: 'Danil B.', confirmedAt: iso(-58, '11:30'), method: 'ACH', memo: `${inv2.number} part 1` },
    { id: 'pay_d2b', receivedAt: at(-55, '16:45'), amount: inv2.total - half, comments: 'Balance received — invoice closed.', confirmedBy: 'Danil B.', confirmedAt: iso(-55, '17:05'), method: 'ACH', memo: `${inv2.number} part 2` },
  ];
  inv2.audit.push(
    { at: iso(-58, '11:30'), by: 'Danil B.', side: 'heyvacay', action: 'Payment confirmed', detail: `$${half.toLocaleString()} received · partial` },
    { at: iso(-55, '17:05'), by: 'Danil B.', side: 'heyvacay', action: 'Payment confirmed', detail: 'paid in full' }
  );

  /* 3 — deleted (duplicate) */
  const inv3 = base({
    id: 'inv_demo_3',
    kind: 'manual',
    number: 'INV-0001',
    terms: 'Net 30',
    issued: addDaysISO(T, -50),
    due: addDaysISO(T, -20),
    createdBy: 'Priya N.',
    lines: lines('d3', [
      { category: 'Airline incurred charges', description: 'United change fee — SFO → JFK (Marcus Bell)', amount: 150 },
    ]),
  });
  inv3.voided = {
    by: 'Danil B.',
    at: iso(-49, '10:20'),
    reasonCode: 'duplicate',
    reason: 'Duplicate invoice',
    detail: 'Fee was already billed on INV-0002 together with the other change fees.',
  };
  inv3.audit = [
    { at: iso(-50, '09:00'), by: 'Priya N.', side: 'heyvacay', action: 'Invoice created', detail: '1 line item · $150.00' },
    { at: iso(-49, '10:20'), by: 'Danil B.', side: 'heyvacay', action: 'Invoice deleted', detail: 'Duplicate invoice — Fee was already billed on INV-0002.' },
  ];

  /* 4 — partially paid and now overdue */
  const inv4 = base({
    id: 'inv_demo_4',
    kind: 'manual',
    number: 'INV-0002',
    terms: 'Net 30',
    issued: addDaysISO(T, -42),
    due: addDaysISO(T, -12),
    createdBy: 'Danil B.',
    notes: 'Airline change fees and hotel incidentals from the Q3 roadshow.',
    lines: lines('d4', [
      { category: 'Airline incurred charges', description: 'United change fee — SFO → JFK', traveler: 'Marcus Bell', amount: 150 },
      { category: 'Airline incurred charges', description: 'Delta same-day change — JFK → BOS', traveler: 'Dana Ruiz', amount: 75 },
      { category: 'Hotel incurred charges', description: 'The Standard, New York — room service & parking', traveler: 'Marcus Bell', amount: 268.4 },
      { category: 'Hotel incurred charges', description: 'Kimpton Boston — late checkout', traveler: 'Dana Ruiz', amount: 95 },
      { category: 'Support charges', description: 'After-hours rebooking assistance (2 calls)', amount: 120 },
    ]),
  });
  inv4.payments = [
    { id: 'pay_d4', receivedAt: at(-15, '13:20'), amount: 300, comments: 'Partial ACH payment; customer to send the remainder.', confirmedBy: 'Danil B.', confirmedAt: iso(-15, '13:31'), method: 'ACH' },
  ];
  inv4.audit = [
    { at: iso(-42, '09:00'), by: 'Danil B.', side: 'heyvacay', action: 'Invoice created', detail: '5 line items' },
    { at: iso(-15, '13:31'), by: 'Danil B.', side: 'heyvacay', action: 'Payment confirmed', detail: '$300.00 received · partial' },
  ];

  /* 5 — overdue booking invoice (no payment yet) */
  const p5 = period(-45);
  const inv5 = base({
    id: 'inv_demo_5',
    kind: 'period',
    ...p5,
    number: `HV-${p5.period.replace('-', '')}`,
    issued: addDaysISO(T, -46),
    due: addDaysISO(T, -16),
    lines: lines('d5', [
      { category: 'Flight', description: 'SFO → JFK · United · Economy', traveler: 'Marcus Bell', department: 'Sales', startDate: addDaysISO(T, -48), endDate: addDaysISO(T, -45), amount: 716 },
      { category: 'Hotel', description: 'The Standard, New York · King', traveler: 'Marcus Bell', department: 'Sales', startDate: addDaysISO(T, -48), endDate: addDaysISO(T, -45), nights: 3, amount: 1096 },
      { category: 'Flight', description: 'AUS → DEN · Southwest · Economy', traveler: 'Priya Shah', department: 'Engineering', startDate: addDaysISO(T, -40), endDate: addDaysISO(T, -37), amount: 288 },
      { category: 'Hotel', description: 'The Crawford Hotel, Denver · Queen', traveler: 'Priya Shah', department: 'Engineering', startDate: addDaysISO(T, -40), endDate: addDaysISO(T, -37), nights: 3, amount: 912 },
      { category: 'Hotel', description: 'Hotel Emma, San Antonio · King', traveler: 'Danil Admin', department: 'Operations', startDate: addDaysISO(T, -36), endDate: addDaysISO(T, -34), nights: 2, amount: 744 },
    ]),
  });

  /* 6 — payment reported, awaiting confirmation (with proof) */
  const inv6 = base({
    id: 'inv_demo_6',
    kind: 'manual',
    number: 'INV-0003',
    terms: 'Net 14',
    issued: addDaysISO(T, -20),
    due: addDaysISO(T, -6),
    createdBy: 'Danil B.',
    poNumber: 'PO-4821',
    notes: 'Team offsite — group hotel block deposit.',
    lines: lines('d6', [
      { category: 'Travel booking', description: 'Group block deposit — Hotel Van Zandt, Austin (12 rooms)', startDate: addDaysISO(T, 30), endDate: addDaysISO(T, 33), nights: 3, amount: 3480 },
      { category: 'Travel booking', description: 'Welcome dinner deposit — Comedor, Austin (24 guests)', startDate: addDaysISO(T, 30), endDate: addDaysISO(T, 30), amount: 640 },
    ]),
  });
  const proofId = 'proof_demo_6';
  const proofUrl = proofPdf({
    amount: `$${inv6.total.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
    ref: `${inv6.number} PO-4821`,
    date: addDaysISO(T, -7),
    from: 'Northwind Robotics ••9921',
  });
  inv6.reports = [
    {
      id: 'rep_d6',
      reportedBy: 'Nadia Khan',
      reportedByEmail: 'nadia@northwind.co',
      reportedAt: iso(-1, '16:48'),
      method: 'ACH',
      memo: `${inv6.number} PO-4821`,
      amount: inv6.total,
      sentDate: addDaysISO(T, -7),
      note: 'Sent from our operating account last week — confirmation attached.',
      proof: { id: proofId, name: 'chase-ach-confirmation.pdf', type: 'application/pdf', size: Math.round((proofUrl.length * 3) / 4) },
      status: 'pending',
    },
  ];
  inv6.audit = [
    { at: iso(-20, '09:00'), by: 'Danil B.', side: 'heyvacay', action: 'Invoice created', detail: '2 line items' },
    { at: iso(-1, '16:48'), by: 'Nadia Khan', side: 'customer', action: 'Payment reported', detail: `ACH · memo “${inv6.number} PO-4821” · proof attached` },
  ];

  /* 7 — current month, open (not yet due) */
  const p7 = period(-10);
  const inv7 = base({
    id: 'inv_demo_7',
    kind: 'period',
    ...p7,
    number: `HV-${p7.period.replace('-', '')}`,
    issued: addDaysISO(T, -2),
    due: addDaysISO(T, 28),
    lines: lines('d7', [
      { category: 'Flight', description: 'SEA → AUS · Alaska · Economy', traveler: 'Priya Shah', department: 'Engineering', startDate: addDaysISO(T, 9), endDate: addDaysISO(T, 12), amount: 423 },
      { category: 'Flight', description: 'JFK → LHR · Delta · Economy', traveler: 'Leo Fontaine', department: 'Engineering', startDate: addDaysISO(T, 24), endDate: addDaysISO(T, 30), amount: 1003 },
      { category: 'Hotel', description: 'The Hoxton, Holborn · Cosy room', traveler: 'Leo Fontaine', department: 'Engineering', startDate: addDaysISO(T, 24), endDate: addDaysISO(T, 30), nights: 6, amount: 1458 },
    ]),
  });

  return {
    invoices: [inv1, inv2, inv3, inv4, inv5, inv6, inv7],
    proofs: [{ id: proofId, dataUrl: proofUrl }],
  };
}
