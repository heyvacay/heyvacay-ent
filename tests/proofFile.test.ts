/**
 * Proof-of-payment upload rules (src/lib/files/proofFile.ts): only real
 * PDF / PNG / JPEG / WebP bytes pass, whatever the declared type says.
 * Run:  npm run test:security
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateProofDataUrl } from '../src/lib/files/proofFile';

const b64 = (bytes: number[] | string) =>
  Buffer.from(typeof bytes === 'string' ? bytes : Uint8Array.from(bytes)).toString('base64');
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16];
const WEBP = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8 ')];

test('accepts real PNG / JPEG / WebP / PDF', () => {
  assert.equal(validateProofDataUrl(`data:image/png;base64,${b64(PNG)}`)?.type, 'image/png');
  assert.equal(validateProofDataUrl(`data:image/jpeg;base64,${b64(JPEG)}`)?.type, 'image/jpeg');
  assert.equal(validateProofDataUrl(`data:image/jpg;base64,${b64(JPEG)}`)?.type, 'image/jpeg');
  assert.equal(validateProofDataUrl(`data:image/webp;base64,${b64(WEBP)}`)?.type, 'image/webp');
  assert.equal(validateProofDataUrl(`data:application/pdf;base64,${b64('%PDF-1.4\n')}`)?.type, 'application/pdf');
});

test('rejects SVG and HTML, even when labelled as an allowed type', () => {
  const svg = b64('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
  const html = b64('<html><script>alert(1)</script>');
  assert.equal(validateProofDataUrl(`data:image/svg+xml;base64,${svg}`), null);
  assert.equal(validateProofDataUrl(`data:image/png;base64,${svg}`), null);
  assert.equal(validateProofDataUrl(`data:application/pdf;base64,${html}`), null);
  assert.equal(validateProofDataUrl(`data:text/html;base64,${html}`), null);
});

test('rejects type mismatch, non-base64 and malformed data URLs', () => {
  assert.equal(validateProofDataUrl(`data:application/pdf;base64,${b64(PNG)}`), null);
  assert.equal(validateProofDataUrl('data:image/png,%89PNG'), null);
  assert.equal(validateProofDataUrl('javascript:alert(1)'), null);
  assert.equal(validateProofDataUrl(''), null);
});
