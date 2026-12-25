// Browser test entry, bundled by scripts/browser-test.sh with esbuild (platform=browser, so any
// Node built-in reachable from the library would fail the bundle) and run in headless Chrome.
// Runs every spec vector through the same runner logic as the Node conformance test, with
// WebCrypto for the independent SHA-256, plus URI round trips, the Ed25519 edge cases and the
// full bit-flip sweeps of one receipt and of the blob receipt's content. Writes a JSON summary
// into <pre id="result">.
import * as lib from '../../dist/esm/index.js';
import { verifyEd25519Strict } from '../../dist/esm/ed25519.js';
import { makeRunner, compare, hexToBytes, receiptKeys } from '../../tools/vector-runner.mjs';
import vectors from '../../.browser-test/vectors.json';
import edCases from '../fixtures/ed25519-cases.json';

// A synchronous SHA-256 of the test's own (FIPS 180-4), independent of the library's. It is not WebCrypto's `crypto.subtle.digest`
// because that is asynchronous in real time: `chrome --dump-dom` dumps the page when it has loaded and does not wait for
// what the page still has to await, so the summary was still "pending" (a race that the growing vector set lost).
// Every vector's output hash is compared with the vector's own, so a mistake here fails the test.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const sha256 = (b) => {
  const n = b.length;
  const padded = new Uint8Array(((n + 9 + 63) >> 6) << 6);
  padded.set(b);
  padded[n] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor((n * 8) / 2 ** 32));
  dv.setUint32(padded.length - 4, (n * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + 4 * i);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b2, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b2) ^ (a & c) ^ (b2 & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b2; b2 = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b2; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
};

async function main() {
  const run = makeRunner(lib, sha256);
  const summary = { userAgent: navigator.userAgent, hasNodeProcess: typeof process !== 'undefined', vectors: { pass: 0, fail: 0, failures: [] }, byKind: {}, uriRoundTrips: 0, ed25519: { pass: 0, fail: 0 }, bitFlips: 0, bitFlipFailures: 0 };
  for (const v of vectors) {
    const got = await run(v);
    const ok = compare(v, got).length === 0;
    const key = `${v.kind}/${v.valid ? 'valid' : 'invalid'}`;
    summary.byKind[key] ??= { pass: 0, fail: 0 };
    summary.byKind[key][ok ? 'pass' : 'fail']++;
    summary.vectors[ok ? 'pass' : 'fail']++;
    if (!ok) summary.vectors.failures.push({ id: v.id, got });
    if (v.kind === 'uri' && v.valid && lib.formatUri(lib.parseUri(v.input, v.signature)) === v.input) summary.uriRoundTrips++;
  }
  for (const c of edCases) {
    const r = verifyEd25519Strict(hexToBytes(c.sig), hexToBytes(c.msg), hexToBytes(c.pub));
    summary.ed25519[r === c.libsodium ? 'pass' : 'fail']++;
  }
  const v = vectors.find((x) => x.id === 'receipt/stored-number');
  const keys = receiptKeys(lib, v);
  const bytes = lib.canonicalize(v.input, 'receipt');
  summary.unflippedOk = lib.verify(bytes, keys).ok;
  for (let i = 0; i < bytes.length * 8; i++) {
    const b = bytes.slice();
    b[i >> 3] ^= 1 << (i & 7);
    summary.bitFlips++;
    if (lib.verify(b, keys).ok) summary.bitFlipFailures++;
  }
  // Step 7.7 in the browser: the library's own SHA-256 checks blob content (no WebCrypto, no
  // network). The unmodified content passes; every single-bit flip fails with E_BLOB_MISMATCH.
  const bv = vectors.find((x) => x.id === 'receipt/blob-value');
  const bkeys = receiptKeys(lib, bv);
  const content = hexToBytes(bv.blob_hex);
  summary.blobOk = lib.verify(bv.input, bkeys, null, content).ok;
  summary.blobFlips = 0;
  summary.blobFlipFailures = 0;
  for (let i = 0; i < content.length * 8; i++) {
    const c = content.slice();
    c[i >> 3] ^= 1 << (i & 7);
    summary.blobFlips++;
    if (lib.verify(bv.input, bkeys, null, c).code !== 'E_BLOB_MISMATCH') summary.blobFlipFailures++;
  }
  return summary;
}

main()
  .then((s) => (document.getElementById('result').textContent = JSON.stringify(s)))
  .catch((e) => (document.getElementById('result').textContent = JSON.stringify({ error: String(e && e.stack ? e.stack : e) })));
