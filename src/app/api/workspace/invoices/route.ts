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
import { authorizeCompany } from '@/lib/auth/tenant.server';
import { getSession } from '@/lib/auth/session.server';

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
 *   GET  ?companyId=…&proofId=…    → { proof: { dataUrl } }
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
      return NextResponse.json({ proof }, { headers: { 'Cache-Control': 'private, max-age=3600' } });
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
    const deniedT = await authorizeCompany(companyId);
    if (deniedT) return deniedT;
    const sessionT = await getSession();
    if (sessionT || actor.side !== 'heyvacay') {
      return NextResponse.json({ error: 'Only HeyVacay can change payment terms.' }, { status: 403 });
    }
    const terms = sanitizeTerms(body.terms, actor.name, new Date().toISOString());
    await putCollectionItem(companyId, TERMS_PREFIX, 'root', terms);
    return NextResponse.json({ terms });
  }

  if (!companyId || !invoiceId || !op?.type) {
    return NextResponse.json({ error: 'companyId, invoiceId and op are required.' }, { status: 400 });
  }
  const denied = await authorizeCompany(companyId);
  if (denied) return denied;
  // A signed-in CUSTOMER can never act as HeyVacay (e.g. confirm their own
  // payment or delete an invoice), whatever the request claims.
  const session = await getSession();
  if (session && actor.side === 'heyvacay') {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  // Field-level role: anything from a customer session (or claiming to be the
  // customer) is a customer write; see src/lib/invoiceGuard.ts.
  const role: InvoiceCallerRole = session || actor.side === 'customer' ? 'customer' : 'staff';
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
  if (safeOp.type === 'report_payment' && safeOp.report?.proof) {
    const opR = safeOp;
    const p = opR.report.proof!;
    const dataUrl = String(p.dataUrl || '');
    if (dataUrl) {
      if (!/^data:(image\/(png|jpe?g|webp|gif|svg\+xml)|application\/pdf)[;,]/i.test(dataUrl)) {
        return NextResponse.json({ error: 'Proof must be an image or a PDF.' }, { status: 400 });
      }
      if (dataUrl.length > MAX_PROOF_CHARS) {
        return NextResponse.json(
          { error: 'Proof file is too large (max ~300 KB). Try a screenshot instead.' },
          { status: 413 }
        );
      }
      const id = String(p.id || `proof_${Date.now().toString(36)}`);
      await putCollectionItem(proofPk(companyId), PROOF_PREFIX, id, { id, dataUrl });
      opR.report.proof = { id, name: String(p.name || 'proof').slice(0, 160), type: String(p.type || ''), size: Number(p.size) || 0 };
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
