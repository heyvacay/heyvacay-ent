import { NextResponse } from 'next/server';
import {
  loadCollection,
  loadCollectionItem,
  loadRecord,
  putCollectionItem,
} from '@/lib/workspaceStore.server';
import {
  applyInvoiceOp,
  InvoiceOpError,
  type InvoiceActor,
  type InvoiceOp,
  type SharedInvoice,
} from '@/lib/sharedInvoices';
import { buildDemoInvoices, DEMO_INVOICE_COMPANIES } from '@/lib/invoiceSeed';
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
 *   GET  ?companyId=…              → { invoices }
 *   GET  ?companyIds=a,b,c         → { byCompany: { a: [...], … } }
 *   GET  ?companyId=…&proofId=…    → { proof: { dataUrl, type } }  (PDF/PNG/JPEG/WebP only)
 *   GET  ?companyId=…&proofId=…&raw=1[&download=1] → the file itself, with a
 *        safe Content-Type, nosniff, a sandboxing CSP and Content-Disposition
 *   POST { companyId, invoiceId, op, actor } → { invoice }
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

async function listFor(companyId: string, seed: boolean): Promise<SharedInvoice[]> {
  if (seed) await maybeSeed(companyId);
  return loadCollection<SharedInvoice>(companyId, PREFIX);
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
      return NextResponse.json({ byCompany: Object.fromEntries(entries) });
    }
    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
    }
    return NextResponse.json({ invoices: await listFor(companyId, seed) });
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
  let body: { companyId?: string; invoiceId?: string; op?: InvoiceOp; actor?: InvoiceActor };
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
  if (actor.side === 'customer' && !CUSTOMER_OPS.has(op.type)) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  if (actor.side === 'system' && !SYSTEM_OPS.has(op.type)) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  if ((op.type === 'create' || op.type === 'sync_period') && op.invoice?.id !== invoiceId) {
    return NextResponse.json({ error: 'Invoice id mismatch.' }, { status: 400 });
  }

  // Proof of payment: validate, store separately, keep only metadata on the invoice.
  let pendingProof: { id: string; dataUrl: string } | null = null;
  if (op.type === 'report_payment' && op.report?.proof) {
    const p = op.report.proof;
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
      op.report.proof = { id, name, type: valid.type, size: Number(p.size) || 0 };
    } else {
      // Metadata without a file can't claim an arbitrary type either.
      op.report.proof = undefined;
    }
  }

  try {
    const result = await withLock(companyId, async () => {
      const current = await loadCollectionItem<SharedInvoice>(companyId, PREFIX, invoiceId);
      const next = applyInvoiceOp(current, op, actor, new Date().toISOString());
      if (next) {
        // Never trust the client for identity fields.
        next.id = invoiceId;
        next.companyId = companyId;
        if (pendingProof) await putCollectionItem(proofPk(companyId), PROOF_PREFIX, pendingProof.id, pendingProof);
        await putCollectionItem(companyId, PREFIX, invoiceId, next);
      }
      return next ?? current;
    });
    return NextResponse.json({ invoice: result });
  } catch (err) {
    if (err instanceof InvoiceOpError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: (err as Error)?.message || 'Save failed.' }, { status: 500 });
  }
}
