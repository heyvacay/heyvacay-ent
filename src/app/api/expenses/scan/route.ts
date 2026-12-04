import { NextResponse } from 'next/server';
import { RECEIPT_OCR, VERYFI } from '@/lib/config.server';
import { requireAccess } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Diagnostic: GET /api/expenses/scan shows whether the OCR keys actually
 * reached this running container (no secrets are exposed). If veryfi.configured
 * is false, the VERYFI_* env vars aren't on the ENT task yet — add them to the
 * ENT service's secret and wire the task, then redeploy.
 */
export async function GET() {
  return NextResponse.json({
    veryfi: { configured: VERYFI.live, base: VERYFI.base, minConfidence: MIN_SCAN_CONFIDENCE },
    generic: { configured: RECEIPT_OCR.live },
  });
}

/**
 * Receipt OCR. The client sends the photographed / uploaded receipt as a data
 * URL; we return the merchant, total, date, category AND every line item
 * (description, quantity, unit price, line total, per-line confidence) plus
 * subtotal / tax / tip, so the expense is itemized automatically.
 *
 * When a receipt-OCR provider is configured (RECEIPT_OCR_*), we proxy it with
 * the same keys-live-in-the-backend pattern as the rest of the app. Without a
 * key we derive a stable, plausible result from the image bytes so the feature
 * is fully usable in the demo — the same receipt always reads the same way.
 */

const MERCHANTS = [
  { merchant: 'Blue Bottle Coffee', category: 'Meals', base: 12 },
  { merchant: 'Uber', category: 'Ground transport', base: 24 },
  { merchant: 'Marriott', category: 'Lodging', base: 240 },
  { merchant: 'Delta Air Lines', category: 'Airfare', base: 380 },
  { merchant: 'Shake Shack', category: 'Meals', base: 18 },
  { merchant: 'Hertz', category: 'Ground transport', base: 96 },
  { merchant: 'Office Depot', category: 'Supplies', base: 42 },
  { merchant: 'The Standard Hotel', category: 'Lodging', base: 310 },
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

/** Our expense categories — sent to Veryfi so it categorizes into them directly. */
const CATEGORIES = ['Meals', 'Ground transport', 'Lodging', 'Airfare', 'Supplies', 'Other'];

/** Map whatever category Veryfi returns onto ours. */
function mapCategory(raw: unknown): string {
  const c = String(raw ?? '').toLowerCase();
  const exact = CATEGORIES.find((x) => x.toLowerCase() === c);
  if (exact) return exact;
  if (/meal|food|restaurant|dining|entertain|coffee|bar/.test(c)) return 'Meals';
  if (/taxi|uber|lyft|ride|car|parking|fuel|gas|transport|train|rail|toll|mileage/.test(c)) return 'Ground transport';
  if (/hotel|lodg|accommod/.test(c)) return 'Lodging';
  if (/air|flight/.test(c)) return 'Airfare';
  if (/office|suppl|equipment|software|computer/.test(c)) return 'Supplies';
  return 'Other';
}

/**
 * Veryfi returns plain values, or — with confidence_details on — objects like
 * { value, score, ocr_score }. Read either shape.
 */
function val(x: unknown): unknown {
  if (x && typeof x === 'object' && 'value' in (x as Record<string, unknown>))
    return (x as Record<string, unknown>).value;
  return x;
}
function score(x: unknown): number | undefined {
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    const s = Number(o.score ?? o.ocr_score);
    if (Number.isFinite(s) && s > 0) return Math.min(1, s);
  }
  return undefined;
}
const numOrNull = (x: unknown): number | null => {
  const v = val(x);
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Minimum Veryfi confidence (0–1) to trust a scan. Below it we don't fill the
 * form — the traveler is asked to re-upload a clearer photo. Veryfi's own
 * guidance: field scores under ~0.8 are unstable, document OCR under ~0.92 may
 * be corrupted; 0.88 sits between. Override with VERYFI_MIN_CONFIDENCE
 * (accepts 0.88 or 88).
 */
const MIN_SCAN_CONFIDENCE = (() => {
  const raw = Number(process.env.VERYFI_MIN_CONFIDENCE);
  if (!Number.isFinite(raw) || raw <= 0) return 0.88;
  const v = raw > 1 ? raw / 100 : raw;
  return Math.min(0.99, Math.max(0.5, v));
})();

export interface ScannedLine {
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  confidence?: number;
}

/** Turn a Veryfi document into our itemized scan result. */
function fromVeryfi(d: Record<string, unknown>) {
  const vendor = (val(d.vendor) ?? {}) as Record<string, unknown>;
  const merchant = String(val(vendor.name) ?? val(vendor.raw_name) ?? '').trim();
  const total = numOrNull(d.total);
  const subtotal = numOrNull(d.subtotal);
  const tax = numOrNull(d.tax);
  const tip = numOrNull(d.tip);
  // Other printed charges (+) and discounts (−) that sit between subtotal and total.
  const extras = ['shipping', 'insurance', 'service_charge', 'fees', 'rounding']
    .map((k) => numOrNull(d[k]) ?? 0)
    .reduce((s, n) => s + n, 0);
  const discount = Math.abs(numOrNull(d.discount) ?? 0);

  const rawLines = Array.isArray(d.line_items) ? (d.line_items as Record<string, unknown>[]) : [];
  const lines: ScannedLine[] = [];
  let lineDiscounts = 0;
  for (const li of rawLines) {
    const type = String(val(li.type) ?? '').toLowerCase();
    const description = String(val(li.description) ?? val(li.text) ?? val(li.full_description) ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const qtyRaw = numOrNull(li.quantity);
    const quantity = qtyRaw && qtyRaw > 0 ? qtyRaw : 1;
    const price = numOrNull(li.price);
    let lineTotal = numOrNull(li.total);
    if (lineTotal == null && price != null) lineTotal = r2(price * quantity);
    if (lineTotal == null) continue; // nothing priced on this line — skip it
    // Discount lines come back positive on some receipts; make them negative.
    if (type === 'discount' && lineTotal > 0) lineTotal = -lineTotal;
    if (type === 'discount') lineDiscounts += Math.abs(lineTotal);
    const unitPrice = price != null ? price : r2(lineTotal / quantity);
    const conf = [score(li.total), score(li.description), score(li.price)].filter(
      (n): n is number => n != null
    );
    lines.push({
      description: description || (type === 'discount' ? 'Discount' : 'Item'),
      quantity,
      unitPrice: r2(unitPrice),
      total: r2(lineTotal),
      confidence: conf.length ? Math.min(...conf) : undefined,
    });
  }
  // A document-level discount that isn't already an item line becomes an adjustment.
  const adjustments = r2(extras - (lineDiscounts > 0 ? 0 : discount));
  // Confidence of the fields the expense hinges on, plus Veryfi's whole-page
  // OCR score when present (meta.ocr_score) — a blurry photo drags it down.
  const meta = (val(d.meta) ?? {}) as Record<string, unknown>;
  const pageOcr = Number(val(meta.ocr_score));
  const fieldConf = [
    score(d.total),
    score(vendor.name),
    score(d.date),
    Number.isFinite(pageOcr) && pageOcr > 0 ? Math.min(1, pageOcr) : undefined,
  ].filter((n): n is number => n != null);
  const sum = r2(lines.reduce((s, l) => s + l.total, 0));
  const computed = r2(sum + (tax ?? 0) + (tip ?? 0) + adjustments);
  return {
    merchant,
    amount: total ?? 0,
    total: total ?? 0,
    subtotal,
    tax,
    tip,
    adjustments: adjustments || null,
    currency: String(val(d.currency_code) ?? 'USD') || 'USD',
    date: String(val(d.date) ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10),
    category: mapCategory(val(d.category)),
    lineItems: lines,
    confidence: fieldConf.length ? Math.min(...fieldConf) : undefined,
    /** Server-side cross-check, so the client can flag it before the user even looks. */
    reconciled: lines.length > 0 && total != null ? Math.abs(computed - total) <= 0.02 : null,
  };
}

export async function POST(req: Request) {
  // Same tenant rules as the other company routes (signed-in user must belong
  // to the company in x-hv-company-id; paid OCR isn't open to anyone on the web).
  const access = await requireAccess({});
  if (!access.ok) return access.response;
  let body: { image?: string; filename?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const image = body.image || '';
  if (!image) return NextResponse.json({ error: 'image required' }, { status: 400 });

  // Why the Veryfi path didn't return a result (surfaced to the client so a
  // misconfigured key isn't silently masked by the demo fallback).
  let veryfiError: string | null = VERYFI.live ? null : 'not configured';

  // Veryfi provider path (our standard receipt-OCR provider). Veryfi accepts a
  // base64 payload with the data-URL prefix stripped; map its response to the
  // fields the expense form autopopulates.
  if (VERYFI.live) {
    try {
      const base64 = image.includes(',') ? image.slice(image.indexOf(',') + 1) : image;
      const res = await fetch(`${VERYFI.base}/documents/`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'CLIENT-ID': VERYFI.clientId,
          AUTHORIZATION: `apikey ${VERYFI.username}:${VERYFI.apiKey}`,
        },
        body: JSON.stringify({
          file_data: base64,
          file_name: body.filename || 'receipt.jpg',
          // Accuracy over speed: full processing (no boost), per-field
          // confidence scores, and our own category list.
          boost_mode: false,
          confidence_details: true,
          categories: CATEGORIES,
          auto_delete: false,
        }),
        cache: 'no-store',
      });
      if (res.ok) {
        const d = await res.json().catch(() => null);
        const out = d && typeof d === 'object' ? fromVeryfi(d as Record<string, unknown>) : null;
        if (out && (out.merchant || out.amount || out.lineItems.length)) {
          // Not confident enough to trust: don't hand back values to autofill —
          // ask for a clearer photo instead.
          if (out.confidence != null && out.confidence < MIN_SCAN_CONFIDENCE) {
            return NextResponse.json({
              source: 'veryfi',
              lowConfidence: true,
              confidence: out.confidence,
              minConfidence: MIN_SCAN_CONFIDENCE,
            });
          }
          return NextResponse.json({ ...out, source: 'veryfi', minConfidence: MIN_SCAN_CONFIDENCE });
        }
        veryfiError = 'empty result';
      } else {
        const text = await res.text().catch(() => '');
        veryfiError = `HTTP ${res.status} ${text.slice(0, 160)}`.trim();
      }
    } catch (e) {
      veryfiError = `request failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 180);
    }
  }

  // Generic provider path (RECEIPT_OCR_*).
  if (RECEIPT_OCR.live) {
    try {
      const res = await fetch(`${RECEIPT_OCR.base}/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${RECEIPT_OCR.apiKey}`,
        },
        body: JSON.stringify({ image }),
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.merchant || data?.amount) {
          return NextResponse.json({
            merchant: data.merchant ?? '',
            amount: Number(data.amount) || 0,
            date: data.date ?? new Date().toISOString().slice(0, 10),
            category: mapCategory(data.category),
            lineItems: Array.isArray(data.lineItems) ? data.lineItems : [],
            subtotal: data.subtotal ?? null,
            tax: data.tax ?? null,
            tip: data.tip ?? null,
            source: 'ocr',
          });
        }
      }
    } catch {
      /* fall through to deterministic parse */
    }
  }

  // Deterministic fallback keyed off the image bytes — same receipt, same read.
  const seed = hash((body.filename || '') + image.slice(0, 512) + image.length);
  const m = MERCHANTS[seed % MERCHANTS.length];
  const cents = (seed % 90) + 10;
  const amount = Math.round((m.base + (seed % 60)) * 100 + cents) / 100;
  const dayOffset = seed % 14; // within the last two weeks
  const d = new Date();
  d.setDate(d.getDate() - dayOffset);
  return NextResponse.json({
    merchant: m.merchant,
    amount,
    date: d.toISOString().slice(0, 10),
    category: m.category,
    // No OCR ran — never invent items. The client opens an empty itemized
    // editor and asks the user to enter what's on the receipt.
    lineItems: [],
    source: 'demo',
    veryfiError,
  });
}
