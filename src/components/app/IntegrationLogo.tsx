'use client';

import type { ReactNode } from 'react';

/**
 * Self-contained brand marks for each integration partner. Inline SVG (no
 * external logo service — Clearbit's was shut down, and fetching per-request
 * leaked the page to a third party and often failed), so logos always render,
 * work offline, and stay crisp in both themes. Each is a clean, brand-coloured
 * tile; the iconic multi-colour marks (Google, Slack) are drawn faithfully.
 */

/** A rounded brand tile with a bold glyph that scales with the tile (SVG text). */
function Tile({
  bg,
  fg = '#ffffff',
  children,
}: {
  bg: string;
  fg?: string;
  children: string;
}) {
  const fontSize = children.length > 1 ? 15 : 22;
  return (
    <span
      className="block h-full w-full overflow-hidden rounded-xl"
      style={{ background: bg, boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.06)' }}
    >
      <svg viewBox="0 0 40 40" className="h-full w-full" aria-hidden="true">
        <text
          x="20"
          y="21"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={fontSize}
          fontWeight="700"
          fontFamily="var(--font-display, system-ui, sans-serif)"
          fill={fg}
        >
          {children}
        </text>
      </svg>
    </span>
  );
}

/** Google's four-colour "G" (simplified, recognisable). */
function GoogleMark() {
  return (
    <span className="grid h-full w-full place-items-center rounded-xl bg-white" style={{ boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.08)' }}>
      <svg viewBox="0 0 48 48" className="h-1/2 w-1/2" aria-hidden="true">
        <path fill="#4285F4" d="M45.1 24.5c0-1.6-.1-2.8-.4-4.1H24v7.4h11.8c-.2 2-1.5 5-4.4 7l-.04.3 6.4 4.9.4.1c4.1-3.8 6.5-9.4 6.5-15.5z" />
        <path fill="#34A853" d="M24 46c5.8 0 10.7-1.9 14.3-5.2l-6.8-5.3c-1.8 1.3-4.3 2.2-7.5 2.2-5.7 0-10.6-3.8-12.3-9.1l-.3.02-6.6 5.1-.1.3C8.1 41.1 15.5 46 24 46z" />
        <path fill="#FBBC05" d="M11.7 28.6c-.5-1.3-.7-2.7-.7-4.1s.3-2.8.7-4.1l-.01-.3-6.7-5.2-.2.1C3.3 18 2.5 20.9 2.5 24s.8 6 2.3 9l6.9-5.4z" />
        <path fill="#EA4335" d="M24 10.8c4 0 6.8 1.7 8.3 3.2l6.1-5.9C34.7 4.6 29.8 2.5 24 2.5 15.5 2.5 8.1 7.4 4.8 15l6.9 5.4C13.4 15.1 18.3 10.8 24 10.8z" />
      </svg>
    </span>
  );
}

/** Slack's four-colour octothorpe (simplified). */
function SlackMark() {
  return (
    <span className="grid h-full w-full place-items-center rounded-xl bg-white" style={{ boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.08)' }}>
      <svg viewBox="0 0 48 48" className="h-1/2 w-1/2" aria-hidden="true">
        <g>
          <path fill="#36C5F0" d="M18 6a4 4 0 100 8h4V10a4 4 0 00-4-4z" />
          <path fill="#2EB67D" d="M42 18a4 4 0 10-8 0v4h4a4 4 0 004-4z" />
          <path fill="#ECB22E" d="M30 42a4 4 0 108 0v-4h-4a4 4 0 00-4 4z" />
          <path fill="#E01E5A" d="M6 30a4 4 0 108 0v-4h-4a4 4 0 00-4 4z" />
          <path fill="#36C5F0" d="M14 24a4 4 0 014-4h4v8h-4a4 4 0 01-4-4z" opacity="0.0" />
          <rect x="20" y="14" width="8" height="4" rx="2" fill="#2EB67D" />
          <rect x="30" y="20" width="4" height="8" rx="2" fill="#ECB22E" />
          <rect x="20" y="30" width="8" height="4" rx="2" fill="#E01E5A" />
          <rect x="14" y="20" width="4" height="8" rx="2" fill="#36C5F0" />
          <rect x="20" y="20" width="8" height="8" rx="2" fill="#4A154B" />
        </g>
      </svg>
    </span>
  );
}

type Brand = { render: () => ReactNode };

/** A brand-supplied favicon file from /public/assets/integrations, on a white tile. */
function FileMark({ src, pad = '8%' }: { src: string; pad?: string }) {
  return (
    <span
      className="grid h-full w-full place-items-center overflow-hidden rounded-xl bg-white"
      style={{ boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.08)', padding: pad }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" aria-hidden="true" className="h-full w-full object-contain" draggable={false} />
    </span>
  );
}

/** A full-bleed brand favicon drawn as inline SVG (fills the rounded tile). */
function SvgTile({ viewBox, bg, children }: { viewBox: string; bg?: string; children: ReactNode }) {
  return (
    <span
      className="block h-full w-full overflow-hidden rounded-xl"
      style={{ background: bg, boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.06)' }}
    >
      <svg viewBox={viewBox} className="h-full w-full" aria-hidden="true">
        {children}
      </svg>
    </span>
  );
}

/** BambooHR: white "b" with two leaves on a green disc. */
function BambooMark() {
  return (
    <SvgTile viewBox="0 0 800 800" bg="#fff">
      <circle cx="400" cy="400" r="400" fill="#73BE1F" />
      <rect x="366" y="235" width="34" height="232" fill="#fff" />
      <circle cx="485" cy="462" r="101" fill="none" stroke="#fff" strokeWidth="34" />
      <path fill="#fff" d="M170 268c62 6 118 40 175 120-52-3-82-14-104-44-22-32-40-56-71-76z" />
      <path fill="#fff" d="M253 237c48 34 78 86 92 148-24-22-44-50-55-86-9-30-20-46-37-62z" />
    </SvgTile>
  );
}

/** Brex: interlocking white bracket on black with a green/orange glow. */
function BrexMark() {
  return (
    <SvgTile viewBox="0 0 512 512">
      <defs>
        <radialGradient id="brex-g" cx="0" cy="0" r="0.75">
          <stop offset="0" stopColor="#5E9070" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="brex-o" cx="1" cy="1" r="0.7">
          <stop offset="0" stopColor="#9A4418" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" fill="#000" />
      <rect width="512" height="512" fill="url(#brex-g)" />
      <rect width="512" height="512" fill="url(#brex-o)" />
      <path
        fill="#fff"
        fillRule="evenodd"
        d="M92 165h192c24 0 22-45 52-45h89v215H230c-26 0-24 45-52 45H92zM152 222v101h68c26 0 22-45 50-45h95V176h-73c-26 0-22 46-52 46z"
      />
    </SvgTile>
  );
}

/** Expensify: dark "E" inside broken rings on a green disc. */
function ExpensifyMark() {
  const arc = (a0: number, a1: number) => {
    const r = 152;
    const p = (a: number) => [223.5 + r * Math.cos((a * Math.PI) / 180), 223.5 - r * Math.sin((a * Math.PI) / 180)];
    const [x0, y0] = p(a0);
    const [x1, y1] = p(a1);
    const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
    return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${large} 0 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  return (
    <SvgTile viewBox="0 0 447 447">
      <circle cx="223.5" cy="223.5" r="223.5" fill="#03D47C" />
      <g fill="none" stroke="#002E22" strokeWidth="20" strokeLinecap="round">
        <path d={arc(66, 222)} />
        <path d={arc(38, -22)} />
        <path d={arc(-58, -122)} />
      </g>
      <g fill="#002E22">
        <rect x="160" y="135" width="44" height="161" />
        <rect x="160" y="135" width="124" height="36" />
        <rect x="160" y="198" width="112" height="34" />
        <rect x="160" y="260" width="124" height="36" />
      </g>
    </SvgTile>
  );
}

/** Gusto: coral "g" on white. */
function GustoMark() {
  return (
    <SvgTile viewBox="0 0 180 180" bg="#fff">
      <g fill="none" stroke="#F45D48" strokeWidth="25">
        <circle cx="86" cy="78" r="42" />
        <path d="M128.5 30v88c0 30-22 50-48 50-18 0-32-8-41-20" />
      </g>
    </SvgTile>
  );
}

/** Lyft: white wordmark on the magenta gradient. */
function LyftMark() {
  return (
    <SvgTile viewBox="0 0 400 400">
      <defs>
        <linearGradient id="lyft-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FF00BF" />
          <stop offset="1" stopColor="#C600A6" />
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#lyft-bg)" />
      <text
        x="200"
        y="262"
        textAnchor="middle"
        fontSize="212"
        fontWeight="900"
        letterSpacing="-12"
        fontFamily="'Arial Rounded MT Bold', 'Helvetica Neue', Arial, sans-serif"
        fill="#fff"
      >
        lyft
      </text>
    </SvgTile>
  );
}

const BRANDS: Record<string, Brand> = {
  // Accounting
  quickbooks: { render: () => <Tile bg="#2CA01C">qb</Tile> },
  xero: { render: () => <FileMark src="/assets/integrations/xero.svg" pad="4%" /> },
  netsuite: { render: () => <FileMark src="/assets/integrations/netsuite.svg" pad="10%" /> },
  // HR / HRIS
  workday: { render: () => <Tile bg="#0875E1">W</Tile> },
  ukg: { render: () => <Tile bg="#00635B">UKG</Tile> },
  bamboohr: { render: () => <BambooMark /> },
  rippling: { render: () => <Tile bg="#11181C" fg="#F7C948">R</Tile> },
  gusto: { render: () => <GustoMark /> },
  // Expense & cards
  expensify: { render: () => <ExpensifyMark /> },
  ramp: { render: () => <Tile bg="#11181C" fg="#E4F222">R</Tile> },
  brex: { render: () => <BrexMark /> },
  // Identity
  okta: { render: () => <Tile bg="#007DC1">O</Tile> },
  google: { render: () => <GoogleMark /> },
  // Comms
  slack: { render: () => <SlackMark /> },
  teams: { render: () => <Tile bg="#5059C9">T</Tile> },
  // Infra partners (not cards today, but used where referenced)
  opentable: { render: () => <Tile bg="#DA3743">OT</Tile> },
  openweather: { render: () => <Tile bg="#EB6E4B">OW</Tile> },
  weather: { render: () => <Tile bg="#EB6E4B">OW</Tile> },
  resend: { render: () => <Tile bg="#0B0B0B">R</Tile> },
  email: { render: () => <Tile bg="#0B0B0B">@</Tile> },
  stripe: { render: () => <Tile bg="#635BFF">S</Tile> },
  veryfi: { render: () => <Tile bg="#17A2B8">V</Tile> },
  aerodatabox: { render: () => <Tile bg="#1E40AF">FS</Tile> },
  flight_status: { render: () => <Tile bg="#1E40AF">FS</Tile> },
  // Ground transport
  uber: { render: () => <Tile bg="#000000">U</Tile> },
  lyft: { render: () => <LyftMark /> },
};

export function IntegrationLogo({
  id,
  name,
  className = 'h-11 w-11',
}: {
  id: string;
  name: string;
  className?: string;
}) {
  const brand = BRANDS[id];
  const initials = name
    .replace(/[^a-zA-Z0-9 ]/g, '')
    .split(' ')
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <span className={`block shrink-0 overflow-hidden ${className}`}>
      {brand ? (
        brand.render()
      ) : (
        <span className="grid h-full w-full place-items-center rounded-xl bg-slate-100 text-xs font-bold text-slate-500">
          {initials}
        </span>
      )}
    </span>
  );
}
