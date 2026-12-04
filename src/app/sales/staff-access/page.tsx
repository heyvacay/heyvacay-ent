'use client';

import { useEffect, useState } from 'react';
import { Button, Card, Field, Input, PageHeader } from '@/components/app/ui';

/**
 * HeyVacay staff sign-in for Nova: exchanges the shared NOVA_STAFF_TOKEN for a
 * signed, httpOnly staff cookie (12 h). Staff access is what lets Nova use the
 * routes that never allow anonymous callers (refunds, card charges, KYC,
 * member access) and keeps Nova working once ENT_REQUIRE_AUTH is on.
 * Interim until Nova has per-rep SSO.
 */
export default function StaffAccessPage() {
  const [status, setStatus] = useState<{ configured: boolean; staff: { name: string } | null } | null>(null);
  const [token, setToken] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await fetch('/api/auth/staff', { cache: 'no-store' });
      setStatus(await res.json());
    } catch {
      setStatus({ configured: false, staff: null });
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const signIn = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || 'Sign-in failed.');
      setToken('');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await fetch('/api/auth/staff', { method: 'DELETE' }).catch(() => {});
    await load();
  };

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title="Staff access" subtitle="Sign this browser in as HeyVacay staff for Nova." />
      <Card>
        {!status ? (
          <p className="text-sm text-slate-500">Checking…</p>
        ) : !status.configured ? (
          <p className="text-sm text-slate-500">
            Staff access isn&apos;t configured on this environment (NOVA_STAFF_TOKEN is not set).
          </p>
        ) : status.staff ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              Signed in as staff: <span className="font-semibold">{status.staff.name}</span>
            </p>
            <Button variant="ghost" onClick={signOut}>
              Sign out of staff access
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Your name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jane Rep" />
            </Field>
            <Field label="Staff token">
              <Input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </Field>
            {error && <p className="text-sm text-rose-600">{error}</p>}
            <Button onClick={signIn} disabled={busy || !token}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
