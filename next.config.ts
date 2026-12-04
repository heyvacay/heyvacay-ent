import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';

/**
 * Content-Security-Policy. The full policy ships as REPORT-ONLY first: the app
 * has inline bootstrap scripts (theme, auto-login) plus Stripe, Cal.com and map
 * tiles, so an enforced policy needs a soak period watching the browser console
 * / reports. The low-risk, high-value directives (no framing, no plugins, no
 * <base> hijack) are ENFORCED right away.
 */
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''} https://js.stripe.com https://*.js.stripe.com https://app.cal.com`,
  "style-src 'self' 'unsafe-inline'",
  // Hotel/restaurant photos come from many supplier CDNs; map tiles too.
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://api.stripe.com https://*.stripe.com https://app.cal.com${dev ? ' ws: wss:' : ''}`,
  'frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://app.cal.com https://cal.com',
  "worker-src 'self' blob:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const CSP_ENFORCED = ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'"].join('; ');

const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: CSP_ENFORCED },
  { key: 'Content-Security-Policy-Report-Only', value: CSP_REPORT_ONLY },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), microphone=(), geolocation=(self), payment=(self "https://js.stripe.com"), usb=(), serial=(), bluetooth=()',
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Emit a self-contained server bundle (.next/standalone) so the production
  // container ships without node_modules — small image, fast cold start.
  output: 'standalone',
  // The integration token store (DynamoDB) loads the AWS SDK via dynamic
  // import(). Keep these external so the standalone trace always copies them
  // into the image — otherwise they can be dropped, the SDK import fails, and
  // the store silently falls back to per-task in-memory, making a connection
  // look "connected" on one ECS task and "disconnected" on another.
  serverExternalPackages: ['@aws-sdk/client-dynamodb', '@aws-sdk/lib-dynamodb'],
  async headers() {
    return [
      { source: '/:path*', headers: SECURITY_HEADERS },
      // Uploaded payment proofs served as files: fully sandboxed, no script,
      // whatever the bytes are (later entries override the same header key).
      {
        source: '/api/workspace/invoices',
        has: [{ type: 'query', key: 'raw' }],
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
