import type { Metadata } from 'next';
import { StoreProvider } from '@/lib/store';
import { EventsProvider } from '@/lib/eventsStore';
import AppShell from '@/components/app/AppShell';
import { PendingApprovalsProvider } from '@/lib/pendingApprovals';

export const metadata: Metadata = {
  title: 'HeyVacay Enterprise — Console',
  robots: { index: false, follow: false },
};

export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <StoreProvider>
      <EventsProvider>
        {/* Undo-able approvals: countdowns outlive page navigation. */}
        <PendingApprovalsProvider>
          <AppShell>{children}</AppShell>
        </PendingApprovalsProvider>
      </EventsProvider>
    </StoreProvider>
  );
}
