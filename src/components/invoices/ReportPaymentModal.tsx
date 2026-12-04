'use client';

import { MoneyInput } from '@/components/app/MoneyInput';
import { useRef, useState } from 'react';
import { Button, Field, Input, cn } from '@/components/app/ui';
import { Landmark } from 'lucide-react';
import { Check, Receipt } from '@/components/icons';
import { money2, todayISO, uid } from '@/lib/format';
import { compressImageDataUrl } from '@/lib/imageCompress';
import { PROOF_ACCEPT, validateProofDataUrl } from '@/lib/files/proofFile';
import { runInvoiceOp } from '@/lib/invoiceSync';
import {
  ACCEPTED_PAYMENT_LABEL,
  ACCEPTED_PAYMENT_METHOD,
  REMIT,
  round2,
  type InvoiceView,
  type ProofMeta,
} from '@/lib/sharedInvoices';
import { BalanceSummary, FormError, Modal, TextArea } from './InvoiceUi';

/** Max size for an uploaded PDF proof (images are compressed instead). */
const MAX_PDF_BYTES = 300 * 1024;
const MAX_IMAGE_SOURCE_BYTES = 15 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

const approxBytes = (dataUrl: string) => Math.floor(((dataUrl.split(',')[1] ?? '').length * 3) / 4);

/**
 * Enterprise: "I've paid" — the customer tells HeyVacay what they sent (memo,
 * method, amount, date) and uploads proof (bank confirmation screenshot, remittance
 * email, PDF). The invoice moves to "Payment reported — awaiting confirmation"
 * and shows up instantly in Nova for an admin to confirm.
 */
export function ReportPaymentModal({
  companyId,
  view,
  user,
  onClose,
}: {
  companyId: string;
  view: InvoiceView;
  user: { name: string; email?: string };
  onClose: () => void;
}) {
  const inv = view.inv;
  const [amount, setAmount] = useState<string>(String(round2(Math.max(0, view.balance))));
  const [sentDate, setSentDate] = useState(todayISO());
  const method = ACCEPTED_PAYMENT_METHOD;
  const [memo, setMemo] = useState(inv.number);
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<ProofMeta | null>(null);
  const [proofBusy, setProofBusy] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);

  const amt = Number(amount);
  const ready = memo.trim().length > 0 && amt > 0 && !!sentDate && !!proof && !proofBusy;

  const takeFile = async (file?: File | null) => {
    setError('');
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    // Raster images only — never SVG (it can carry script).
    const isImage = file.type.startsWith('image/') && !/svg/i.test(file.type) && !/\.svgz?$/i.test(file.name);
    if (!isPdf && !isImage) {
      setError('Upload a PDF or an image (PNG, JPG, WebP, screenshot).');
      return;
    }
    if (isPdf && file.size > MAX_PDF_BYTES) {
      setError(
        `That PDF is ${Math.round(file.size / 1024)} KB — the limit is 300 KB. Upload a screenshot of the confirmation instead.`
      );
      return;
    }
    if (isImage && file.size > MAX_IMAGE_SOURCE_BYTES) {
      setError('That image is over 15 MB. Please upload a smaller screenshot.');
      return;
    }
    setProofBusy(true);
    try {
      let dataUrl = await readAsDataUrl(file);
      if (isImage) {
        dataUrl = await compressImageDataUrl(dataUrl, { maxDim: 1600, maxBytes: 280_000 });
      } else {
        // Some OSes report no MIME type for PDFs; the byte check below decides.
        dataUrl = dataUrl.replace(/^data:[^;,]*/, 'data:application/pdf');
      }
      // Same check the server applies: the bytes must really be PDF/PNG/JPEG/WebP.
      const valid = validateProofDataUrl(dataUrl);
      if (!valid) {
        setError('That file type isn’t supported — upload a PDF, PNG, JPG or WebP.');
        return;
      }
      dataUrl = valid.dataUrl;
      const type = valid.type;
      if (dataUrl.length > 410_000) {
        setError('That file is still too large after compression (max ~300 KB). Try a tighter screenshot.');
        return;
      }
      setProof({ id: uid('proof'), name: file.name, type, size: approxBytes(dataUrl), dataUrl });
    } catch {
      setError("Couldn't read that file — try another one.");
    } finally {
      setProofBusy(false);
    }
  };

  const submit = async () => {
    if (!memo.trim()) return setError('Add the memo / reference you put on the payment.');
    if (!(amt > 0)) return setError('Enter the amount you sent.');
    if (!sentDate) return setError('Enter the date you sent it.');
    if (!proof) return setError('Upload proof of payment — a confirmation screenshot, remittance email or PDF.');
    setSaving(true);
    setError('');
    const res = await runInvoiceOp(
      companyId,
      inv.id,
      {
        type: 'report_payment',
        report: {
          id: uid('rep'),
          reportedBy: user.name,
          reportedByEmail: user.email,
          reportedAt: new Date().toISOString(),
          method,
          memo: memo.trim(),
          amount: round2(amt),
          sentDate,
          note: note.trim() || undefined,
          proof,
          status: 'pending',
        },
      },
      { name: user.name, email: user.email, side: 'customer' }
    );
    setSaving(false);
    if (!res.ok) return setError(res.error);
    setDone(true);
  };

  if (done) {
    return (
      <Modal
        onClose={onClose}
        title="Payment reported"
        subtitle={`${inv.number} · ${money2(amt)}`}
        icon={<Check className="h-5 w-5" />}
        tone="green"
        size="sm"
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <p className="text-sm text-slate-600">
          Thanks — the HeyVacay billing team has been notified and can see your memo and proof right
          away. The invoice now shows{' '}
          <span className="font-semibold text-cyan-700 dark:text-cyan-300">Payment reported — awaiting confirmation</span>.
          It switches to <span className="font-semibold text-emerald-700">Paid</span> with the receipt
          details as soon as the funds are matched.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      onClose={onClose}
      title={`I've paid ${inv.number}`}
      subtitle="Tell us what you sent so we can match it to this invoice."
      icon={<Receipt className="h-5 w-5" />}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready || saving}>
            <Check className="h-4 w-4" /> {saving ? 'Sending…' : 'Report payment'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <Field label="Amount sent (USD)">
              <MoneyInput
                decimals
                value={amount === '' ? '' : Number(amount)}
                onValueChange={(n) => setAmount(n === undefined ? '' : String(n))}
              />
            </Field>
            <Field label="Date sent">
              <Input type="date" value={sentDate} max={todayISO()} onChange={(e) => setSentDate(e.target.value)} />
            </Field>
            <Field label="Payment method" hint="The only payment method we accept right now.">
              <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-700">
                <Landmark className="h-4 w-4 text-brand-dark" />
                {ACCEPTED_PAYMENT_LABEL}
              </div>
            </Field>
            <Field label="Memo / reference used" hint="Exactly as entered on the transfer — it's how we match it.">
              <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder={inv.number} />
            </Field>
          </div>

          <div>
            <span className="mb-1.5 block text-sm font-medium text-slate-700">Proof of payment</span>
            {proof ? (
              <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5">
                <span className="grid h-14 w-20 shrink-0 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                  {proof.type.startsWith('image/') && proof.dataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={proof.dataUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-[10px] font-bold text-slate-400">PDF</span>
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">{proof.name}</p>
                  <p className="text-xs text-emerald-700">Ready · {Math.max(1, Math.round(proof.size / 1024))} KB</p>
                </div>
                <button
                  type="button"
                  onClick={() => setProof(null)}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-white"
                >
                  Replace
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrag(false);
                  void takeFile(e.dataTransfer.files?.[0]);
                }}
                className={cn(
                  'flex w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors',
                  drag ? 'border-brand bg-brand/5' : 'border-slate-300 hover:border-brand hover:bg-brand/5'
                )}
              >
                <span className="text-sm font-semibold text-slate-700">
                  {proofBusy ? 'Preparing file…' : 'Upload confirmation screenshot, email or PDF'}
                </span>
                <span className="text-xs text-slate-400">
                  Drag &amp; drop or click · images are compressed automatically · PDFs up to 300 KB
                </span>
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept={PROOF_ACCEPT}
              className="hidden"
              onChange={(e) => {
                void takeFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          <Field label="Note for HeyVacay (optional)">
            <TextArea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Paid together with INV-0004 in one ACH transfer."
            />
          </Field>
          <FormError>{error}</FormError>
        </div>

        <aside className="space-y-3">
          <BalanceSummary v={view} />
          {amt > 0 && Math.abs(amt - Math.max(0, view.balance)) > 0.005 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {amt < view.balance
                ? `That's ${money2(view.balance - amt)} less than the balance — we'll record a partial payment.`
                : `That's ${money2(amt - view.balance)} more than the balance — we'll hold it as a credit.`}
            </p>
          )}
          <div className="rounded-xl border border-slate-200 p-3 text-xs text-slate-500">
            <p className="mb-1 font-semibold uppercase tracking-wide text-slate-400">Pay to</p>
            <p className="font-medium text-slate-700">{REMIT.entity}</p>
            <p>{REMIT.bankName}</p>
            <p>Routing {REMIT.routing}</p>
            <p>Account {REMIT.account}</p>
          </div>
        </aside>
      </div>
    </Modal>
  );
}
