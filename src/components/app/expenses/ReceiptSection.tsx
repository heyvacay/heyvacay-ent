'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/components/app/ui';
import { Check, Lock, Receipt, Sparkles } from '@/components/icons';
import { CameraCapture } from '@/components/app/CameraCapture';

export type ScanInfo = {
  source: string;
  error?: string;
  lines?: number;
  reconciled?: boolean | null;
  /** Low-confidence scan: what Veryfi scored vs. the minimum we accept (0–1). */
  confidence?: number;
  minConfidence?: number;
};

/**
 * The receipt block of the expense editor: two clear paths —
 *  • Scan receipt  → camera or upload, then OCR reads every line item.
 *  • Attach receipt → just attach a photo or PDF as proof, no OCR.
 * When the company requires scanned receipts, Attach is replaced by a short
 * explanation of why.
 */
export function ReceiptSection({
  image,
  kind,
  name,
  requireScan,
  scanning,
  scanInfo,
  onFile,
  onRemove,
  onView,
  autoOpenScan,
  onKeepUnscanned,
}: {
  image?: string;
  kind?: 'image' | 'pdf';
  name?: string;
  requireScan: boolean;
  scanning: boolean;
  scanInfo: ScanInfo | null;
  onFile: (file: File, mode: 'scan' | 'attach') => void;
  onRemove: () => void;
  onView: () => void;
  autoOpenScan?: boolean;
  /** After a low-confidence scan: attach that photo as-is and enter details by hand. */
  onKeepUnscanned?: () => void;
}) {
  const scanUploadRef = useRef<HTMLInputElement>(null);
  const attachRef = useRef<HTMLInputElement>(null);
  const [chooser, setChooser] = useState(false);
  const [camera, setCamera] = useState(false);

  const opened = useRef(false);
  useEffect(() => {
    if (autoOpenScan && !opened.current) {
      opened.current = true;
      setChooser(true);
    }
  }, [autoOpenScan]);

  const hasReceipt = !!image || kind === 'pdf';

  return (
    <div>
      <input
        ref={scanUploadRef}
        type="file"
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f, 'scan');
          e.target.value = '';
        }}
      />
      <input
        ref={attachRef}
        type="file"
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f, 'attach');
          e.target.value = '';
        }}
      />

      {hasReceipt ? (
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          {image && kind !== 'pdf' ? (
            <button type="button" onClick={onView} className="shrink-0" aria-label="View receipt">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={image}
                alt="Receipt"
                className="h-20 w-16 rounded-lg object-cover ring-1 ring-slate-200"
              />
            </button>
          ) : (
            <span className="grid h-20 w-16 shrink-0 place-items-center rounded-lg bg-white text-xs font-bold text-red-500 ring-1 ring-slate-200">
              PDF
            </span>
          )}
          <div className="min-w-0 flex-1 text-sm">
            <p className="flex items-center gap-1.5 font-semibold text-slate-800">
              <Check className="h-4 w-4 text-emerald-600" /> Receipt attached
            </p>
            {name && <p className="truncate text-xs text-slate-400">{name}</p>}
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-medium">
              {image && kind !== 'pdf' && (
                <button
                  type="button"
                  onClick={onView}
                  className="text-brand-dark hover:underline dark:text-brand"
                >
                  View
                </button>
              )}
              <button
                type="button"
                onClick={() => setChooser(true)}
                className="text-brand-dark hover:underline dark:text-brand"
                disabled={scanning}
              >
                {scanInfo ? 'Re-scan' : 'Scan to itemize'}
              </button>
              {!requireScan && (
                <button
                  type="button"
                  onClick={() => attachRef.current?.click()}
                  className="text-slate-500 hover:underline"
                >
                  Replace
                </button>
              )}
              <button type="button" onClick={onRemove} className="text-red-600 hover:underline">
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setChooser(true)}
            disabled={scanning}
            className="group flex items-start gap-3 rounded-xl border-2 border-brand/40 bg-brand/5 p-3.5 text-left transition hover:border-brand hover:bg-brand/10"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand text-navy-deep">
              <Sparkles className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-bold text-slate-900">Scan receipt</span>
              <span className="block text-xs text-slate-500">
                Reads the merchant, total and every item for you.
              </span>
            </span>
          </button>
          {requireScan ? (
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-400">
                <Lock className="h-5 w-5" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-slate-600">Attach without scanning</span>
                <span className="block text-xs text-slate-400">
                  Turned off — your company requires scanned receipts so every item is captured automatically.
                </span>
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => attachRef.current?.click()}
              className="flex items-start gap-3 rounded-xl border-2 border-slate-200 bg-white p-3.5 text-left transition hover:border-slate-300 hover:bg-slate-50"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600">
                <Receipt className="h-5 w-5" />
              </span>
              <span>
                <span className="block text-sm font-bold text-slate-900">Attach receipt</span>
                <span className="block text-xs text-slate-500">
                  Photo or PDF as proof — you enter the details.
                </span>
              </span>
            </button>
          )}
        </div>
      )}

      {scanning && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-brand/10 px-3 py-2 text-sm font-medium text-brand-dark dark:text-brand">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand/40 border-t-brand" />
          Reading your receipt — every line item, tax and tip…
        </div>
      )}
      {!scanning && scanInfo?.source === 'low_confidence' && (
        <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p className="font-semibold">This receipt isn’t clear enough to read reliably — please re-upload it.</p>
          <p className="mt-1 text-red-700">
            The scanner was only {Math.round((scanInfo.confidence ?? 0) * 100)}% sure of what it read (we need{' '}
            {Math.round((scanInfo.minConfidence ?? 0.88) * 100)}%). Lay the receipt flat in good light, fit the
            whole receipt in the frame, and avoid glare or folds.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setChooser(true)}
              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
            >
              Re-upload receipt
            </button>
            {!requireScan && onKeepUnscanned && (
              <button
                type="button"
                onClick={onKeepUnscanned}
                className="rounded-lg px-2 py-1.5 text-xs font-semibold text-red-700 hover:underline"
              >
                Attach this photo anyway and enter the details myself
              </button>
            )}
          </div>
        </div>
      )}
      {!scanning &&
        scanInfo &&
        scanInfo.source !== 'low_confidence' &&
        (scanInfo.source === 'veryfi' || scanInfo.source === 'ocr' ? (
          <div
            className={cn(
              'mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-sm',
              scanInfo.reconciled === false ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'
            )}
          >
            <Check className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">
                Read {scanInfo.lines ?? 0} item{scanInfo.lines === 1 ? '' : 's'} from your receipt.
              </span>{' '}
              {scanInfo.reconciled === false
                ? 'They don’t add up to the total yet — check the highlighted lines below.'
                : 'Check each line against the receipt before submitting.'}
            </span>
          </div>
        ) : (
          <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <p className="font-semibold">We couldn’t read this receipt automatically.</p>
            <p className="mt-0.5">
              It’s attached — enter each item below.{' '}
              {scanInfo.error === 'not configured'
                ? 'Receipt OCR (Veryfi) isn’t switched on for this workspace yet.'
                : scanInfo.error
                  ? `Scanner error: ${scanInfo.error}`
                  : ''}
            </p>
          </div>
        ))}

      {/* scan: camera or upload */}
      {chooser && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/50 p-4 sm:items-center"
          onClick={() => setChooser(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-lg font-bold text-slate-900">Scan a receipt</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              We’ll read the merchant, date, total and every item on it.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <button
                onClick={() => {
                  setChooser(false);
                  setCamera(true);
                }}
                className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 p-4 text-center transition hover:border-brand hover:bg-brand/5"
              >
                <span className="grid h-11 w-11 place-items-center rounded-full bg-brand/10 text-2xl">
                  📷
                </span>
                <span className="text-sm font-semibold text-slate-800">Camera</span>
                <span className="text-[11px] text-slate-400">Snap it now</span>
              </button>
              <button
                onClick={() => {
                  setChooser(false);
                  scanUploadRef.current?.click();
                }}
                className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 p-4 text-center transition hover:border-brand hover:bg-brand/5"
              >
                <span className="grid h-11 w-11 place-items-center rounded-full bg-brand/10 text-2xl">
                  🖼️
                </span>
                <span className="text-sm font-semibold text-slate-800">Upload</span>
                <span className="text-[11px] text-slate-400">Photo or PDF</span>
              </button>
            </div>
            <button
              onClick={() => setChooser(false)}
              className="mt-3 w-full text-center text-xs font-medium text-slate-400 hover:text-slate-600"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {camera && (
        <CameraCapture
          onCapture={(file) => {
            setCamera(false);
            onFile(file, 'scan');
          }}
          onClose={() => setCamera(false)}
          onUploadInstead={() => {
            setCamera(false);
            scanUploadRef.current?.click();
          }}
        />
      )}
    </div>
  );
}
