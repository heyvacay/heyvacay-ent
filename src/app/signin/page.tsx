'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AuthSplit, GoogleMark, MicrosoftMark } from '@/components/app/AuthSplit';
import { Lock } from '@/components/icons';
import { useStore } from '@/lib/store';
import { markSignedIn } from '@/lib/session';
import { authLogin, authVerify, authResend, commitRealLogin } from '@/lib/auth/client';

type Account = { key: string; id: string | null; name: string; domain: string };
const DEMO_KEY = 'hv_ent_demo_v2';
const ACCT_PREFIX = 'hv_ent_acct_';

type StoredUser = { id: string; name?: string; role?: string };
function readStored(key: string): { users?: StoredUser[]; company?: { id?: string; name?: string; domain?: string } } | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw).state ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * Sign-in for HeyVacay Enterprise. A front-end gate that routes into the chosen
 * company's workspace (the SAME workspace a Nova rep sets up, so rep edits are
 * visible here). Real SSO + work-email auth replaces this when the backend is up.
 */
export default function SignInPage() {
  const { state } = useStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // Real-auth state (demo bypass still works with password "demo").
  const [realBusy, setRealBusy] = useState(false);
  const [needsVerify, setNeedsVerify] = useState(false);
  const [code, setCode] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [resent, setResent] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([
    { key: DEMO_KEY, id: null, name: 'Demo company', domain: '' },
  ]);
  const [targetKey, setTargetKey] = useState<string>(DEMO_KEY);
  // Demo data vs. a brand-new-company experience.
  const [mode, setMode] = useState<'demo' | 'fresh'>('demo');
  useEffect(() => {
    try {
      setMode(localStorage.getItem('hv_ent_experience') === 'fresh' ? 'fresh' : 'demo');
    } catch {
      /* ignore */
    }
  }, []);
  const chooseDemo = () => {
    try {
      localStorage.setItem('hv_ent_experience', 'demo');
    } catch {
      /* ignore */
    }
    setMode('demo');
  };
  const startFresh = () => {
    try {
      localStorage.setItem('hv_ent_experience', 'fresh');
      // Wipe the default workspace + any active account so you truly start new.
      localStorage.removeItem('hv_ent_demo_v2');
      localStorage.removeItem('hv_ent_active_account');
      sessionStorage.removeItem('hv_view_as');
      sessionStorage.removeItem('hv_view_as_ctx');
    } catch {
      /* ignore */
    }
    window.location.href = '/signup';
  };

  // Enumerate every workspace in this browser so you can sign in as the actual
  // user of an account a rep set up — defaulting to the active one.
  useEffect(() => {
    const list: Account[] = [{ key: DEMO_KEY, id: null, name: 'Demo company', domain: '' }];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(ACCT_PREFIX)) continue;
        const st = readStored(k);
        list.push({
          key: k,
          id: st?.company?.id ?? k.slice(ACCT_PREFIX.length),
          name: st?.company?.name ?? 'Company',
          domain: st?.company?.domain ?? '',
        });
      }
      const active = localStorage.getItem('hv_ent_active_account');
      if (active) {
        const a = JSON.parse(active);
        if (a?.id && list.some((x) => x.id === a.id)) setTargetKey(ACCT_PREFIX + a.id);
      }
    } catch {
      /* ignore */
    }
    setAccounts(list);
  }, []);

  const target = accounts.find((a) => a.key === targetKey) ?? accounts[0];
  const targetUsers = (): StoredUser[] => readStored(targetKey)?.users ?? (state.users as StoredUser[]);

  const domain = email.includes('@') ? email.split('@')[1]?.trim() : '';
  const freeMail = /^(gmail|yahoo|outlook|hotmail|icloud|proton)\./i.test(domain ?? '');
  const showDomainJoin = !!domain && domain.includes('.') && !freeMail;

  // Commit the signed-in identity into the SELECTED account's workspace, point
  // the active-account pointer at it (so rep edits and the user's view share one
  // store), clear any rep overlay, then hard-navigate so /app re-reads it.
  const commitLogin = (userId: string, roleValue: string) => {
    try {
      const raw = localStorage.getItem(target.key);
      const parsed = raw
        ? (JSON.parse(raw) as { state?: Record<string, unknown> & { company?: { id?: string } }; role?: string })
        : null;
      // Only touch a COMPLETE cached workspace that belongs to this account;
      // otherwise hand the store a login hint and let it load the real data
      // (writing a partial stub here is what let demo data fill the gaps).
      if (parsed?.state?.company && (!target.id || parsed.state.company.id === target.id)) {
        localStorage.setItem(
          target.key,
          JSON.stringify({ ...parsed, state: { ...parsed.state, activeUserId: userId }, role: roleValue })
        );
      } else {
        localStorage.setItem(
          'hv_ent_login_user',
          JSON.stringify({ companyId: target.id ?? null, userId, role: roleValue })
        );
      }
      if (target.id) {
        localStorage.setItem(
          'hv_ent_active_account',
          JSON.stringify({ id: target.id, name: target.name, domain: target.domain })
        );
      } else {
        localStorage.removeItem('hv_ent_active_account');
      }
      sessionStorage.removeItem('hv_view_as');
      sessionStorage.removeItem('hv_view_as_ctx');
      markSignedIn();
    } catch {
      /* ignore storage errors — /app still loads a usable workspace */
    }
    window.location.href = '/app';
  };

  // Demo auth: demo@demo.com/demo = full access; firstname@demo.com/demo views
  // that specific user. Real SSO/work-email auth replaces this with the backend.
  const enterFullAccess = () => {
    const users = targetUsers();
    const owner =
      users.find((u) => u.id === 'u_admin') ??
      users.find((u) => u.role === 'admin') ??
      users[0];
    commitLogin(owner?.id ?? 'u_admin', owner?.role ?? 'admin');
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const em = email.trim().toLowerCase();
    const pwRaw = password.trim();

    // Demo bypass (unchanged): password "demo" routes into the demo workspace.
    if (pwRaw.toLowerCase() === 'demo') {
      if (em === 'demo@demo.com') {
        enterFullAccess();
        return;
      }
      if (em.endsWith('@demo.com')) {
        const first = em.split('@')[0];
        const match = targetUsers().find(
          (u) => (u.name ?? '').trim().toLowerCase().split(' ')[0] === first
        );
        if (match) {
          commitLogin(match.id, match.role ?? 'employee');
          return;
        }
        setError(`No demo user named "${first}" in ${target.name}. Try demo@demo.com for the owner.`);
        return;
      }
      setError('Use demo@demo.com for the owner, or firstname@demo.com to view a user.');
      return;
    }

    // Real login against the enterprise auth backend.
    setRealBusy(true);
    const res = await authLogin(em, pwRaw);
    setRealBusy(false);
    if (res.needsVerify) {
      setNeedsVerify(true);
      return;
    }
    if (res.error || !res.account) {
      setError(res.error || 'Invalid email or password.');
      return;
    }
    commitRealLogin(res.account, target.id ? target.name : undefined);
  };

  const submitVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setVerifyBusy(true);
    const res = await authVerify(email.trim(), code.trim());
    setVerifyBusy(false);
    if (res.error || !res.account) {
      setError(res.error || 'That code is invalid or has expired.');
      return;
    }
    commitRealLogin(res.account, target.id ? target.name : undefined);
  };

  const resendCode = async () => {
    await authResend(email.trim());
    setResent(true);
  };

  const SSO = [
    { label: 'Continue with Google', icon: <GoogleMark /> },
    { label: 'Continue with Microsoft', icon: <MicrosoftMark /> },
    { label: 'Continue with SSO (SAML)', icon: <Lock className="h-4 w-4 text-slate-500" /> },
  ];

  return (
    <AuthSplit
      title={<>Corporate travel &amp; expense, <span className="text-brand">free.</span></>}
      sub="Book flights and hotels in policy, keep spend on budget, and earn your team rewards on every trip."
    >

          {/* Demo data vs. brand-new-company experience */}
          <div className="mb-5 flex rounded-lg bg-slate-100 p-1 text-sm font-medium">
            <button
              onClick={chooseDemo}
              className={`flex-1 rounded-md px-3 py-1.5 transition ${mode === 'demo' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
            >
              Demo data
            </button>
            <button
              onClick={() => setMode('fresh')}
              className={`flex-1 rounded-md px-3 py-1.5 transition ${mode === 'fresh' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
            >
              New user experience
            </button>
          </div>

          {mode === 'fresh' ? (
            <div className="rounded-2xl border border-brand/30 bg-brand/5 p-5 text-center">
              <h2 className="font-display text-xl font-bold text-slate-900">Start as a brand-new company</h2>
              <p className="mx-auto mt-2 max-w-xs text-sm text-slate-500">
                Experience HeyVacay exactly as a new customer would — nothing pre-filled. You&apos;ll
                sign up, set a password and get walked through everything.
              </p>
              <p className="mt-3 rounded-lg bg-white/70 px-3 py-2 text-xs text-slate-500">
                This clears the demo workspace on <span className="font-semibold">this device</span> so
                you begin from zero.
              </p>
              <button
                onClick={startFresh}
                className="mt-4 w-full rounded-lg bg-brand py-2.5 text-sm font-semibold text-navy-deep shadow-sm hover:brightness-95"
              >
                Start fresh →
              </button>
              <button
                onClick={chooseDemo}
                className="mt-3 text-xs font-medium text-slate-400 hover:text-slate-600"
              >
                Never mind — use the demo
              </button>
            </div>
          ) : (
          <>
          <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900">Welcome back</h2>
          <p className="mt-1 text-sm text-slate-500">Sign in to your workspace.</p>

          {accounts.length > 1 && (
            <label className="mt-5 block">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">Workspace</span>
              <select
                value={targetKey}
                onChange={(e) => setTargetKey(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
              >
                {accounts.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.id ? a.name : 'Demo company (default)'}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-slate-400">
                Sign in as the real user of a company a rep set up — you&apos;ll see their live data.
              </span>
            </label>
          )}

          <div className="mt-6 space-y-2">
            {SSO.map((s) => (
              <button
                key={s.label}
                onClick={enterFullAccess}
                className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                {s.icon}
                {s.label}
              </button>
            ))}
          </div>

          <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
            <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" /> or work email <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
          </div>

          {needsVerify ? (
            <form onSubmit={submitVerify} className="space-y-4">
              <div className="rounded-lg bg-brand/10 px-3 py-2.5 text-xs text-brand-dark">
                We emailed a 6-digit code to <span className="font-semibold">{email.trim()}</span>.
                Enter it to confirm your email and sign in.
              </div>
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">Verification code</span>
                <input
                  inputMode="numeric"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-center text-lg font-semibold tracking-[0.4em] text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
                />
              </label>
              {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>}
              <button
                type="submit"
                disabled={verifyBusy || code.length < 6}
                className="w-full rounded-lg bg-brand py-2.5 text-sm font-semibold text-navy-deep shadow-sm hover:brightness-95 disabled:opacity-60"
              >
                {verifyBusy ? 'Verifying…' : 'Verify & sign in'}
              </button>
              <div className="flex items-center justify-between text-xs">
                <button type="button" onClick={() => { setNeedsVerify(false); setCode(''); setError(''); }} className="font-medium text-slate-400 hover:text-slate-600">
                  ← Back
                </button>
                <button type="button" onClick={resendCode} className="font-semibold text-brand-dark hover:underline">
                  {resent ? 'Code re-sent ✓' : 'Resend code'}
                </button>
              </div>
            </form>
          ) : (
          <form onSubmit={signIn} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">Work email</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
              />
            </label>
            {showDomainJoin && (
              <p className="rounded-lg bg-brand/10 px-3 py-2 text-xs text-brand-dark">
                First time here? If <span className="font-semibold">{domain}</span> is on HeyVacay,{' '}
                <Link href={`/join?email=${encodeURIComponent(email.trim())}`} className="font-semibold underline">
                  join your team
                </Link>{' '}
                with this email.
              </p>
            )}
            <label className="block">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700">Password</span>
                <Link href="/forgot" className="text-xs font-semibold text-brand-dark hover:underline">
                  Forgot password?
                </Link>
              </div>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
              />
            </label>
            {error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>
            )}
            <button
              type="submit"
              disabled={realBusy}
              className="w-full rounded-lg bg-brand py-2.5 text-sm font-semibold text-navy-deep shadow-sm hover:brightness-95 disabled:opacity-60"
            >
              {realBusy ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              <span className="font-semibold text-slate-600">Demo:</span> full access{' '}
              <code>demo@demo.com</code> · view a user <code>firstname@demo.com</code> (e.g.{' '}
              <code>danil@demo.com</code>). Password <code>demo</code>.
            </p>
          </form>
          )}

          <p className="mt-4 text-center text-sm text-slate-500">
            New here?{' '}
            <Link href="/signup" className="font-semibold text-brand-dark hover:underline">
              Set up your company
            </Link>
          </p>
          <p className="mt-1.5 text-center text-sm text-slate-500">
            Company already on HeyVacay?{' '}
            <Link
              href={showDomainJoin ? `/join?email=${encodeURIComponent(email.trim())}` : '/join'}
              className="font-semibold text-brand-dark hover:underline"
            >
              Join your team
            </Link>
          </p>
          <p className="mt-6 text-center text-xs text-slate-400">
            Internal team?{' '}
            <Link href="/sales" className="font-medium text-brand-dark hover:underline">
              Nova sales console
            </Link>
          </p>
          </>
          )}
    </AuthSplit>
  );
}
