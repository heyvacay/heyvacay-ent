import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import Nav from '@/components/Nav';
import { Logo } from '@/components/app/Logo';
import Reveal from '@/components/Reveal';
import { RewardsEstimator } from '@/components/RewardsEstimator';
import { POINTS_RATE, pointsFor } from '@/lib/rewards';
import {
  ArrowRight,
  Building,
  Check,
  Gift,
  Luggage,
  Plane,
  Route,
  Shield,
  Sparkles,
  Users,
  Wallet,
} from '@/components/icons';

/*
 * HeyVacay Rewards, explained. Reached only from the "Explore rewards" button
 * on the landing page — deliberately not in the nav, footer or sitemap, and
 * not indexed. Every number here is derived from `src/lib/rewards.ts` and the
 * redemption catalog in `src/app/app/rewards/page.tsx`; keep them in sync.
 */

export const metadata: Metadata = {
  title: 'HeyVacay Rewards — how points work',
  description:
    'How HeyVacay Enterprise rewards work: points on every hotel and flight booking, booker rewards, and personal travel credits — fully funded by HeyVacay, never your company.',
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

const GET_STARTED_URL = '/signup';
const SIGN_IN_URL = '/signin';

const RATE_PCT = `${(POINTS_RATE * 100).toFixed(2)}%`; // "0.25%"
const pts = (spend: number) => pointsFor({ type: 'hotel', marketPrice: spend, price: spend });
const num = (n: number) => n.toLocaleString('en-US');
const usd2 = (c: number) =>
  `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Mirrors the in-app redemption catalog (src/app/app/rewards/page.tsx). */
const CATALOG = [
  {
    icon: <Luggage />,
    title: 'Trip extras credit',
    cost: 1200,
    detail: '$12 toward seat selection or bags on a personal trip.',
  },
  {
    icon: <Gift />,
    title: 'Hotel stay credit',
    cost: 2000,
    detail: '$20 toward any personal HeyVacay hotel stay.',
  },
  {
    icon: <Plane />,
    title: 'Personal flight credit',
    cost: 3500,
    detail: '$35 toward a personal flight of your choice.',
  },
];

/* ------------------------------ building blocks ------------------------------ */

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-brand/25 bg-brand-soft px-3.5 py-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-brand">
      {children}
    </span>
  );
}

function SectionHeading({
  eyebrow,
  title,
  blurb,
  align = 'center',
}: {
  eyebrow: string;
  title: ReactNode;
  blurb?: ReactNode;
  align?: 'center' | 'left';
}) {
  return (
    <div className={align === 'center' ? 'mx-auto max-w-2xl text-center' : 'max-w-2xl'}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="mt-5 font-display text-3xl font-bold leading-[1.1] tracking-tight text-white sm:text-4xl">
        {title}
      </h2>
      {blurb && <p className="mt-4 text-base leading-relaxed text-muted sm:text-lg">{blurb}</p>}
    </div>
  );
}

function Glow({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute -z-10 rounded-full blur-[90px] ${className}`}
      style={{ background: 'rgba(35,227,239,0.2)' }}
    />
  );
}

function IconTile({ children }: { children: ReactNode }) {
  return (
    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand ring-1 ring-brand/20 [&>svg]:h-5 [&>svg]:w-5">
      {children}
    </span>
  );
}

/* ----------------------------------- page ----------------------------------- */

export default function RewardsExplainer() {
  const examples = [
    { label: 'Two nights in Austin', spend: 400 },
    { label: 'SFO → New York, round trip', spend: 716 },
    { label: 'A $1,000 trip', spend: 1000 },
    { label: 'A week in London', spend: 3200 },
  ];

  const faqs: { q: string; a: ReactNode }[] = [
    {
      q: 'How much is a point worth?',
      a: 'One point is worth one cent. 100 points = $1, so 2,000 points is a $20 credit.',
    },
    {
      q: 'What earns points?',
      a: `Hotel and flight bookings made through HeyVacay Enterprise earn ${RATE_PCT} of what the booking costs. Ground rides and restaurant reservations don't earn points.`,
    },
    {
      q: 'When do points show up?',
      a: 'As soon as the booking is confirmed. If your company routes the trip for approval, the points post when it’s approved.',
    },
    {
      q: 'Does my company pay for rewards?',
      a: 'No. Rewards are paid for out of the commission HeyVacay earns from the hotel or airline on each booking. Your company is never billed for points, and redeeming them costs the company nothing.',
    },
    {
      q: 'Whose points are they?',
      a: 'Yours. Points are earned by and belong to the employee — the company doesn’t hold, pool or spend them.',
    },
    {
      q: 'I book travel for other people. Do I earn anything?',
      a: 'Yes. The traveler earns the trip’s points, and you earn a separate booker reward: 1 point for every $1 the booking saved your company versus the market price. Savings are measured on hotels today; flights don’t carry a market reference price, so they don’t generate a booker reward.',
    },
    {
      q: 'Can I use points on work trips?',
      a: 'No — rewards are for you. Points redeem for credits toward personal travel, not company bookings.',
    },
    {
      q: 'What about the 2× and 3× earn?',
      a: `Bonus categories, limited-time multipliers and referral bonuses are configurable promotions within the program — they aren’t automatic. Outside a promotion, every booking earns the base ${RATE_PCT}, and that’s the rate this page’s examples use.`,
    },
    {
      q: 'Where do I see my balance?',
      a: 'In the Rewards tab of your HeyVacay Enterprise workspace — your available balance, lifetime earnings, every points entry and the redemption catalog.',
    },
  ];

  return (
    <div id="top" className="relative overflow-hidden">
      <Nav base="/" />

      {/* ================================ HERO ================================ */}
      <section className="relative px-5 pb-16 pt-32 sm:px-8 sm:pt-40">
        <div aria-hidden className="absolute inset-0 -z-10 grid-bg" />
        <Glow className="left-1/2 top-[-120px] h-[380px] w-[680px] -translate-x-1/2" />

        <div className="mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-[1.1fr_0.9fr]">
          <div className="text-center lg:text-left">
            <div className="flex justify-center lg:justify-start">
              <Eyebrow>
                <Sparkles className="h-3.5 w-3.5" /> HeyVacay Rewards
              </Eyebrow>
            </div>
            <h1 className="mt-6 font-display text-[40px] font-extrabold leading-[1.05] tracking-tight text-white sm:text-6xl">
              Book work travel.
              <br className="hidden sm:block" />{' '}
              <span className="text-gradient">Earn personal travel.</span>
            </h1>
            <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-muted lg:mx-0">
              Every hotel and flight you book through HeyVacay Enterprise earns points
              — {RATE_PCT} of the trip’s cost, where one point is one cent. The points
              are yours, you spend them on your own trips, and your company never pays
              a cent for them.
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row lg:justify-start">
              <a
                href={GET_STARTED_URL}
                className="group inline-flex w-full items-center justify-center gap-2 rounded-full bg-brand px-7 py-3.5 text-base font-bold text-navy-deep transition-all hover:shadow-glow sm:w-auto"
              >
                Get started free
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </a>
              <a
                href="#how"
                className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-line bg-white/5 px-7 py-3.5 text-base font-semibold text-white transition-colors hover:bg-white/10 sm:w-auto"
              >
                How it works
              </a>
            </div>
          </div>

          {/* the three numbers that define the program */}
          <Reveal className="mx-auto w-full max-w-md">
            <div className="grid gap-3">
              {[
                { big: RATE_PCT, t: 'of trip spend, back as points', d: 'On every hotel and flight booking.' },
                { big: '1¢', t: 'per point', d: '100 points = $1 toward personal travel.' },
                { big: '$0', t: 'cost to your company', d: 'Funded by HeyVacay’s booking commission.' },
              ].map((x) => (
                <div
                  key={x.t}
                  className="flex items-center gap-5 rounded-2xl border border-line bg-surface/80 p-5 backdrop-blur"
                >
                  <p className="w-[7.5rem] shrink-0 font-display text-[34px] font-extrabold leading-none text-gradient sm:text-4xl">{x.big}</p>
                  <div>
                    <p className="text-sm font-semibold text-white">{x.t}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted">{x.d}</p>
                  </div>
                </div>
              ))}
            </div>
          </Reveal>
        </div>
      </section>

      {/* ============================== HOW IT WORKS ============================== */}
      <section id="how" className="relative scroll-mt-20 px-5 py-16 sm:px-8">
        <div className="mx-auto max-w-7xl">
          <Reveal>
            <SectionHeading
              eyebrow="How it works"
              title={
                <>
                  Four steps, <span className="text-gradient">no fine print</span>
                </>
              }
              blurb="Nothing to enroll in and nothing to activate. If you book through HeyVacay Enterprise, you’re earning."
            />
          </Reveal>
          <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {[
              {
                icon: <Plane />,
                t: '1 · Book a trip',
                d: 'Book a hotel or flight through your company’s HeyVacay Enterprise workspace, inside your budget and policy.',
              },
              {
                icon: <Check />,
                t: '2 · It confirms',
                d: `When the booking is confirmed (or approved, if your company requires approval), ${RATE_PCT} of its cost posts to your balance.`,
              },
              {
                icon: <Wallet />,
                t: '3 · Watch it grow',
                d: 'Your Rewards tab shows your balance, lifetime earnings and every entry — trip by trip.',
              },
              {
                icon: <Gift />,
                t: '4 · Redeem',
                d: 'Trade points for credits toward your own personal flights, stays and trip extras.',
              },
            ].map((s, i) => (
              <Reveal key={s.t} delay={i * 80}>
                <div className="h-full rounded-2xl border border-line bg-surface/60 p-6">
                  <IconTile>{s.icon}</IconTile>
                  <h3 className="mt-4 font-display text-lg font-semibold text-white">{s.t}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{s.d}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ WORKED EXAMPLES ============================ */}
      <section id="examples" className="relative px-5 py-16 sm:px-8">
        <Glow className="right-[-140px] top-24 h-80 w-80" />
        <div className="mx-auto grid max-w-7xl items-start gap-10 lg:grid-cols-[1.05fr_0.95fr]">
          <div>
            <Reveal>
              <SectionHeading
                align="left"
                eyebrow="The math"
                title={
                  <>
                    What you actually <span className="text-gradient">earn</span>
                  </>
                }
                blurb={
                  <>
                    Points = trip cost × {RATE_PCT}, counted in cents. So a $1,000 trip earns{' '}
                    {num(pts(1000))} points, worth {usd2(pts(1000))}. We’d rather show you the real
                    number than an inflated one.
                  </>
                }
              />
            </Reveal>

            <Reveal>
              <div className="mt-8 overflow-hidden rounded-2xl border border-line bg-surface/60">
                <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 border-b border-line px-5 py-3 text-xs font-semibold uppercase tracking-wide text-muted sm:gap-x-8">
                  <span>Booking</span>
                  <span className="text-right">Points</span>
                  <span className="w-16 text-right">Worth</span>
                </div>
                {examples.map((e) => (
                  <div
                    key={e.label}
                    className="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 border-b border-line px-5 py-3.5 last:border-b-0 sm:gap-x-8"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">{e.label}</p>
                      <p className="text-xs text-muted">${num(e.spend)} trip cost</p>
                    </div>
                    <span className="text-right font-display text-base font-bold text-brand">
                      {num(pts(e.spend))}
                    </span>
                    <span className="w-16 text-right text-sm font-semibold text-mist">
                      {usd2(pts(e.spend))}
                    </span>
                  </div>
                ))}
              </div>
            </Reveal>

            <Reveal>
              <div className="mt-5 rounded-2xl border border-line bg-navy/50 p-5">
                <p className="text-sm font-semibold text-white">How fast does it add up?</p>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  A $20 hotel stay credit costs 2,000 points — about ${num(2000 / (POINTS_RATE * 100))} of
                  booked travel. Frequent travelers get there fastest, and people who arrange trips for
                  their team add booker rewards on top (below).
                </p>
              </div>
            </Reveal>
          </div>

          <Reveal className="lg:sticky lg:top-24">
            <RewardsEstimator />
          </Reveal>
        </div>
      </section>

      {/* ============================== BOOKER REWARDS ============================== */}
      <section id="bookers" className="relative px-5 py-16 sm:px-8">
        <div className="mx-auto max-w-7xl">
          <Reveal>
            <div className="grid gap-8 rounded-3xl border border-line bg-surface/50 p-7 sm:p-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
              <div>
                <Eyebrow>
                  <Users className="h-3.5 w-3.5" /> Booker rewards
                </Eyebrow>
                <h2 className="mt-5 font-display text-2xl font-bold leading-tight text-white sm:text-3xl">
                  Arrange travel for others? You earn too.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
                  Assistants, office managers and travel arrangers do a lot of booking. When you
                  book for a colleague, they earn the trip’s points as usual — and you earn a
                  separate booker reward of <span className="font-semibold text-white">1 point for every $1</span>{' '}
                  the booking saved your company versus the market price.
                </p>
                <p className="mt-3 text-xs leading-relaxed text-muted">
                  Savings are measured on hotels, where we have a market reference price. Flights
                  don’t carry one, so they don’t generate a booker reward — we don’t invent a
                  savings number to pay out on.
                </p>
              </div>

              <div className="rounded-2xl border border-line bg-navy/60 p-5 sm:p-6">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Example</p>
                <p className="mt-1 text-sm font-semibold text-white">
                  Dana books a 3-night hotel stay for Marcus
                </p>
                <div className="mt-4 space-y-2.5">
                  <div className="flex items-center justify-between rounded-xl border border-line px-4 py-2.5">
                    <span className="text-sm text-muted">Market price</span>
                    <span className="text-sm font-semibold text-muted line-through">$842</span>
                  </div>
                  <div className="flex items-center justify-between rounded-xl border border-brand/30 bg-brand-soft px-4 py-2.5">
                    <span className="text-sm font-semibold text-white">HeyVacay price</span>
                    <span className="font-display text-base font-bold text-brand">$716</span>
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2.5 text-center">
                  <div className="rounded-xl border border-line p-3">
                    <p className="font-display text-xl font-extrabold text-white">$126</p>
                    <p className="mt-0.5 text-[11px] leading-tight text-muted">Company saves</p>
                  </div>
                  <div className="rounded-xl border border-line p-3">
                    <p className="font-display text-xl font-extrabold text-brand">{num(pts(716))}</p>
                    <p className="mt-0.5 text-[11px] leading-tight text-muted">Marcus earns ({usd2(pts(716))})</p>
                  </div>
                  <div className="rounded-xl border border-line p-3">
                    <p className="font-display text-xl font-extrabold text-brand">126</p>
                    <p className="mt-0.5 text-[11px] leading-tight text-muted">Dana earns ($1.26)</p>
                  </div>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ================================ REDEEM ================================ */}
      <section id="redeem" className="relative px-5 py-16 sm:px-8">
        <div className="mx-auto max-w-7xl">
          <Reveal>
            <SectionHeading
              eyebrow="Redeem"
              title={
                <>
                  Spend them on <span className="text-gradient">your</span> travel
                </>
              }
              blurb="Points redeem for credits toward personal trips — not company bookings. Choose a reward from the catalog in your Rewards tab and redeem it in one click."
            />
          </Reveal>
          <div className="mt-12 grid gap-5 md:grid-cols-3">
            {CATALOG.map((r, i) => (
              <Reveal key={r.title} delay={i * 80}>
                <div className="flex h-full flex-col rounded-2xl border border-line bg-surface/60 p-6">
                  <div className="flex items-start justify-between gap-3">
                    <IconTile>{r.icon}</IconTile>
                    <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-bold text-brand">
                      {num(r.cost)} pts
                    </span>
                  </div>
                  <h3 className="mt-4 font-display text-lg font-semibold text-white">{r.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">{r.detail}</p>
                  <p className="mt-auto pt-4 text-xs text-muted">
                    ≈ ${num(r.cost / (POINTS_RATE * 100))} of booked travel
                  </p>
                </div>
              </Reveal>
            ))}
          </div>

          <Reveal>
            <div className="mt-6 flex flex-col gap-5 rounded-3xl border border-brand/25 bg-surface/60 p-7 sm:flex-row sm:items-start sm:p-9">
              <IconTile>
                <Route />
              </IconTile>
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="font-display text-lg font-semibold text-white">
                    One balance, work and personal
                  </h3>
                  <span className="rounded-full border border-brand/40 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-brand">
                    Coming soon
                  </span>
                </div>
                <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-muted">
                  Your rewards will link to your personal HeyVacay account at heyvacay.co. Use your
                  work email, or add a personal email, and the points you earn at work will pool with
                  your personal account automatically — so you can redeem them on real personal
                  flights and stays. Until then, your balance lives in your Rewards tab and redeems
                  from the catalog above.
                </p>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ============================ WHO PAYS FOR IT ============================ */}
      <section id="funding" className="relative px-5 py-16 sm:px-8">
        <div className="mx-auto max-w-5xl">
          <Reveal>
            <div className="rounded-3xl border border-line bg-surface/60 p-8 sm:p-12">
              <SectionHeading
                align="left"
                eyebrow="Who pays for it"
                title={
                  <>
                    Fully funded. <span className="text-gradient">Not by your company.</span>
                  </>
                }
              />
              <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted sm:text-base">
                HeyVacay earns a small commission from the hotel or airline on each booking — it’s
                already built into the price, the same way the rest of HeyVacay works. Rewards are
                paid out of that commission. Your company is never billed for points, and there’s no
                program fee, budget line or liability on its books.
              </p>
              <div className="mt-8 grid gap-4 sm:grid-cols-3">
                {[
                  {
                    icon: <Building />,
                    t: 'The company saves',
                    d: 'Managed hotel stays come in around 15% below market on average — that saving stays with the company and shows on every booking.',
                  },
                  {
                    icon: <Users />,
                    t: 'The employee earns',
                    d: `${RATE_PCT} of every hotel and flight booking, as points that belong to them.`,
                  },
                  {
                    icon: <Shield />,
                    t: 'HeyVacay earns commission',
                    d: 'From the supplier, on the booking. Never a subscription, seat or rewards fee from you.',
                  },
                ].map((x) => (
                  <div key={x.t} className="rounded-2xl border border-line bg-navy/50 p-5">
                    <IconTile>{x.icon}</IconTile>
                    <p className="mt-3 text-sm font-semibold text-white">{x.t}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted">{x.d}</p>
                  </div>
                ))}
              </div>
              <p className="mt-6 text-xs leading-relaxed text-muted">
                Points and company savings are separate. Your points are a small, fixed share of what
                the trip costs — an extra $100 on a room earns just 25 more points — so there’s no
                reason to book above policy, and booking through HeyVacay is what saves your company
                money.
              </p>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ================================== FAQ ================================== */}
      <section id="faq" className="relative px-5 py-16 sm:px-8">
        <div className="mx-auto max-w-3xl">
          <Reveal>
            <SectionHeading
              eyebrow="FAQ"
              title={
                <>
                  Questions, <span className="text-gradient">answered</span>
                </>
              }
            />
          </Reveal>
          <div className="mt-10 space-y-3">
            {faqs.map((f) => (
              <details
                key={f.q}
                className="group rounded-2xl border border-line bg-surface/60 px-5 py-4 transition-colors open:border-brand/30 open:bg-surface sm:px-6"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-sm font-semibold text-white sm:text-base [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <span
                    aria-hidden
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line text-brand transition-transform group-open:rotate-45"
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                      <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  </span>
                </summary>
                <p className="mt-3 pr-10 text-sm leading-relaxed text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ================================== CTA ================================== */}
      <section className="relative px-5 py-20 sm:px-8">
        <div className="mx-auto max-w-5xl">
          <Reveal>
            <div className="relative overflow-hidden rounded-[32px] border border-brand/25 bg-surface/70 px-6 py-14 text-center sm:px-16">
              <div aria-hidden className="absolute inset-0 -z-10 grid-bg opacity-60" />
              <Glow className="left-1/2 top-[-60px] h-64 w-[560px] -translate-x-1/2" />
              <h2 className="mx-auto max-w-2xl font-display text-3xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl">
                Give your team a reason to <span className="text-gradient">book smart</span>
              </h2>
              <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
                Rewards are included free with HeyVacay Enterprise — along with travel, expense and
                every admin control. Set up your company in minutes.
              </p>
              <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <a
                  href={GET_STARTED_URL}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-brand px-8 py-4 text-base font-bold text-navy-deep transition-all hover:shadow-glow sm:w-auto"
                >
                  Get started free <ArrowRight className="h-4 w-4" />
                </a>
                <Link
                  href="/#rewards"
                  className="inline-flex w-full items-center justify-center rounded-full border border-line bg-white/5 px-8 py-4 text-base font-semibold text-white transition-colors hover:bg-white/10 sm:w-auto"
                >
                  Back to overview
                </Link>
              </div>
              <p className="mt-4 text-sm text-muted">
                Already on HeyVacay Enterprise?{' '}
                <a href={SIGN_IN_URL} className="font-semibold text-white hover:underline">
                  Sign in
                </a>{' '}
                and open the Rewards tab.
              </p>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ================================ FOOTER ================================ */}
      <footer className="border-t border-line px-5 py-12 sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-6 sm:flex-row">
          <Link href="/" aria-label="HeyVacay Enterprise home">
            <Logo tone="light" imgClassName="h-6" />
          </Link>
          <p className="text-center text-xs text-muted">
            © {new Date().getFullYear()} HeyVacay. Corporate travel &amp; expense, completely free.
            We earn commission on bookings, never fees from you.
          </p>
          <div className="flex items-center gap-5 text-sm text-muted">
            <Link href="/#travel" className="hover:text-white">Platform</Link>
            <Link href="/#pricing" className="hover:text-white">Pricing</Link>
            <a href={SIGN_IN_URL} className="hover:text-white">Sign in</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
