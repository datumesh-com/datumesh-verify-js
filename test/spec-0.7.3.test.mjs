// What spec-0.7.3 (the units round, released 2026-12-12; the tag spec-0.7.3 at 9706bc8) changes for a verifier
// library, against the released vectors: the types `integer`, `year` and `month` (scalars, cells, function
// descriptors, slice ranges, `valid` members) and the longer unit list. Every vector whose description begins
// "spec-0.7.3" and whose kind a verifier library runs (function 98, scalar 39, uri 10, unit 7, receipt 7, slice 5: 166)
// is copied into test/fixtures/spec-0.7.3-vectors.json, since the spec/ of this checkout is spec-0.7.2.
// The Python library (datumesh 0.7.3) passes the same vectors. Run against this library as it stands they all pass: the
// file is a guard that keeps them passing (the version strings are not asserted here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from '../dist/esm/index.js';
import { makeRunner, compare, SKIPPED_KINDS } from '../tools/vector-runner.mjs';
import { root } from './helpers.mjs';

const vectors = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'spec-0.7.3-vectors.json'), 'utf8'));
const run = makeRunner(lib, (b) => createHash('sha256').update(b).digest('hex'));
const kinds = (k) => vectors.filter((v) => v.kind === k);

test('the fixture is the 166 released vectors a verifier library runs', () => {
  assert.equal(vectors.length, 166);
  assert.deepEqual(Object.fromEntries(['function', 'scalar', 'uri', 'unit', 'receipt', 'slice'].map((k) => [k, kinds(k).length])), { function: 98, scalar: 39, uri: 10, unit: 7, receipt: 7, slice: 5 });
  for (const v of vectors) {
    assert.ok(v.description.startsWith('spec-0.7.3'), v.id);
    assert.equal(SKIPPED_KINDS.includes(v.kind), false, v.id);
  }
});

test('10.2 appends E_CANON_INTEGER, E_CANON_YEAR and E_CANON_MONTH after E_CANON_DATE', () => {
  const c = lib.ERROR_CODES;
  const i = c.indexOf('E_CANON_DATE');
  assert.deepEqual(c.slice(i, i + 4), ['E_CANON_DATE', 'E_CANON_INTEGER', 'E_CANON_YEAR', 'E_CANON_MONTH']);
  assert.equal(c.length, 71);
});

for (const kind of ['scalar', 'function', 'uri', 'unit', 'receipt', 'slice']) {
  test(`every spec-0.7.3 ${kind} vector (${kinds(kind).length}) gives its expected output`, async () => {
    const bad = [];
    for (const v of kinds(kind)) {
      const problems = compare(v, await run(v));
      if (problems.length) bad.push(`${v.id}: ${problems.join('; ')}`);
    }
    assert.deepEqual(bad, []);
  });
}

test('integer, year and month scalars, through the API', () => {
  const canon = (t, v, kind = 'scalar') => new TextDecoder().decode(lib.canonicalize({ type: t, value: v }, kind));
  assert.equal(canon('integer', '42'), '{"type":"integer","value":"42"}');
  assert.equal(canon('year', '2026'), '{"type":"year","value":"2026"}');
  assert.equal(canon('month', '2026-02'), '{"type":"month","value":"2026-02"}');
  assert.throws(() => canon('integer', '1.5'), (e) => e.code === 'E_CANON_INTEGER');
  assert.throws(() => canon('integer', '01'), (e) => e.code === 'E_CANON_INTEGER');
  assert.throws(() => canon('year', '26'), (e) => e.code === 'E_CANON_YEAR');
  assert.throws(() => canon('year', '0000'), (e) => e.code === 'E_CANON_YEAR');
  assert.throws(() => canon('month', '2026-13'), (e) => e.code === 'E_CANON_MONTH');
  assert.throws(() => canon('month', '2026-1'), (e) => e.code === 'E_CANON_MONTH');
});
