'use client';

import { CitySelect } from '@/components/app/CitySelect';
import { MoneyInput, NumberField } from '@/components/app/MoneyInput';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@/lib/store';
import { Button, Field, Input, Select, cn } from '@/components/app/ui';
import { Check, Shield, Sparkles } from '@/components/icons';
import { money, money2, shortDate, todayISO, uid } from '@/lib/format';
import { compressImageDataUrl } from '@/lib/imageCompress';
import { companyHeaders } from '@/lib/companyContext';
import { COMMON_CURRENCIES, formatMoney, fxRateLabel, normCurrency } from '@/lib/fx';
import type { FxRate } from '@/lib/types';
import type { ExpenseAutoApproval, ExpenseCategory, ExpenseDraft, ExpenseDraftData } from '@/lib/types';
import {
  EXPENSE_CATEGORIES,
  cityPolicyFor,
  decideAutoApproval,
  draftHasContent,
  draftToExpense,
  emptyDraftData,
  evaluateExpenseFull,
  explanationNeeds,
  itemizationRequired,
  nearestPreApproval,
  newLineItem,
  parseAmount,
  preApprovalChecks,
  preApprovalRef,
  round2,
  submitBlockers,
} from '@/lib/expenseRules';
import { Drawer, SavedIndicator, TextArea } from './ExpenseBits';
import { LineItemsEditor } from './LineItemsEditor';
import { ReceiptSection, type ScanInfo } from './ReceiptSection';

const MAX_PDF_BYTES = 350_000;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}
const approxBytes = (dataUrl: string) => Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);

interface ScanResponse {
  source?: string;
  veryfiError?: string | null;
  merchant?: string;
  total?: number;
  amount?: number;
  subtotal?: number | null;
  tax?: number | null;
  tip?: number | null;
  adjustments?: number | null;
  currency?: string;
  date?: string;
  category?: string;
  confidence?: number;
  reconciled?: boolean | null;
  /** Veryfi wasn't sure enough of the read — ask for a clearer photo. */
  lowConfidence?: boolean;
  minConfidence?: number;
  lineItems?: {
    description: string;
    quantity: number;
    unitPrice: number;
    total: number;
    confidence?: number;
  }[];
}

export interface EditorSubmitResult {
  id: string;
  merchant: string;
  amount: number;
  autoApproved?: ExpenseAutoApproval;
}

/**
 * The expense editor drawer: scan or attach a receipt, itemize, explain, and
 * submit — autosaving as a resumable draft the whole time.
 */
export function ExpenseEditor({
  draft,
  initial,
  autoScan,
  onClose,
  onSubmitted,
}: {
  draft?: ExpenseDraft | null;
  initial?: Partial<ExpenseDraftData>;
  autoScan?: boolean;
  onClose: () => void;
  onSubmitted: (r: EditorSubmitResult) => void;
}) {
  const {
    state,
    activeUser,
    expenseSettings: settings,
    saveExpenseDraft,
    deleteExpenseDraft,
    submitItemizedExpense,
  } = useStore();

  const [draftId] = useState(() => draft?.id ?? uid('exd'));
  const [data, setData] = useState<ExpenseDraftData>(() => ({
    ...emptyDraftData(todayISO()),
    ...(draft?.data ?? initial ?? {}),
  }));
  const set = (p: Partial<ExpenseDraftData>) => setData((d) => ({ ...d, ...p }));
  const homeCurrency = normCurrency(state.company.currency) || 'USD';
  const receiptCurrency = normCurrency(data.currency) || homeCurrency;
  const foreign = receiptCurrency !== homeCurrency;

  // Foreign receipt → fetch a rate (live when reachable, else an estimate).
  const [fxError, setFxError] = useState<string | null>(null);
  useEffect(() => {
    if (!foreign) return;
    const fx = data.fx;
    if (fx && fx.from === receiptCurrency && fx.to === homeCurrency && !fx.estimated) return;
    let cancelled = false;
    setFxError(null);
    fetch(`/api/fx?from=${receiptCurrency}&to=${homeCurrency}`)
      .then((r) => r.json().then((j) => ({ ok: r.ok, j: j as { fx?: FxRate; error?: string } })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (ok && j.fx && j.fx.rate > 0) set({ fx: j.fx });
        else setFxError(j.error || `We can't convert ${receiptCurrency} right now.`);
      })
      .catch(() => {
        if (!cancelled) setFxError('Couldn’t reach the exchange-rate service — using an estimated rate.');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foreign, receiptCurrency, homeCurrency]);

  // The bill total follows the items until the user types one (or a scan reads it).
  const [amountTouched, setAmountTouched] = useState(() => !!draft?.data.amount || data.source === 'scan');

  /* ---------------- autosave ---------------- */
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>(draft ? 'saved' : 'idle');
  const [savedAt, setSavedAt] = useState<string | undefined>(draft?.updatedAt);
  const lastSaved = useRef(draft ? JSON.stringify(draft.data) : '');
  const submittedRef = useRef(false);
  useEffect(() => {
    if (submittedRef.current) return;
    const json = JSON.stringify(data);
    if (json === lastSaved.current || !draftHasContent(data)) return;
    setSaveState('saving');
    const t = setTimeout(() => {
      if (submittedRef.current) return;
      const at = new Date().toISOString();
      saveExpenseDraft({ id: draftId, userId: activeUser.id, updatedAt: at, data });
      lastSaved.current = json;
      setSavedAt(at);
      setSaveState('saved');
    }, 800);
    return () => clearTimeout(t);
  }, [data, draftId, activeUser.id, saveExpenseDraft]);
  // Re-render the "saved 2m ago" label now and then.
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(i);
  }, []);

  /* ---------------- receipt ---------------- */
  const [scanning, setScanning] = useState(false);
  // The photo from a low-confidence scan, kept so it can still be attached as-is.
  const lowConfFile = useRef<File | null>(null);
  const [scanInfo, setScanInfo] = useState<ScanInfo | null>(
    draft?.data.source === 'scan' && draft.data.scanSource
      ? { source: draft.data.scanSource, lines: draft.data.lineItems.length }
      : null
  );
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [viewReceipt, setViewReceipt] = useState(false);

  const onFile = async (file: File, mode: 'scan' | 'attach') => {
    setReceiptError(null);
    let raw: string;
    try {
      raw = await readAsDataUrl(file);
    } catch {
      setReceiptError('Couldn’t read that file — try another photo or PDF.');
      return;
    }
    const isPdf = file.type === 'application/pdf' || raw.startsWith('data:application/pdf');
    if (isPdf && approxBytes(raw) > MAX_PDF_BYTES) {
      setReceiptError(
        `That PDF is ${(approxBytes(raw) / 1_000_000).toFixed(1)} MB — receipts must be under 350 KB. Attach a photo of it instead.`
      );
      return;
    }
    // Compress photos before storing (a phone photo is several MB); OCR still
    // runs on the original for accuracy.
    const stored = isPdf ? raw : await compressImageDataUrl(raw);
    set({
      receiptImage: stored,
      receiptKind: isPdf ? 'pdf' : 'image',
      receiptName: file.name || (isPdf ? 'receipt.pdf' : 'receipt.jpg'),
      hasReceipt: true,
    });
    if (mode === 'attach') return;

    setScanning(true);
    try {
      const res: ScanResponse = await fetch('/api/expenses/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...companyHeaders() },
        body: JSON.stringify({ image: raw, filename: file.name }),
      }).then((r) => r.json());
      if (res.lowConfidence) {
        // Don't fill anything from an unreliable read; drop the photo and ask
        // for a clearer one (the traveler can still attach it as-is if allowed).
        lowConfFile.current = file;
        set({ receiptImage: undefined, receiptKind: undefined, receiptName: undefined, hasReceipt: false });
        setScanInfo({
          source: 'low_confidence',
          confidence: res.confidence,
          minConfidence: res.minConfidence,
        });
        return;
      }
      lowConfFile.current = null;
      const live = res.source === 'veryfi' || res.source === 'ocr';
      const lines = live
        ? (res.lineItems ?? []).map((l) =>
            newLineItem({
              description: l.description,
              quantity: l.quantity || 1,
              unitPrice: round2(l.unitPrice),
              total: round2(l.total),
              confidence: l.confidence,
            })
          )
        : [];
      const total = live ? (res.total ?? res.amount) : undefined;
      const scannedCurrency = live && res.currency ? normCurrency(res.currency) : undefined;
      if (live && total) setAmountTouched(true);
      setData((d) => ({
        ...d,
        source: 'scan',
        scanSource: live ? (res.source as 'veryfi' | 'ocr') : 'none',
        scanConfidence: live ? res.confidence : undefined,
        itemize: true,
        merchant: live && res.merchant ? res.merchant : d.merchant,
        amount: total ? String(round2(total)) : d.amount,
        date: live && res.date ? res.date : d.date,
        category:
          live && res.category && (EXPENSE_CATEGORIES as string[]).includes(res.category)
            ? (res.category as ExpenseCategory)
            : d.category,
        lineItems: lines.length ? lines : d.lineItems.length ? d.lineItems : [newLineItem()],
        tax: live && res.tax ? String(round2(res.tax)) : d.tax,
        tip: live && res.tip ? String(round2(res.tip)) : d.tip,
        adjustments: live && res.adjustments ? String(round2(res.adjustments)) : d.adjustments,
        receiptSubtotal: live && res.subtotal != null ? res.subtotal : undefined,
        currency: scannedCurrency ?? d.currency,
        fx: scannedCurrency && scannedCurrency !== normCurrency(d.currency) ? undefined : d.fx,
      }));
      setScanInfo({
        source: res.source ?? 'demo',
        error: res.veryfiError ?? undefined,
        lines: lines.length,
        reconciled: res.reconciled,
      });
    } catch {
      set({ source: 'scan', scanSource: 'none', itemize: true });
      setData((d) => (d.lineItems.length ? d : { ...d, lineItems: [newLineItem()] }));
      setScanInfo({ source: 'error', error: 'network error' });
    } finally {
      setScanning(false);
    }
  };

  /* ---------------- derived ---------------- */
  const scanned = data.source === 'scan';
  // Policy thresholds are in the company currency, so compare the converted total.
  const homeTotal = useMemo(
    () => draftToExpense({ ...data, itemize: false }, activeUser.id, 'draft', homeCurrency).amount,
    [data, activeUser.id, homeCurrency]
  );
  const mustItemize = !scanned && itemizationRequired(settings, homeTotal);
  const showItems = scanned || mustItemize || data.itemize;
  const preview = useMemo(
    () => draftToExpense({ ...data, itemize: showItems }, activeUser.id, 'draft', homeCurrency),
    [data, showItems, activeUser.id, homeCurrency]
  );
  const ev = useMemo(() => evaluateExpenseFull(preview, state), [preview, state]);
  const needs = useMemo(
    () => explanationNeeds({ ...preview, lineItems: showItems ? data.lineItems : [] }, settings, ev.status),
    [preview, data.lineItems, showItems, settings, ev.status]
  );
  const auto = useMemo(() => decideAutoApproval(preview, state), [preview, state]);
  const nearPa = useMemo(
    () =>
      auto.approval?.kind === 'pre_approval' ? null : nearestPreApproval(preview, state.expensePreApprovals),
    [auto.approval, preview, state.expensePreApprovals]
  );
  const city = cityPolicyFor(settings, data.city);

  // Keep an untouched total in step with the items (manual itemizing).
  useEffect(() => {
    if (!showItems || amountTouched) return;
    const c = ev.recon.computed;
    if (c > 0 && round2(parseAmount(data.amount)) !== c) set({ amount: String(c) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ev.recon.computed, showItems, amountTouched]);

  const myTrips = useMemo(
    () =>
      state.bookings
        .filter((b) => b.travelerId === activeUser.id && b.status !== 'cancelled')
        .sort((a, b) => (a.startDate < b.startDate ? 1 : -1)),
    [state.bookings, activeUser.id]
  );
  const cityOptions = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...settings.cityRules.map((r) => r.city),
            ...settings.highCostCities,
            activeUser.homeCity ?? '',
            ...myTrips.map((t) => t.destination ?? ''),
          ].filter(Boolean)
        )
      ),
    [settings, activeUser.homeCity, myTrips]
  );

  /* ---------------- submit ---------------- */
  const [showErrors, setShowErrors] = useState(false);
  const blockers = submitBlockers(preview, state, { manual: !scanned });

  // Only promise auto-approval once the expense is actually submittable.
  const willAuto = !!auto.approval && blockers.length === 0;

  const submit = () => {
    if (blockers.length) {
      setShowErrors(true);
      return;
    }
    submittedRef.current = true;
    const exp = preview;
    const res = submitItemizedExpense(exp, draftId);
    // Clean up even if the draft was never autosaved.
    deleteExpenseDraft(draftId);
    onSubmitted({ id: res.id, merchant: exp.merchant, amount: exp.amount, autoApproved: res.autoApproved });
  };

  const discard = () => {
    submittedRef.current = true;
    deleteExpenseDraft(draftId);
    onClose();
  };

  const closeAndKeep = () => {
    // Flush a pending autosave immediately so nothing typed is lost.
    if (!submittedRef.current && draftHasContent(data) && JSON.stringify(data) !== lastSaved.current) {
      saveExpenseDraft({ id: draftId, userId: activeUser.id, updatedAt: new Date().toISOString(), data });
    }
    onClose();
  };

  const billNeed = needs.bill;
  const showBillExp = billNeed.length > 0 || data.showBillExplanation || !!data.explanation;

  return (
    <Drawer
      open
      onClose={closeAndKeep}
      wide
      title={draft ? 'Edit draft expense' : 'New expense'}
      headerExtra={<SavedIndicator state={saveState} at={savedAt} />}
      footer={
        <div>
          {showErrors && blockers.length > 0 && (
            <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <p className="font-semibold">Before you submit:</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-5">
                {blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={discard}
              className="text-sm font-medium text-slate-400 hover:text-red-600"
            >
              Discard
            </button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={closeAndKeep}>
                Save draft
              </Button>
              <Button onClick={submit} disabled={scanning}>
                {willAuto && auto.approval ? (
                  <>
                    <Sparkles className="h-4 w-4" /> Submit · auto-approves
                  </>
                ) : (
                  'Submit expense'
                )}
              </Button>
            </div>
          </div>
        </div>
      }
    >
      {/* 1 · receipt */}
      <Step n={1} title="Receipt">
        <ReceiptSection
          image={data.receiptImage}
          kind={data.receiptKind}
          name={data.receiptName}
          requireScan={settings.requireScan}
          scanning={scanning}
          scanInfo={scanInfo}
          onFile={onFile}
          onView={() => setViewReceipt(true)}
          onRemove={() =>
            set({
              receiptImage: undefined,
              receiptKind: undefined,
              receiptName: undefined,
              hasReceipt: false,
            })
          }
          autoOpenScan={autoScan}
          onKeepUnscanned={() => {
            const f = lowConfFile.current;
            if (!f) return;
            lowConfFile.current = null;
            setScanInfo(null);
            void onFile(f, 'attach');
          }}
        />
        {receiptError && <p className="mt-2 text-sm font-medium text-red-600">{receiptError}</p>}
        {!data.receiptImage && data.receiptKind !== 'pdf' && (
          <label className="mt-3 flex items-center gap-2 text-xs text-slate-500">
            <input
              type="checkbox"
              checked={data.hasReceipt}
              onChange={(e) => set({ hasReceipt: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-brand focus:ring-brand"
            />
            I have a paper receipt (I’ll hand it in)
          </label>
        )}
      </Step>

      {/* 2 · details */}
      <Step n={2} title="Details">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Merchant">
            <Input
              value={data.merchant}
              onChange={(e) => set({ merchant: e.target.value })}
              placeholder="Blue Bottle Coffee"
            />
          </Field>
          <Field
            label="Bill total"
            hint={
              showItems && !amountTouched
                ? 'Calculated from the items below — type to override.'
                : foreign
                  ? `As printed on the receipt, in ${receiptCurrency}.`
                  : undefined
            }
          >
            <div className="flex gap-2">
              <Select
                aria-label="Receipt currency"
                value={receiptCurrency}
                onChange={(e) => {
                  const c = normCurrency(e.target.value);
                  set({ currency: c === homeCurrency ? undefined : c, fx: undefined });
                }}
                className="w-24 shrink-0"
              >
                {[homeCurrency, ...COMMON_CURRENCIES.filter((c) => c !== homeCurrency)].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
              {foreign ? (
                <NumberField
                  decimals
                  prefix={formatMoney(0, receiptCurrency).replace(/[\d.,\s]/g, '') || receiptCurrency}
                  value={data.amount === '' ? '' : parseAmount(data.amount)}
                  onValueChange={(n) => {
                    setAmountTouched(true);
                    set({ amount: n === undefined ? '' : String(n) });
                  }}
                  placeholder="0"
                  className="font-semibold"
                  wrapperClassName="min-w-0 flex-1"
                />
              ) : (
                <MoneyInput
                  decimals
                  value={data.amount === '' ? '' : parseAmount(data.amount)}
                  onValueChange={(n) => {
                    setAmountTouched(true);
                    set({ amount: n === undefined ? '' : String(n) });
                  }}
                  placeholder="0.00"
                  className="font-semibold"
                  wrapperClassName="min-w-0 flex-1"
                />
              )}
            </div>
            {foreign && (
              <p
                className={cn(
                  'mt-1.5 text-xs',
                  preview.fx?.estimated || !preview.fx ? 'text-amber-700' : 'text-slate-500'
                )}
                data-testid="fx-conversion"
              >
                {preview.fx ? (
                  <>
                    {formatMoney(parseAmount(data.amount), receiptCurrency)}{' '}
                    <span className="font-semibold">(≈ {formatMoney(preview.amount, homeCurrency)})</span> ·{' '}
                    {fxRateLabel(preview.fx)}
                    {preview.fx.estimated && ' — a manager will confirm the amount, so it won’t auto-approve.'}
                  </>
                ) : (
                  fxError || `Looking up the ${receiptCurrency} rate…`
                )}
              </p>
            )}
          </Field>
          <Field label="Category">
            <Select
              value={data.category}
              onChange={(e) => set({ category: e.target.value as ExpenseCategory })}
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <Field label="Date">
            <Input type="date" value={data.date} onChange={(e) => set({ date: e.target.value })} />
          </Field>
          <Field
            label="City"
            hint={`${city.label} · meals ${money(city.perDiem.meals)}/day · lodging ${money(city.perDiem.lodging)}/night`}
          >
            <CitySelect
              allowEmpty
              value={data.city}
              onSelect={(c) => set({ city: c })}
              suggestions={cityOptions}
              placeholder="Where was this spent? Search any city"
            />
          </Field>
          {data.category === 'Lodging' ? (
            <Field label="Nights">
              <Input
                inputMode="numeric"
                value={data.nights}
                onChange={(e) => set({ nights: e.target.value.replace(/[^0-9]/g, '') })}
                placeholder="1"
              />
            </Field>
          ) : (
            <Field label="Paid with">
              <Select
                value={data.paidWith ?? ''}
                onChange={(e) =>
                  set({ paidWith: (e.target.value || undefined) as ExpenseDraftData['paidWith'] })
                }
              >
                <option value="">Not specified</option>
                <option value="company">Company card</option>
                <option value="personal">Personal card — reimburse me</option>
              </Select>
            </Field>
          )}
          <Field label="Trip (optional)">
            <Select
              value={data.tripId}
              onChange={(e) => {
                const t = myTrips.find((b) => b.id === e.target.value);
                const dest =
                  t?.destination ?? (t?.type === 'hotel' ? t.title.split(',').slice(1).join(',').trim() : '');
                set({ tripId: e.target.value, ...(dest && !data.city ? { city: dest } : {}) });
              }}
            >
              <option value="">Not tied to a trip</option>
              {myTrips.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {shortDate(t.startDate)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note (optional)">
            <Input
              value={data.note}
              onChange={(e) => set({ note: e.target.value })}
              placeholder="Client dinner — Acme"
            />
          </Field>
        </div>
      </Step>

      {/* 3 · items */}
      <Step
        n={3}
        title="Items"
        aside={
          scanned ? (
            <span className="text-xs font-medium text-slate-400">From your scan</span>
          ) : mustItemize ? (
            <span className="text-xs font-semibold text-amber-700">Required by your company</span>
          ) : (
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-500">
              Itemize this bill
              <Switch
                on={data.itemize}
                onClick={() =>
                  set({
                    itemize: !data.itemize,
                    lineItems:
                      !data.itemize && data.lineItems.length === 0 ? [newLineItem()] : data.lineItems,
                  })
                }
              />
            </label>
          )
        }
      >
        {showItems ? (
          <>
            {mustItemize && (
              <p className="mb-3 text-xs text-slate-500">
                Your company asks for every item on manually entered bills
                {settings.itemizeOver != null ? ` over ${money(settings.itemizeOver)}` : ''}.
              </p>
            )}
            <LineItemsEditor
              items={data.lineItems.length ? data.lineItems : [newLineItem()]}
              onItems={(lineItems) => set({ lineItems })}
              tax={data.tax}
              tip={data.tip}
              adjustments={data.adjustments}
              onTax={(tax) => set({ tax })}
              onTip={(tip) => set({ tip })}
              onAdjustments={(adjustments) => set({ adjustments })}
              recon={ev.recon}
              receiptSubtotal={data.receiptSubtotal}
              requiredExplanations={needs.items}
              scanned={scanned && scanInfo?.source === 'veryfi'}
              onUseComputedTotal={() => {
                setAmountTouched(true);
                set({ amount: String(ev.recon.computed) });
              }}
            />
          </>
        ) : (
          <p className="text-sm text-slate-400">
            Optional — list each item to make review faster. Scanning a receipt itemizes it for you.
          </p>
        )}
      </Step>

      {/* 4 · explanation */}
      <Step n={4} title="Explanation">
        {showBillExp ? (
          <div>
            {billNeed.length > 0 && (
              <p className="mb-1.5 text-xs font-semibold text-red-600">
                Required — your company asks for an explanation on {billNeed.join(' and ')}.
              </p>
            )}
            <TextArea
              tone="red"
              value={data.explanation}
              onChange={(explanation) => set({ explanation })}
              placeholder="Explain this bill — who it was for and why it was needed."
            />
            {billNeed.length === 0 && (
              <button
                type="button"
                onClick={() => set({ explanation: '', showBillExplanation: false })}
                className="mt-0.5 text-xs text-slate-400 hover:text-slate-600"
              >
                Remove explanation
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => set({ showBillExplanation: true })}
            className="text-sm font-semibold text-red-600 hover:underline"
          >
            + Add explanation for the entire bill
          </button>
        )}
        <p className="mt-2 text-xs text-slate-400">
          Explanations show in red to your approver
          {showItems ? '. Add one to a single item with “Add explanation” on that line.' : '.'}
        </p>
      </Step>

      {/* policy + approval preview */}
      <div className="rounded-2xl border border-slate-200 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Policy check</p>
        <div className="mt-2 space-y-1.5 text-sm">
          {ev.status === 'in' ? (
            <p className="flex items-center gap-1.5 font-medium text-emerald-600">
              <Check className="h-4 w-4" /> Within policy{data.city ? ` for ${data.city.split(',')[0]}` : ''}.
            </p>
          ) : (
            ev.notes.map((n) => (
              <p
                key={n}
                className={cn(
                  'flex items-start gap-1.5 font-medium',
                  ev.status === 'out' ? 'text-red-600' : 'text-amber-700'
                )}
              >
                <Shield className="mt-0.5 h-4 w-4 shrink-0" /> {n}
              </p>
            ))
          )}
        </div>
        <div className="mt-3 border-t border-slate-100 pt-3 text-sm">
          {willAuto && auto.approval ? (
            <p className="flex items-start gap-1.5 font-semibold text-brand-dark dark:text-brand">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Will be auto-approved when you submit
                <span className="block font-normal text-slate-500">{auto.approval.rule}</span>
              </span>
            </p>
          ) : (
            <div>
              <p className="font-medium text-slate-700">Goes to your manager for review.</p>
              {settings.autoApprove.enabled && auto.why.length > 0 && preview.amount > 0 && (
                <p className="mt-0.5 text-xs text-slate-400">Not auto-approved: {auto.why.join(' ')}</p>
              )}
            </div>
          )}
          {nearPa && preview.amount > 0 && (
            <div className="mt-2.5 rounded-lg bg-slate-50 p-2.5 text-xs">
              <p className="font-semibold text-slate-700">
                Your pre-approval #{preApprovalRef(nearPa)} · {nearPa.description} ({money2(nearPa.estimate)})
              </p>
              <ul className="mt-1 space-y-0.5">
                {preApprovalChecks(preview, nearPa, settings.autoApprove.tolerancePct).map((c) => (
                  <li key={c.label} className={c.ok ? 'text-emerald-600' : 'text-red-600'}>
                    {c.ok ? '✓' : '✕'} {c.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {viewReceipt && data.receiptImage && data.receiptKind !== 'pdf' && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
          onClick={() => setViewReceipt(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={data.receiptImage}
            alt="Receipt"
            className="max-h-[90vh] max-w-full rounded-xl bg-white p-1 shadow-2xl"
          />
        </div>
      )}
    </Drawer>
  );
}

function Step({
  n,
  title,
  aside,
  children,
}: {
  n: number;
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-slate-100 text-xs font-bold text-slate-500">
            {n}
          </span>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Switch({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="switch"
      aria-checked={on}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors',
        on ? 'bg-brand' : 'bg-slate-200 dark:bg-slate-600'
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
          on ? 'left-[22px]' : 'left-0.5'
        )}
      />
    </button>
  );
}
