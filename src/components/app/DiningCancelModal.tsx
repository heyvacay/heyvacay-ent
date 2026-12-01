'use client';

import { useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/app/ui';
import { Modal } from '@/components/app/expenses/ExpenseBits';
import { Check } from '@/components/icons';
import { cancelRestaurant } from '@/lib/restaurants';
import { shortDate, time12h } from '@/lib/format';
import type { DiningReservation } from '@/lib/diningReservations';

/** Where a guest manages OpenTable bookings when we don't have the direct link. */
const OPENTABLE_DASHBOARD = 'https://www.opentable.com/user/dining-dashboard';

type Step = 'confirm' | 'trying' | 'done' | 'redirect' | 'opened';

/**
 * Cancel flow for a dining reservation. We first ask OpenTable to cancel it
 * through the partner API. Only when OpenTable confirms is it marked cancelled
 * here. If OpenTable doesn't confirm (the partner account can't cancel, or the
 * call fails), the guest is sent to OpenTable's own manage page to press
 * "Cancel reservation" there, then confirms back so our records match.
 */
export function DiningCancelModal({
  reservation: r,
  onClose,
  onCancelled,
}: {
  reservation: DiningReservation;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const [step, setStep] = useState<Step>('confirm');
  const manageUrl = r.manageUrl || OPENTABLE_DASHBOARD;

  const tryCancel = async () => {
    if (r.source !== 'opentable') {
      onCancelled();
      setStep('done');
      return;
    }
    setStep('trying');
    const res = await cancelRestaurant({ restaurantId: r.restaurantId, confirmation: r.confirmation });
    if (res.cancelled) {
      onCancelled();
      setStep('done');
    } else {
      setStep('redirect');
    }
  };

  const goToOpenTable = () => {
    window.open(manageUrl, '_blank', 'noopener,noreferrer');
    setStep('opened');
  };

  const when = `${shortDate(r.date)} at ${time12h(r.time)}`;

  const footer =
    step === 'confirm' ? (
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Keep reservation
        </Button>
        <Button variant="danger" onClick={tryCancel}>
          Cancel reservation
        </Button>
      </div>
    ) : step === 'redirect' ? (
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Not now
        </Button>
        <Button onClick={goToOpenTable}>
          Go to OpenTable <ExternalLink className="h-4 w-4" />
        </Button>
      </div>
    ) : step === 'opened' ? (
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={goToOpenTable}>
          Open OpenTable again
        </Button>
        <Button variant="outline" onClick={onClose}>
          Not yet
        </Button>
        <Button
          onClick={() => {
            onCancelled();
            onClose();
          }}
        >
          <Check className="h-4 w-4" /> I cancelled it
        </Button>
      </div>
    ) : step === 'done' ? (
      <div className="flex justify-end">
        <Button onClick={onClose}>Done</Button>
      </div>
    ) : undefined;

  return (
    <Modal
      onClose={step === 'trying' ? () => {} : onClose}
      size="md"
      title={
        step === 'redirect' || step === 'opened'
          ? 'Cancel on OpenTable'
          : step === 'done'
            ? 'Reservation cancelled'
            : 'Cancel this reservation?'
      }
      footer={footer}
    >
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
        <p className="font-semibold text-slate-900">{r.restaurantName}</p>
        <p className="text-slate-500">
          {when} · party of {r.partySize} · conf. {r.confirmation}
        </p>
      </div>

      {step === 'confirm' && (
        <p className="mt-4 text-sm text-slate-600">
          We&apos;ll cancel it with OpenTable and let the restaurant know your table is free.
        </p>
      )}

      {step === 'trying' && (
        <p className="mt-4 flex items-center gap-2 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-brand-dark" /> Cancelling with OpenTable…
        </p>
      )}

      {step === 'done' && (
        <p className="mt-4 flex items-center gap-2 text-sm font-medium text-emerald-700">
          <Check className="h-4 w-4" /> Cancelled — the restaurant has been notified.
        </p>
      )}

      {step === 'redirect' && (
        <div className="mt-4 space-y-3 text-sm text-slate-600">
          <p className="font-medium text-slate-800">
            Cancellation must be done on OpenTable.
          </p>
          <p>
            You&apos;ll be redirected to OpenTable. Click <b>Cancel reservation</b> there to finish — then come
            back here and confirm.
          </p>
        </div>
      )}

      {step === 'opened' && (
        <div className="mt-4 space-y-3 text-sm text-slate-600">
          <p>
            OpenTable opened in a new tab. Click <b>Cancel reservation</b> there.
          </p>
          <p>Once it&apos;s cancelled on OpenTable, confirm below so your company&apos;s records match.</p>
        </div>
      )}
    </Modal>
  );
}
