import { NextResponse } from 'next/server';
import {
  loadCollection,
  loadCollectionItem,
  loadRecord,
  loadWorkspace,
  putCollectionItem,
} from '@/lib/workspaceStore.server';
import {
  applyInvoiceOp,
  buildPeriodInvoices,
  DEFAULT_INVOICE_TERMS,
  InvoiceOpError,
  normalizeTerms,
  type InvoiceActor,
  type InvoiceOp,
  type InvoiceTerms,
  type SharedInvoice,
} from '@/lib/sharedInvoices';
import { buildDemoInvoices, DEMO_INVOICE_COMPANIES, DEMO_INVOICE_TERMS } from '@/lib/invoiceSeed';
import {
  customerChangeViolation,
  guardInvoiceOp,
  sanitizeTerms,
  storable,
  type InvoiceCallerRole,
} from '@/lib/invoiceGuard';
import { companyTimeZone } from '@/lib/dates';
import { authorizeCompany, requireAccess } from '@/lib/auth/tenant.server';
import { validateProofDataUrl } from '@/lib/files/proofFile';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Shared invoices — one source of truth for Enterprise (customer) and Nova
 * (HeyVacay). Stored in the company's workspace partition under `invoice#<id>`;
 * proof-of-payment files live in a sibling partition (`<companyId>#invproof`,
 * `proof#<id>`) so polling the invoice list stays light.
 *
 *   GET  ?companyId=…              → { invoices, terms }
 *   GET  ?companyIds=a,b,c         → { byCompany: { a: [...], … }, termsByCompany }
 *   GET  ?companyId=…&proofId=…    → { proof: { dataUrl, type } }  (PDF/PNG/JPEG/WebP only)
 *   GET  ?companyId=…&proofId=…&raw=1[&download=1] → the file itself, with a
 *        safe Content-Type, nosniff, a sandboxing CSP and Content-Disposition
 *   POST { companyId, invoiceId, op, actor } → { invoice }
 *   POST { companyId, action: 'set_terms', terms, actor } → { terms }   (HeyVacay staff only)
 *
 * Payment terms (Net N, late fee %, interval, grace days) are per company, set
 * by HeyVacay staff from the signed contract, stored at `invoiceterms#root`,
 * and attached to every invoice returned (`companyTerms`) so due dates and late
 * fees are computed from them everywhere. Default: Net 30, no late fee.
 *
 * Field-level rules (what a customer may change) live in src/lib/invoiceGuard.ts.
 *
 * Customer-side writes (report a payment) need a company ADMIN when signed in;
 * a signed-in customer can never act as HeyVacay.
 *
 * Writes are OPERATIONS applied to the latest stored record (never a blind
 * overwrite), so a customer reporting a payment and a rep confirming one can't
 * clobber each other.
 */

const PREFIX = 'invoice';
const PROOF_PREFIX = 'proof';
const proofPk = (companyId: string) => `${companyId}#invproof`;
/** Data URL cap (~300 KB file) — keeps each item well under DynamoDB's 400 KB. */
const MAX_PROOF_CHARS = 420_000;

/* Serialize writes per company inside this process (read-modify-write). */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  locks.set(
    key,
    run.finally(() => {
      if (locks.get(key) === run) locks.delete(key);
    })
  );
  return run;
}

async function maybeSeed(companyId: string): Promise<void> {
  if (!DEMO_INVOICE_COMPANIES.has(companyId)) return;
  const marker = await loadRecord(companyId, 'invoiceseed');
  if (marker) return;
  await withLock(companyId, async () => {
    if (await loadRecord(companyId, 'invoiceseed')) return;
    const existing = await loadCollection<SharedInvoice>(companyId, PREFIX);
    if (existing.length === 0) {
      const { invoices, proofs } = buildDemoInvoices(companyId);
      for (const p of proofs) await putCollectionItem(proofPk(companyId), PROOF_PREFIX, p.id, p);
      for (const inv of invoices) await putCollectionItem(companyId, PREFIX, inv.id, inv);
    }
    await putCollectionItem(companyId, 'invoiceseed', 'root', { at: new Date().toISOString() });
  });
}

const TERMS_PREFIX = 'invoiceterms';

/** The company's payment terms (staff-set), else the demo's, else the defaults. */
async function termsFor(companyId: string): Promise<InvoiceTerms> {
  const stored = await loadCollectionItem<InvoiceTerms>(companyId, TERMS_PREFIX, 'root').catch(() => null);
  if (stored) return normalizeTerms(stored);
  return DEMO_INVOICE_COMPANIES.has(companyId) ? { ...DEMO_INVOICE_TERMS } : { ...DEFAULT_INVOICE_TERMS };
}

const withTerms = (list: SharedInvoice[], terms: InvoiceTerms) =>
  list.map((inv) => ({ ...inv, companyTerms: terms }));

async function listFor(companyId: string, seed: boolean): Promise<SharedInvoice[]> {
  if (seed) await maybeSeed(companyId);
  const [list, terms] = await Promise.all([loadCollection<SharedInvoice>(companyId, PREFIX), termsFor(companyId)]);
  return withTerms(list, terms);
}

/** The server's own version of a booking-period invoice, from stored bookings. */
async function rebuildPeriodInvoice(
  companyId: string,
  invoiceId: string,
  billTo: SharedInvoice['billTo'] | undefined,
  terms: InvoiceTerms
): Promise<SharedInvoice | null> {
  const ws = await loadWorkspace(companyId).catch(() => null);
  const st = ws?.state;
  if (!st?.bookings?.length) return null;
  const users = new Map((st.users ?? []).map((u) => [u.id, u.name]));
  const all = buildPeriodInvoices({
    companyId,
    bookings: st.bookings,
    userName: (id) => users.get(id) ?? 'Traveler',
    billTo: { name: billTo?.name || st.company?.name || 'Customer' },
    nowIso: new Date().toISOString(),
    terms,
    timeZone: companyTimeZone(st.company),
  });
  return all.find((i) => i.id === invoiceId) ?? null;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const seed = url.searchParams.get('seed') !== '0';
  const companyId = url.searchParams.get('companyId') || '';
  const proofId = url.searchParams.get('proofId') || '';
  const many = (url.searchParams.get('companyIds') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 60);

  const denied = await authorizeCompany(many.length ? many : companyId);
  if (denied) return denied;

  try {
    if (companyId && proofId) {
      const proof = await loadCollectionItem<{ id: string; dataUrl: string }>(
        proofPk(companyId),
        PROOF_PREFIX,
        proofId
      );
      if (!proof) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
      // Re-validate on the way out: files stored before the type rules (e.g. an
      // SVG) are never served.
      const valid = validateProofDataUrl(proof.dataUrl);
      if (!valid) return NextResponse.json({ error: 'File type not allowed.' }, { status: 415 });
      if (url.searchParams.get('raw') === '1') {
        return rawProof(valid.dataUrl, valid.type, proofId, url.searchParams.get('download') === '1');
      }
      return NextResponse.json(
        { proof: { id: proof.id, dataUrl: valid.dataUrl, type: valid.type } },
        { headers: { 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } }
      );
    }
    if (many.length) {
      const entries = await Promise.all(
        many.map(async (id) => [id, await listFor(id, seed).catch(() => [])] as const)
      );
      const terms = await Promise.all(many.map(async (id) => [id, await termsFor(id)] as const));
      return NextResponse.json({ byCompany: Object.fromEntries(entries), termsByCompany: Object.fromEntries(terms) });
    }
    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
    }
    const [invoices, terms] = await Promise.all([listFor(companyId, seed), termsFor(companyId)]);
    return NextResponse.json({ invoices, terms });
  } catch {
    return NextResponse.json({ invoices: [], byCompany: {} });
  }
}

/** Serve a validated proof as a file the browser can't execute. */
function rawProof(dataUrl: string, type: string, id: string, download: boolean): Response {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bytes = Buffer.from(b64, 'base64');
  const ext = type === 'application/pdf' ? 'pdf' : type.split('/')[1] === 'jpeg' ? 'jpg' : type.split('/')[1];
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'proof';
  // PDFs always download (browser PDF viewers don't run under a sandbox CSP);
  // images may render inline, sandboxed.
  const inline = !download && type !== 'application/pdf';
  return new Response(bytes, {
    headers: {
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeId}.${ext}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store',
    },
  });
}

const CUSTOMER_OPS = new Set<InvoiceOp['type']>(['report_payment']);
const SYSTEM_OPS = new Set<InvoiceOp['type']>(['sync_period']);

export async function POST(req: Request) {
  let body: {
    companyId?: string;
    invoiceId?: string;
    op?: InvoiceOp;
    actor?: InvoiceActor;
    action?: string;
    terms?: Partial<InvoiceTerms>;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '');
  const invoiceId = String(body.invoiceId || '');
  const op = body.op;
  const actor: InvoiceActor = {
    name: String(body.actor?.name || '').slice(0, 120) || 'Unknown',
    side:
      body.actor?.side === 'customer' || body.actor?.side === 'system' ? body.actor.side : 'heyvacay',
    email: body.actor?.email ? String(body.actor.email).slice(0, 200) : undefined,
  };
  // Payment terms — HeyVacay staff only (never a signed-in customer).
  if (body.action === 'set_terms') {
    if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
    const accessT = await requireAccess({ companyId, staffOnly: true, strict: true });
    if (!accessT.ok) return accessT.response;
    if (accessT.actor.kind !== 'staff' || actor.side !== 'heyvacay') {
      return NextResponse.json({ error: 'Only HeyVacay can change payment terms.' }, { status: 403 });
    }
    const terms = sanitizeTerms(body.terms, actor.name, new Date().toISOString());
    await putCollectionItem(companyId, TERMS_PREFIX, 'root', terms);
    return NextResponse.json({ terms });
  }

  if (!companyId || !invoiceId || !op?.type) {
    return NextResponse.json({ error: 'companyId, invoiceId and op are required.' }, { status: 400 });
  }
  const access = await requireAccess({ companyId });
  if (!access.ok) return access.response;
  // A signed-in CUSTOMER can never act as HeyVacay (e.g. confirm their own
  // payment or delete an invoice), whatever the request claims — and only a
  // company admin may act on invoices from the customer side.
  if (access.actor.kind === 'user') {
    if (actor.side === 'heyvacay') {
      return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
    }
    if (actor.side === 'customer' && !access.actor.admin) {
      return NextResponse.json({ error: 'Only a company admin can do that.' }, { status: 403 });
    }
    // The acting customer is the signed-in user, not whatever the body claims.
    actor.name = access.actor.session.name || actor.name;
    actor.email = access.actor.session.email;
  }
  // Field-level role: anything from a customer session (or claiming to be the
  // customer) is a customer write; see src/lib/invoiceGuard.ts.
  const role: InvoiceCallerRole =
    access.actor.kind === 'user' || actor.side === 'customer' ? 'customer' : 'staff';
  if (actor.side === 'customer' && !CUSTOMER_OPS.has(op.type)) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  if (actor.side === 'system' && !SYSTEM_OPS.has(op.type)) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  if ((op.type === 'create' || op.type === 'sync_period') && op.invoice?.id !== invoiceId) {
    return NextResponse.json({ error: 'Invoice id mismatch.' }, { status: 400 });
  }

  const terms = await termsFor(companyId);
  // Booking (period) invoices are rebuilt from the bookings on file + terms,
  // never taken from the browser (staff fall back to the sent copy only when
  // the workspace has no bookings stored server-side, e.g. the demo).
  const rebuilt =
    op.type === 'sync_period'
      ? await rebuildPeriodInvoice(companyId, invoiceId, op.invoice?.billTo, terms)
      : null;
  let current0: SharedInvoice | null = null;
  try {
    current0 = await loadCollectionItem<SharedInvoice>(companyId, PREFIX, invoiceId);
  } catch {
    current0 = null;
  }
  const guarded = guardInvoiceOp({ role, op, current: current0, actor, rebuilt });
  if (!guarded.ok) return NextResponse.json({ error: guarded.error }, { status: guarded.status });
  let safeOp: InvoiceOp = guarded.value;
  if (role === 'staff' && safeOp.type === 'sync_period' && rebuilt) {
    safeOp = { type: 'sync_period', invoice: { ...rebuilt, billTo: safeOp.invoice.billTo ?? rebuilt.billTo } };
  }
  if ((safeOp.type === 'create' || safeOp.type === 'sync_period') && safeOp.invoice) {
    safeOp = { ...safeOp, invoice: storable(safeOp.invoice) };
  }

  // Proof of payment: validate, store separately, keep only metadata on the invoice.
  let pendingProof: { id: string; dataUrl: string } | null = null;
  if (safeOp.type === 'report_payment' && safeOp.report?.proof) {
    const opR = safeOp;
    const p = opR.report.proof!;
    const raw = String(p.dataUrl || '');
    if (raw) {
      if (raw.length > MAX_PROOF_CHARS) {
        return NextResponse.json(
          { error: 'Proof file is too large (max ~300 KB). Try a screenshot instead.' },
          { status: 413 }
        );
      }
      // Only PDF / PNG / JPEG / WebP, and the bytes must really be that type
      // (no SVG/HTML — they can run script when a rep opens the file).
      const valid = validateProofDataUrl(raw);
      if (!valid) {
        return NextResponse.json(
          { error: 'Proof must be a PDF, PNG, JPG or WebP file.' },
          { status: 415 }
        );
      }
      const id = String(p.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || `proof_${Date.now().toString(36)}`;
      pendingProof = { id, dataUrl: valid.dataUrl }; // stored once the op succeeds
      const name = String(p.name || 'proof').replace(/[\u0000-\u001f<>"]/g, '').slice(0, 160) || 'proof';
      opR.report.proof = { id, name, type: valid.type, size: Number(p.size) || 0 };
    } else {
      // Metadata without a file can't claim an arbitrary type either.
      opR.report.proof = undefined;
    }
  }

  try {
    const result = await withLock(companyId, async () => {
      const current = await loadCollectionItem<SharedInvoice>(companyId, PREFIX, invoiceId);
      let next = applyInvoiceOp(current, safeOp, actor, new Date().toISOString());
      if (next) {
        // Never trust the client for identity fields.
        next = storable({ ...next, id: invoiceId, companyId });
        if (role === 'customer') {
          const violation = customerChangeViolation({ op: safeOp, current, next, rebuilt });
          if (violation) throw new InvoiceOpError(violation);
        }
        if (pendingProof) await putCollectionItem(proofPk(companyId), PROOF_PREFIX, pendingProof.id, pendingProof);
        await putCollectionItem(companyId, PREFIX, invoiceId, next);
      }
      return next ?? current;
    });
    return NextResponse.json({ invoice: result ? { ...result, companyTerms: terms } : result });
  } catch (err) {
    if (err instanceof InvoiceOpError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: (err as Error)?.message || 'Save failed.' }, { status: 500 });
  }
}
