'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/app/Logo';
import { Button, Field, Input, cn } from '@/components/app/ui';
import { ArrowRight, Building, Check, Lock, Plane, Sparkles, Users } from '@/components/icons';
import { authJoin, authJoinLookup, authResend, authVerify, commitRealLogin } from '@/lib/auth/client';

type Step = 'email' | 'profile' | 'verify';

const STEPS: { key: Step; label: string; icon: typeof Plane }[] = [
  { key: 'email', label: 'Your work email', icon: Building },
  { key: 'profile', label: 'Your profile', icon: Users },
  { key: 'verify', label: 'Verify', icon: Lock },
];

type Match = { name: string; via: 'invite' | 'domain' } | null;

/**
 * Employee sign-up. A teammate enters their work email; the server matches it
 * to their company — an invite from an admin, or the company's verified email
 * domain when self-join is on — then they set a password, confirm the emailed
 * code, and land in their company's workspace as a traveler. Companies
 * themselves are created via /signup.
 */
export default function JoinPage() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [companyHint, setCompanyHint] = useState<string | undefined>();
  const [match, setMatch] = useState<Match>(null);
  const [freeMail, setFreeMail] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedFor, setCheckedFor] = useState('');

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [title, setTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resent, setResent] = useState(false);

  // Prefill from the invite link (?email=…&company=…).
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const e = q.get('email');
      if (e) setEmail(e);
      const c = q.get('company');
      if (c) setCompanyHint(c);
    } catch {
      /* ignore */
    }
  }, []);

  const em = email.trim().toLowerCase();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em);

  // Look the company up as they type (debounced).
  const seq = useRef(0);
  useEffect(() => {
    if (!emailOk) {
      setMatch(null);
      setFreeMail(false);
      setCheckedFor('');
      return;
    }
    const n = ++seq.current;
    setChecking(true);
    const t = setTimeout(async () => {
      const r = await authJoinLookup(em, companyHint);
      if (n !== seq.current) return;
      setMatch(r.company);
      setFreeMail(!!r.freeMail);
      setCheckedFor(em);
      setChecking(false);
    }, 400);
    return () => clearTimeout(t);
  }, [em, emailOk, companyHint]);

  const ready = emailOk && checkedFor === em && !checking;
  const pwOk = password.length >= 8;
  const pwMatch = password === password2;
  const profileOk = firstName.trim() && lastName.trim() && pwOk && pwMatch;

  const submitProfile = async () => {
    setError('');
    setBusy(true);
    const res = await authJoin({
      email: em,
      password,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      title: title.trim(),
      department: department.trim(),
      company: companyHint,
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setCode('');
    setStep('verify');
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    const res = await authVerify(em, code.trim());
    setBusy(false);
    if (res.error || !res.account) {
      setError(res.error || 'That code is invalid or has expired.');
      return;
    }
    commitRealLogin(res.account, match?.name);
  };

  const idx = STEPS.findIndex((x) => x.key === step);

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-[300px_1fr]">
      {/* rail */}
      <aside className="hidden flex-col border-r border-slate-200 bg-white px-6 py-7 lg:flex">
        <Link href="/" className="flex items-center gap-2.5">
          <Logo imgClassName="h-7" />
        </Link>
        <nav className="mt-9 flex-1 space-y-1">
          {STEPS.map((s, i) => {
            const SIcon = s.icon;
            const done = i < idx;
            const active = i === idx;
            return (
              <div
                key={s.key}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm',
                  active ? 'bg-brand/10 font-semibold text-slate-900' : 'text-slate-500'
                )}
              >
                <span
                  className={cn(
                    'grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs',
                    done
                      ? 'bg-brand text-navy-deep'
                      : active
                        ? 'bg-brand/20 text-brand-dark ring-1 ring-brand/40'
                        : 'bg-slate-100 text-slate-400'
                  )}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : <SIcon className="h-3.5 w-3.5" />}
                </span>
                {s.label}
              </div>
            );
          })}
        </nav>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-700">
            <Sparkles className="h-4 w-4 text-brand-dark" /> Earn as you travel
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Book in policy and rack up reward points on every trip — all free for your team.
          </p>
        </div>
      </aside>

      <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-5 py-10 sm:px-8">
        <div className="mb-6 lg:hidden">
          <Logo imgClassName="h-7" />
        </div>

        {/* STEP: email */}
        {step === 'email' && (
          <section className="flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">Join your team</p>
            <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Sign up with your work email
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              We&apos;ll match you to your company&apos;s travel program on HeyVacay.
            </p>

            <div className="mt-7">
              <Field label="Work email">
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  autoFocus
                  autoComplete="email"
                />
              </Field>
              {emailOk && (
                <div
                  role="status"
                  className={cn(
                    'mt-3 flex items-start gap-2 rounded-xl px-4 py-3 text-sm',
                    ready && match ? 'bg-brand/10 text-brand-dark' : 'bg-slate-100 text-slate-600'
                  )}
                >
                  <Building className="mt-0.5 h-4 w-4 shrink-0" />
                  {!ready ? (
                    <p>Looking for your company…</p>
                  ) : match ? (
                    <p>
                      <span className="font-semibold">{match.name}</span> is on HeyVacay
                      {match.via === 'invite' ? ' and has invited you' : ''} — you&apos;ll join once your
                      email is verified.
                    </p>
                  ) : freeMail ? (
                    <p>Use your work email — personal addresses can&apos;t join a company.</p>
                  ) : (
                    <p>
                      We couldn&apos;t find a company on HeyVacay for{' '}
                      <span className="font-semibold">@{em.split('@')[1]}</span>. Ask your travel admin
                      to invite you, or{' '}
                      <Link href="/signup" className="font-semibold text-brand-dark hover:underline">
                        set up your company
                      </Link>
                      .
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-9 flex items-center justify-between gap-3 border-t border-slate-200 pt-5">
              <Link href="/signin" className="text-sm font-medium text-slate-400 hover:text-slate-600">
                ← Sign in instead
              </Link>
              <Button onClick={() => setStep('profile')} disabled={!ready || !match}>
                Continue <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </section>
        )}

        {/* STEP: profile + password */}
        {step === 'profile' && (
          <section className="flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">
              Joining {match?.name ?? 'your team'}
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Set up your profile
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              So your bookings and approvals are set up right.
            </p>

            <div className="mt-7 grid gap-4 sm:grid-cols-2">
              <Field label="First name">
                <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Jordan" autoFocus autoComplete="given-name" />
              </Field>
              <Field label="Last name">
                <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Lee" autoComplete="family-name" />
              </Field>
              <Field label="Job title">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Account Executive" />
              </Field>
              <Field label="Department">
                <Input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Sales" />
              </Field>
              <Field label="Password">
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
                {password.length > 0 && !pwOk && <p className="mt-1 text-xs text-red-600">Use at least 8 characters.</p>}
              </Field>
              <Field label="Confirm password">
                <Input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
                {password2.length > 0 && !pwMatch && <p className="mt-1 text-xs text-red-600">Passwords don&apos;t match.</p>}
              </Field>
              <Field label="Work email">
                <Input value={em} readOnly />
              </Field>
            </div>

            {error && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

            <div className="mt-9 flex items-center justify-between gap-3 border-t border-slate-200 pt-5">
              <Button variant="ghost" onClick={() => { setError(''); setStep('email'); }}>
                Back
              </Button>
              <Button onClick={submitProfile} disabled={!profileOk || busy}>
                {busy ? 'Sending code…' : 'Send verification code'} <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </section>
        )}

        {/* STEP: verify */}
        {step === 'verify' && (
          <section className="flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">Confirm it&apos;s you</p>
            <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Check your inbox
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              We sent a 6-digit code to <span className="font-semibold text-slate-700">{em}</span>. Only verified
              work emails can join {match?.name ?? 'your company'}.
            </p>
            <form onSubmit={submitCode} className="mt-7 space-y-4">
              <Field label="Verification code">
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  autoFocus
                />
              </Field>
              {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
              <div className="flex items-center justify-between text-xs">
                <button type="button" onClick={() => { setError(''); setStep('profile'); }} className="font-medium text-slate-400 hover:text-slate-600">
                  ← Back
                </button>
                <button
                  type="button"
                  onClick={async () => { await authResend(em); setResent(true); }}
                  className="font-semibold text-brand-dark hover:underline"
                >
                  {resent ? 'Code re-sent ✓' : 'Resend code'}
                </button>
              </div>
              <div className="border-t border-slate-200 pt-5 text-right">
                <Button type="submit" disabled={code.length !== 6 || busy}>
                  {busy ? 'Verifying…' : `Join ${match?.name ?? 'your team'}`} <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
