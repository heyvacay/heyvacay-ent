'use client';

import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { provisionSignupCompany } from '@/lib/store';
import { Logo } from '@/components/app/Logo';
import { Button, Field, Input, cn } from '@/components/app/ui';
import { isWorkEmail, workEmailError } from '@/lib/validate';
import { money, num, todayISO } from '@/lib/format';
import type { OnboardingProfile } from '@/lib/types';
import { pushSignupToCrm } from '@/lib/crmBridge';
import { POINTS_RATE } from '@/lib/rewards';
import { MoneyInput } from '@/components/app/MoneyInput';
import { SignupVerify } from '@/components/app/SignupVerify';
import { TravelHistoryForm } from '@/components/app/TravelHistoryForm';
import type { TravelHistory } from '@/lib/travelHistory';
import { CelebrationOverlay } from '@/components/app/CelebrationOverlay';
import { markSignedIn } from '@/lib/session';
import {
  ArrowRight,
  Building,
  Check,
  Gift,
  Globe,
  Lock,
  Plane,
  Receipt,
  Sparkles,
} from '@/components/icons';

type Form = {
  firstName: string;
  lastName: string;
  companyName: string;
  workEmail: string;
  teamSize: string;
  tripsPerMonth: string;
  books: 'flights' | 'hotels' | 'both';
  annualSpend: number;
};

const INITIAL: Form = {
  firstName: '',
  lastName: '',
  companyName: '',
  workEmail: '',
  teamSize: '11–50',
  tripsPerMonth: '10–50',
  books: 'both',
  annualSpend: 500000,
};

// Base flow. The optional "Last year" details step is inserted right after
// "How you travel" only when the user opts into sharing more detail.
const BASE_STEPS = [
  { key: 'company', label: 'Company', icon: Building },
  { key: 'verify', label: 'Verify email', icon: Lock },
  { key: 'travel', label: 'How you travel', icon: Plane },
  { key: 'summary', label: 'Your savings', icon: Sparkles },
] as const;
const HISTORY_STEP = { key: 'history', label: 'Last year', icon: Receipt } as const;
type StepDef = { key: string; label: string; icon: typeof Building };

const TEAM_SIZES = ['1–10', '11–50', '51–200', '201–1,000', '1,000+'];
const TRIP_BANDS = ['Under 10', '10–50', '50–200', '200+'];
const SPEND_PRESETS = [100000, 500000, 1000000, 5000000];

/* ---------- building blocks ---------- */

function OptionCard({
  selected,
  onClick,
  title,
  icon: Icon,
}: {
  selected: boolean;
  onClick: () => void;
  title: string;
  icon?: typeof Plane;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex items-center gap-3 rounded-xl border p-4 text-left transition-all',
        selected
          ? 'border-brand bg-brand/8 ring-1 ring-brand/40'
          : 'border-slate-200 bg-white hover:border-slate-300'
      )}
    >
      {Icon && (
        <span
          className={cn(
            'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
            selected ? 'bg-brand/15 text-brand-dark' : 'bg-slate-100 text-slate-500'
          )}
        >
          <Icon className="h-5 w-5" />
        </span>
      )}
      <span className="text-sm font-semibold text-slate-800">{title}</span>
      {selected && (
        <span className="ml-auto grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand text-navy-deep">
          <Check className="h-3.5 w-3.5" />
        </span>
      )}
    </button>
  );
}

function Pills({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          onClick={() => onChange(o)}
          className={cn(
            'rounded-full px-4 py-2 text-sm font-medium transition-colors',
            value === o
              ? 'bg-slate-900 text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
          )}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function StepShell({
  eyebrow,
  title,
  blurb,
  children,
}: {
  eyebrow: string;
  title: string;
  blurb: string;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">
        {eyebrow}
      </p>
      <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
        {title}
      </h1>
      <p className="mt-2 max-w-xl text-sm text-slate-500">{blurb}</p>
      <div className="mt-7">{children}</div>
    </div>
  );
}

/* ---------- the flow ---------- */

export default function SignupPage() {
  // Every self-signup is a brand-new company with its own id (kept for the
  // whole signup, so the login registered at the email step and the workspace
  // created at the end are the same tenant — never the demo company).
  const [companyId] = useState(() => {
    try {
      const saved = sessionStorage.getItem('hv_signup_company_id');
      if (saved) return saved;
      const id = `co_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem('hv_signup_company_id', id);
      return id;
    } catch {
      return `co_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    }
  });
  const router = useRouter();

  const [started, setStarted] = useState(false);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Form>(INITIAL);
  const [emailVerified, setEmailVerified] = useState(false);
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [history, setHistory] = useState<TravelHistory>({});
  const [historyDetails, setHistoryDetails] = useState(false);
  const [wantDetails, setWantDetails] = useState(false);
  const [celebrate, setCelebrate] = useState(false);

  // The step list: insert the optional "Last year" step after "How you travel"
  // only when the user opts in. Keeps the default flow short.
  const steps: StepDef[] = useMemo(() => {
    const base = BASE_STEPS as readonly StepDef[];
    if (!wantDetails) return [...base];
    const i = base.findIndex((s) => s.key === 'travel');
    return [...base.slice(0, i + 1), HISTORY_STEP, ...base.slice(i + 1)];
  }, [wantDetails]);

  const pwLongEnough = password.length >= 8;
  const pwMatch = password.length > 0 && password === password2;
  const passwordReady = pwLongEnough && pwMatch;

  const set = <K extends keyof Form>(k: K, v: Form[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const estimate = useMemo(
    () => Math.round(form.annualSpend * 0.15),
    [form.annualSpend]
  );

  const canContinue = () => {
    if (steps[step].key === 'company')
      return (
        form.firstName.trim().length > 0 &&
        form.lastName.trim().length > 0 &&
        form.companyName.trim().length > 1 &&
        isWorkEmail(form.workEmail)
      );
    if (steps[step].key === 'verify') return emailVerified && passwordReady;
    if (steps[step].key === 'travel') return form.annualSpend > 0;
    return true;
  };

  const next = () => setStep((s) => Math.min(steps.length - 1, s + 1));
  const back = () => setStep((s) => Math.max(0, s - 1));

  const finish = () => {
    // Sensible defaults for everything we didn't ask up front — all editable in
    // the app (Policies, Integrations, People) right after sign-up.
    const profile: OnboardingProfile = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      companyName: form.companyName.trim(),
      workEmail: form.workEmail.trim(),
      teamSize: form.teamSize,
      hq: '',
      currency: 'USD',
      tripsPerMonth: form.tripsPerMonth,
      books: form.books,
      geography: 'mixed',
      annualSpend: form.annualSpend,
      bookingTool: 'Nothing formal yet',
      expenseTool: 'Spreadsheets',
      integrations: ['quickbooks', 'bamboohr'],
      invites: [],
      estimatedSavings: estimate,
      completedAt: todayISO(),
      travelHistory:
        history.lastYearSpend || history.dominantCategory || history.quarters?.some((q) => q.spend > 0)
          ? history
          : undefined,
    };
    const domain = profile.workEmail.split('@')[1]?.toLowerCase() ?? '';
    // Create the company as its own account (local + shared server store).
    provisionSignupCompany({ id: companyId, name: profile.companyName, domain }, profile);
    // Notify the CRM (shared Nova book): add the company + a welcome task.
    pushSignupToCrm({
      companyId,
      companyName: profile.companyName,
      workEmail: profile.workEmail,
      annualSpend: profile.annualSpend,
      teamSize: Number(form.teamSize) || undefined,
    });
    // The owner just went through signup — don't also show them the
    // first-login welcome flow inside the app.
    try {
      localStorage.setItem(`hv_ent_welcomed_hv_ent_acct_${companyId}_u_admin`, '1');
      sessionStorage.removeItem('hv_signup_company_id');
    } catch {
      /* ignore */
    }
    markSignedIn();
    setCelebrate(true);
  };

  /* ----- signup celebration ----- */
  if (celebrate) {
    const firstName = form.firstName.trim() || 'there';
    const company = form.companyName.trim() || 'Your company';
    return (
      <CelebrationOverlay
        headline={
          <>
            {company} is about to travel smart
            <br />
            and <span className="text-brand">save a serious amount.</span>
          </>
        }
        sub={`Thanks for signing up, ${firstName}! Your travel program is live — below-market fares, spend on budget, and rewards on every trip.`}
        cta="Enter your dashboard →"
        onCta={() => router.push('/app/dashboard')}
        footnote="Set up policies, invite your team and connect integrations anytime."
      />
    );
  }

  /* ----- welcome gate ----- */
  if (!started) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 px-5 py-12">
        <div className="w-full max-w-lg text-center">
          <div className="flex justify-center">
            <Logo imgClassName="h-8" />
          </div>
          <h1 className="mt-6 font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
            Set up your travel program in under a minute
          </h1>
          <p className="mx-auto mt-3 max-w-md text-slate-500">
            Three quick questions and we&apos;ll show you exactly what you&apos;ll
            save. Policies, integrations and your team all set up with smart
            defaults you can tweak anytime.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Check className="h-4 w-4 text-brand-dark" /> Free for companies
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Check className="h-4 w-4 text-brand-dark" /> No credit card
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-4 w-4 text-brand-dark" /> Your data stays yours
            </span>
          </div>
          <Button className="mt-8" onClick={() => setStarted(true)}>
            Get started <ArrowRight className="h-4 w-4" />
          </Button>
          <p className="mt-4 text-sm text-slate-400">
            Already have an account?{' '}
            <Link href="/app" className="font-semibold text-brand-dark hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    );
  }

  const Icon = steps[step].icon;
  const pct = Math.round(((step + 1) / steps.length) * 100);

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-[300px_1fr]">
      {/* rail */}
      <aside className="hidden flex-col border-r border-slate-200 bg-white px-6 py-7 lg:flex">
        <Link href="/" className="flex items-center gap-2.5">
          <Logo imgClassName="h-7" />
        </Link>

        <nav className="mt-9 flex-1 space-y-1">
          {steps.map((s, i) => {
            const SIcon = s.icon;
            const done = i < step;
            const active = i === step;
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
          <p className="text-sm font-semibold text-slate-700">Free, forever</p>
          <p className="mt-1 text-xs text-slate-400">
            Companies never pay. We earn a small commission on each booking — only
            when you save.
          </p>
        </div>
      </aside>

      {/* content */}
      <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col px-5 py-7 sm:px-8">
        {/* progress */}
        <div className="mb-8">
          <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-400">
            <span className="inline-flex items-center gap-1.5 text-brand-dark">
              <Icon className="h-4 w-4" /> Step {step + 1} of {steps.length}
            </span>
            <span>{pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-brand transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        <div className="flex-1">
          {/* STEP: company */}
          {steps[step].key === 'company' && (
            <StepShell
              eyebrow="About your company"
              title="Who are we setting up?"
              blurb="Just the essentials — everything else has a smart default you can change later."
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name">
                  <Input
                    value={form.firstName}
                    onChange={(e) => set('firstName', e.target.value)}
                    placeholder="Danil"
                    autoFocus
                  />
                </Field>
                <Field label="Last name">
                  <Input
                    value={form.lastName}
                    onChange={(e) => set('lastName', e.target.value)}
                    placeholder="Babadjanov"
                  />
                </Field>
                <Field label="Company name">
                  <Input
                    value={form.companyName}
                    onChange={(e) => set('companyName', e.target.value)}
                    placeholder="Northwind Robotics"
                  />
                </Field>
                <Field label="Your work email">
                  <Input
                    type="email"
                    value={form.workEmail}
                    onChange={(e) => set('workEmail', e.target.value)}
                    placeholder="you@company.com"
                  />
                  {workEmailError(form.workEmail) && (
                    <p className="mt-1 text-xs text-red-600">{workEmailError(form.workEmail)}</p>
                  )}
                </Field>
              </div>
              <p className="mb-2 mt-6 text-sm font-medium text-slate-700">Team size</p>
              <Pills
                options={TEAM_SIZES}
                value={form.teamSize}
                onChange={(v) => set('teamSize', v)}
              />
            </StepShell>
          )}

          {/* STEP: verify email */}
          {steps[step].key === 'verify' && (
            <StepShell
              eyebrow="Confirm it's you"
              title="Verify your work email"
              blurb="We sent a code to make sure we're setting up the right account — this becomes the owner login for your company."
            >
              <div className="space-y-2">
                <div>
                  <p className="text-sm font-semibold text-slate-800">Create your password</p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    This secures the owner login for {form.companyName || 'your company'}. At least
                    8 characters.
                  </p>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <Field label="Password">
                      <Input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        autoFocus
                        disabled={emailVerified}
                      />
                      {password.length > 0 && !pwLongEnough && (
                        <p className="mt-1 text-xs text-red-600">Use at least 8 characters.</p>
                      )}
                    </Field>
                    <Field label="Confirm password">
                      <Input
                        type="password"
                        value={password2}
                        onChange={(e) => setPassword2(e.target.value)}
                        placeholder="••••••••"
                        disabled={emailVerified}
                      />
                      {password2.length > 0 && !pwMatch && (
                        <p className="mt-1 text-xs text-red-600">Passwords don&apos;t match.</p>
                      )}
                    </Field>
                  </div>
                </div>

                {emailVerified ? (
                  <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">
                    <Check className="h-4 w-4" /> {form.workEmail} verified — you&apos;re all set.
                    Continue.
                  </div>
                ) : passwordReady ? (
                  <SignupVerify
                    email={form.workEmail.trim()}
                    company={form.companyName}
                    companyId={companyId}
                    firstName={form.firstName.trim()}
                    lastName={form.lastName.trim()}
                    password={password}
                    onVerified={() => setEmailVerified(true)}
                  />
                ) : (
                  <p className="mt-2 text-xs text-slate-400">
                    Set your password above, then we&apos;ll email a code to verify{' '}
                    {form.workEmail || 'your email'}.
                  </p>
                )}
              </div>
            </StepShell>
          )}

          {/* STEP: travel */}
          {steps[step].key === 'travel' && (
            <StepShell
              eyebrow="How your team travels"
              title="This is where your savings come from"
              blurb="A couple of taps so we can route your team to below-market fares."
            >
              <p className="mb-2 text-sm font-medium text-slate-700">
                Trips per month
              </p>
              <Pills
                options={TRIP_BANDS}
                value={form.tripsPerMonth}
                onChange={(v) => set('tripsPerMonth', v)}
              />

              <p className="mb-2 mt-6 text-sm font-medium text-slate-700">
                What do you book most?
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                {(
                  [
                    ['flights', 'Flights', Plane],
                    ['hotels', 'Hotels', Receipt],
                    ['both', 'Both', Globe],
                  ] as const
                ).map(([v, label, Ic]) => (
                  <OptionCard
                    key={v}
                    title={label}
                    icon={Ic}
                    selected={form.books === v}
                    onClick={() => set('books', v)}
                  />
                ))}
              </div>

              <p className="mb-2 mt-6 text-sm font-medium text-slate-700">
                Estimated annual travel spend
              </p>
              <Pills
                options={SPEND_PRESETS.map((v) => money(v))}
                value={money(form.annualSpend)}
                onChange={(v) => {
                  const match = SPEND_PRESETS.find((p) => money(p) === v);
                  if (match) set('annualSpend', match);
                }}
              />
              <div className="mt-3 max-w-xs">
                <label className="mb-1.5 block text-xs font-medium text-slate-500">
                  Or enter a custom amount
                </label>
                <MoneyInput
                  placeholder="e.g. 2,500,000"
                  value={form.annualSpend || undefined}
                  onValueChange={(v) => set('annualSpend', v ?? 0)}
                />
              </div>
              <div className="mt-4 flex items-start gap-2 rounded-xl bg-brand/8 px-4 py-3 text-sm text-slate-600">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark" />
                <p>
                  At {money(form.annualSpend)} a year, companies like yours
                  typically save around{' '}
                  <span className="font-semibold text-slate-800">
                    {money(estimate)}
                  </span>{' '}
                  with HeyVacay.
                </p>
              </div>

              {/* Opt-in to a deeper picture. Only when checked do we add the
                  "Last year" step. The checkmark animates in when toggled on. */}
              <button
                type="button"
                onClick={() => setWantDetails((v) => !v)}
                aria-pressed={wantDetails}
                className={
                  'mt-5 flex w-full items-start gap-3 rounded-xl border p-4 text-left transition ' +
                  (wantDetails
                    ? 'border-brand bg-brand/5 ring-1 ring-brand/30'
                    : 'border-slate-200 hover:border-slate-300')
                }
              >
                <span
                  className={
                    'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border transition-all duration-200 ' +
                    (wantDetails
                      ? 'scale-100 border-brand bg-brand text-white'
                      : 'border-slate-300 bg-white text-transparent')
                  }
                >
                  <Check
                    className={
                      'h-3.5 w-3.5 transition-all duration-200 ' +
                      (wantDetails ? 'scale-100 opacity-100' : 'scale-50 opacity-0')
                    }
                  />
                </span>
                <span>
                  <span className="block text-sm font-semibold text-slate-800">
                    Help us fine-tune your estimate with last year&apos;s numbers
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    Optional and takes a little longer, but it sharpens your savings
                    projection and sets smarter defaults. We&apos;ll add one quick step.
                  </span>
                </span>
              </button>
            </StepShell>
          )}

          {/* STEP: last year's travel (optional) */}
          {steps[step].key === 'history' && (
            <StepShell
              eyebrow="A little history (optional)"
              title="What did last year's travel look like?"
              blurb="Totally optional — but a rough picture helps us tune your savings estimate and set smart defaults. Skip it and you can add it later."
            >
              <TravelHistoryForm
                value={history}
                onChange={setHistory}
                details={historyDetails}
                onToggleDetails={setHistoryDetails}
              />
              <button
                type="button"
                onClick={next}
                className="mt-6 text-sm font-medium text-slate-400 hover:text-slate-600"
              >
                Skip for now →
              </button>
            </StepShell>
          )}

          {/* STEP: summary */}
          {steps[step].key === 'summary' && (
            <StepShell
              eyebrow="Your program is ready"
              title={`Here's what ${form.companyName || 'your company'} will save`}
              blurb="Everything below is live the moment you enter your dashboard."
            >
              <div className="rounded-2xl border border-brand/30 bg-brand/8 p-6 text-center">
                <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark">
                  Estimated annual savings
                </p>
                <p className="mt-1 font-display text-5xl font-extrabold text-brand-dark">
                  {money(estimate)}
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  ~15% below market on {money(form.annualSpend)} of travel — plus{' '}
                  {num(Math.round(form.annualSpend * POINTS_RATE * 100))} reward points for your team.
                </p>
              </div>

              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {[
                  ['Company', form.companyName || '—'],
                  ['Team size', form.teamSize],
                  ['Trips / month', form.tripsPerMonth],
                  ['Annual travel spend', money(form.annualSpend)],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm"
                  >
                    <span className="text-slate-400">{k}</span>
                    <span className="font-medium text-slate-800">{v}</span>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex items-start gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-dark" />
                We&apos;ve pre-set a sensible travel policy. Tweak policies,
                connect integrations and invite your team from the dashboard —
                it&apos;s all one click away.
              </div>

              <div className="mt-5 flex items-center gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">
                <Gift className="h-4 w-4 shrink-0 text-brand-dark" />
                $0 setup, $0 subscription. You only ever pay suppliers — we take a
                small commission from them, never a fee from you.
              </div>
            </StepShell>
          )}
        </div>

        {/* nav */}
        <div className="mt-9 flex items-center justify-between gap-3 border-t border-slate-200 pt-5">
          {step > 0 ? (
            <Button variant="ghost" onClick={back}>
              Back
            </Button>
          ) : (
            <Link
              href="/"
              className="text-sm font-medium text-slate-400 hover:text-slate-600"
            >
              ← Home
            </Link>
          )}

          {steps[step].key === 'summary' ? (
            <Button onClick={finish}>
              Enter your dashboard <ArrowRight className="h-4 w-4" />
            </Button>
          ) : (
            <Button onClick={next} disabled={!canContinue()}>
              Continue <ArrowRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
