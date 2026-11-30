import type { ReactNode } from 'react';
import { Logo } from '@/components/app/Logo';
import { Check, Plane } from '@/components/icons';

/**
 * Shared layout for the sign-in / forgot / reset screens: a branded panel on
 * the left (desktop only) and a solid form panel on the right.
 *
 * The form panel sets its own background — the marketing site's body is dark
 * navy, so without one the light-styled form sat on navy with dark-on-dark
 * headings. The brand panel uses white/alpha text (not slate-*) so the global
 * dark-mode overrides can't dim it.
 */
export function AuthSplit({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* brand panel */}
      <aside className="relative hidden overflow-hidden bg-navy-deep text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-32 -top-32 h-[28rem] w-[28rem] rounded-full bg-brand/20 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-40 -left-24 h-[24rem] w-[24rem] rounded-full bg-cyan-500/10 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.6) 1px, transparent 1px)',
            backgroundSize: '44px 44px',
            maskImage: 'radial-gradient(ellipse at 60% 40%, black 30%, transparent 75%)',
            WebkitMaskImage: 'radial-gradient(ellipse at 60% 40%, black 30%, transparent 75%)',
          }}
        />

        <div className="relative">
          <Logo tone="light" imgClassName="h-7" />
        </div>

        <div className="relative max-w-md">
          <h1 className="font-display text-4xl font-bold leading-[1.1] tracking-tight">{title}</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-white/70">{sub}</p>

          {/* product glimpse */}
          <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.04] p-5 shadow-2xl shadow-black/30 backdrop-blur">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand/15 text-brand">
                  <Plane className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold">SFO → New York</p>
                  <p className="text-xs text-white/50">Booked by Dana · Sales</p>
                </div>
              </div>
              <span className="rounded-full bg-brand/15 px-2.5 py-1 text-[11px] font-semibold text-brand">
                In policy
              </span>
            </div>
            <div className="mt-4 flex items-center justify-between rounded-lg border border-white/10 px-3 py-2 text-sm">
              <span className="text-white/60">Market price</span>
              <span className="text-white/50 line-through">$842</span>
            </div>
            <div className="mt-2 flex items-center justify-between rounded-lg border border-brand/30 bg-brand/10 px-3 py-2 text-sm">
              <span className="font-semibold">HeyVacay price</span>
              <span className="font-display text-base font-bold text-brand">$716</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-white/[0.04] px-3 py-2">
                <p className="text-white/50">Company saves</p>
                <p className="font-display text-lg font-bold">$126</p>
              </div>
              <div className="rounded-lg bg-white/[0.04] px-3 py-2">
                <p className="text-white/50">Dana earns</p>
                <p className="font-display text-lg font-bold">179 pts</p>
              </div>
            </div>
          </div>

          <ul className="mt-6 space-y-2.5 text-sm text-white/80">
            {[
              '~15% below market on hotels',
              'Budgets and policy checked at booking',
              'Points on every trip — free for your company',
            ].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-brand/15 text-brand">
                  <Check className="h-3 w-3" />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-white/40">© 2026 HeyVacay, Inc.</p>
      </aside>

      {/* form panel */}
      <main className="flex min-h-screen items-center justify-center bg-white px-5 py-12 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Logo imgClassName="h-7" />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

/** Google "G" mark. */
export function GoogleMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

/** Microsoft four-square mark. */
export function MicrosoftMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="#F25022" d="M2 2h9.5v9.5H2z" />
      <path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z" />
      <path fill="#00A4EF" d="M2 12.5h9.5V22H2z" />
      <path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z" />
    </svg>
  );
}
