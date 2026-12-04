/**
 * Proof-of-payment file rules, shared by the upload UI and the server.
 *
 * Only inert, fixed formats are accepted: PDF, PNG, JPEG, WebP. Never SVG or
 * HTML (both can carry script that would run in a HeyVacay origin when a rep
 * opens the file). The server checks the real bytes (magic numbers), not just
 * the name or the claimed MIME type.
 */

export const PROOF_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'] as const;
export type ProofType = (typeof PROOF_TYPES)[number];

export const PROOF_ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp';

export function isProofType(t: string | undefined | null): t is ProofType {
  return (PROOF_TYPES as readonly string[]).includes(String(t || '').toLowerCase());
}

/** Detect the real type from the first bytes, or null if it isn't allowed. */
export function sniffProofType(bytes: Uint8Array): ProofType | null {
  const b = bytes;
  const at = (i: number) => (i < b.length ? b[i] : -1);
  if (at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46 && at(4) === 0x2d) {
    return 'application/pdf'; // %PDF-
  }
  if (
    at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 &&
    at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
  ) {
    return 'image/png';
  }
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && // RIFF
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50 // WEBP
  ) {
    return 'image/webp';
  }
  return null;
}

/** Decode the head of a base64 data URL (enough bytes to sniff). */
function headBytes(b64: string): Uint8Array | null {
  try {
    const chunk = b64.slice(0, 64).replace(/[^A-Za-z0-9+/]/g, '');
    const bin = atob(chunk.slice(0, chunk.length - (chunk.length % 4)));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Validate a proof data URL: base64, an allowed declared type, and bytes that
 * really are that type. Returns the normalized data URL + type, or null.
 */
export function validateProofDataUrl(dataUrl: string): { dataUrl: string; type: ProofType } | null {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!m) return null;
  const declared = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  if (!isProofType(declared)) return null;
  const head = headBytes(m[2]);
  const real = head ? sniffProofType(head) : null;
  if (!real || real !== declared) return null;
  return { dataUrl: `data:${real};base64,${m[2].replace(/\s/g, '')}`, type: real };
}
