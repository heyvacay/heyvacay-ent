import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';

// Self-hosted (variable) fonts — the build never depends on Google Fonts being
// reachable (a flaky fetch there used to fail deploys).
const inter = localFont({
  src: './fonts/inter-latin-var.woff2',
  variable: '--font-inter',
  weight: '100 900',
  display: 'swap',
});

const sora = localFont({
  src: './fonts/sora-latin-var.woff2',
  variable: '--font-sora',
  weight: '100 800',
  display: 'swap',
});

const SITE_URL = 'https://ent.heyvacay.co';
const TITLE = 'HeyVacay Enterprise — Cut your T&E spend. 100% free.';
const DESCRIPTION =
  'Corporate travel & expense, completely free. HeyVacay Enterprise slashes T&E spend with budgets, policy controls, savings rewards, and a full expense suite — every feature included, no fees. We earn commission on bookings, never from you.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    'corporate travel',
    'travel and expense',
    'T&E savings',
    'business travel management',
    'expense management',
    'free travel management software',
    'HeyVacay Enterprise',
  ],
  applicationName: 'HeyVacay Enterprise',
  authors: [{ name: 'HeyVacay' }],
  alternates: { canonical: SITE_URL },
  openGraph: {
    type: 'website',
    url: SITE_URL,
    siteName: 'HeyVacay Enterprise',
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: '#0a1426',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${inter.variable} ${sora.variable}`} suppressHydrationWarning>
      <head>
        <script
          // Apply the saved theme before paint so there's no flash. Saved
          // preference wins; with none, follow the OS (prefers-color-scheme).
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var t=localStorage.getItem('hv_theme');if(t==='dark'||(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark');}catch(e){}})();",
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
