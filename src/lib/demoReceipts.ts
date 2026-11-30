/**
 * Demo-only receipt images for the seeded workspace (SVG data URLs), so the
 * seeded itemized expenses show a receipt the numbers can be checked against.
 * Never used for real expenses.
 */

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const m = (n: number) => n.toFixed(2);

export function demoReceiptSvg(r: {
  merchant: string;
  address: string;
  date: string;
  lines: { qty: number; desc: string; total: number }[];
  subtotal: number;
  tax?: number;
  tip?: number;
  total: number;
  footer?: string;
}): string {
  const W = 360;
  const rows: string[] = [];
  let y = 150;
  const text = (x: number, t: string, o: { anchor?: string; weight?: number; size?: number } = {}) =>
    `<text x="${x}" y="${y}" font-size="${o.size ?? 13}" font-weight="${o.weight ?? 400}" text-anchor="${o.anchor ?? 'start'}">${esc(t)}</text>`;
  for (const l of r.lines) {
    rows.push(text(24, `${l.qty}  ${l.desc}`), text(W - 24, m(l.total), { anchor: 'end' }));
    y += 24;
  }
  y += 6;
  rows.push(
    `<line x1="24" y1="${y - 14}" x2="${W - 24}" y2="${y - 14}" stroke="#999" stroke-dasharray="4 3"/>`
  );
  const tot = (label: string, v: number, bold = false) => {
    rows.push(text(24, label, { weight: bold ? 700 : 400, size: bold ? 15 : 13 }));
    rows.push(text(W - 24, m(v), { anchor: 'end', weight: bold ? 700 : 400, size: bold ? 15 : 13 }));
    y += bold ? 28 : 22;
  };
  tot('Subtotal', r.subtotal);
  if (r.tax) tot('Tax', r.tax);
  if (r.tip) tot('Tip', r.tip);
  tot('TOTAL', r.total, true);
  y += 10;
  rows.push(text(W / 2, r.footer ?? 'Thank you!', { anchor: 'middle', size: 12 }));
  const H = y + 30;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Courier New, monospace" fill="#222"><rect width="100%" height="100%" fill="#fbfaf6"/><text x="${W / 2}" y="48" font-size="20" font-weight="700" text-anchor="middle">${esc(r.merchant.toUpperCase())}</text><text x="${W / 2}" y="72" font-size="12" text-anchor="middle">${esc(r.address)}</text><text x="${W / 2}" y="92" font-size="12" text-anchor="middle">${esc(r.date)}</text><line x1="24" y1="116" x2="${W - 24}" y2="116" stroke="#999" stroke-dasharray="4 3"/>${rows.join('')}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
