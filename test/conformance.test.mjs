// Test 1: every vector in spec/vectors/ through the conformance runner (tools/run-vectors.mjs),
// once with the ESM build and once with the CommonJS build. Valid vectors must reproduce every
// output field exactly; invalid ones must give exactly the stated code. The formula-evaluator
// kinds (formula, formula-eval, excel, decimal, call) are not for a verifier library: the runner skips
// them (CONTRACT-0.4.0-libs.md item 9) and they are counted separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll } from '../tools/check-vectors.mjs';
import { SKIPPED_KINDS } from '../tools/vector-runner.mjs';
import { loadVectors } from './helpers.mjs';

const vectors = loadVectors();
const applicable = vectors.filter((v) => !SKIPPED_KINDS.includes(v.kind));

test('the vector set is complete (2134 vectors at spec-0.7.0 draft, datumesh-spec-cr 8ca67ea: 1342 for verifier libraries, 792 formula-evaluator vectors, 264 more than spec-0.6.2 (192 of the classes round, 74 of the 0.7 round; 194 of them for verifier libraries, 16 find-result); 1870 vectors at spec-0.6.2 39d6849: 1148 for verifier libraries, 722 formula-evaluator vectors; 1711, 1024 and 687 at spec-0.6.1 42979b5: 1024 for verifier libraries, 687 formula-evaluator vectors; 1569, 902 and 667 at spec-0.6.0 941d9b5; 1564 and 897 at 640898c; 1474, 818 and 656 at c8896ad)', () => {
  assert.equal(vectors.length, 2660); // spec-0.7.3: + 360; spec-0.7.1 (0edfd28, not yet released): + 161, every spec-0.7.0 file byte-identical; 3fa35db: + receipt/withdrawn-with-resolver; datumesh-spec-cr 6d0a5c5: 4 more than 8ca67ea (2 receipt, 2 formula-eval)
  const kinds = new Set(vectors.map((v) => v.kind));
  assert.deepEqual([...kinds].sort(), ['asof-pick', 'batch', 'call', 'catalog', 'cell', 'class', 'decimal', 'define', 'describe', 'entitlement', 'envelope', 'excel', 'files', 'files-bindings', 'files-members', 'files-versions', 'find-result', 'formula', 'formula-eval', 'function', 'jcs', 'key', 'key-not-held', 'keyid', 'keys', 'licence', 'mesh', 'normalisation', 'receipt', 'ref', 'scalar', 'slice', 'unit', 'uri']); // spec-0.7.1: + asof-pick, catalog, files, files-bindings, files-members, files-versions, key-not-held
  // spec-0.7.1: the files-host kinds (9.10) are checked by tools/files.py, not by verifier libraries (contract S7,
  // F2.6: a verifier verifies given receipts and resolves no names), and key-not-held is the body of the reference
  // mesh's convenience routes, carried by no protocol envelope (S8, 5.6): skipped, each with its reason (SKIP_REASONS)
  assert.deepEqual([...SKIPPED_KINDS].sort(), ['asof-pick', 'call', 'catalog', 'decimal', 'excel', 'files', 'files-bindings', 'files-members', 'files-versions', 'formula', 'formula-eval', 'key-not-held', 'subclass']);
  assert.deepEqual(['files', 'files-bindings', 'files-versions', 'files-members', 'catalog', 'asof-pick', 'key-not-held'].map((k) => vectors.filter((v) => v.kind === k).length), [26, 16, 16, 10, 16, 20, 14]);
  assert.equal(applicable.length, 1554); // spec-0.7.3: + 166; spec-0.7.1 (0edfd28): + 43 (envelope 23, describe 13, find-result 6, mesh 1; the 118 files-host and key-not-held vectors are skipped); 3fa35db: + receipt/withdrawn-with-resolver; 6d0a5c5: + 2 receipt; spec-0.7.0 draft (8ca67ea): + 194 verifier vectors (find-result 16, describe 78, normalisation 17, envelope 41, function 13, class 2, and receipt, jcs, slice ones; the 70 new call, formula and formula-eval vectors are skipped); spec-0.6.2 (39d6849): + 124 (unit 31, function 19, licence 39, entitlement 15, receipt 15, envelope 5; the 35 new formula and formula-eval vectors are skipped); spec-0.6.1 (42979b5): + 122 (define 28, cell 24, uri 25, describe 19, envelope 9, receipt 7, class 5, function 4, jcs 1; the 17 formula and 3 formula-eval new vectors are skipped); spec-0.6.0 (941d9b5): + 5 envelope (whatif); spec-0.6.0 (640898c): + 79 (16 receipt, 36 envelope, 22 describe, 5 mesh); the 11 new call vectors are skipped
  const count = (k, valid) => vectors.filter((v) => v.kind === k && v.valid === valid).length;
  // SPEC 14 spec-0.4.1: the kind mesh, 3 valid and 17 invalid, and 10 more (2 valid) at 3f79313.
  assert.deepEqual([count('mesh', true), count('mesh', false)], [13, 35]); // spec-0.7.1: + 1 invalid (a files host only, E_MESH_DOC); spec-0.6.0: + 2 valid (whatif, whatif-required-only), 3 invalid; spec-0.4.2: + versions (1, 1); spec-0.4.3: + keydoc-declarations; spec-0.5.0: + 4 valid (3 unrooted loopback, describe endpoint), 5 invalid
  // SPEC 14 spec-0.4.3: 90 new: licence 50 and entitlement 11 (all valid), 7 envelope (2, 5) for
  // E_FOREIGN_UNAVAILABLE, 17 keys (2, 15) for declarations, 2 receipt, 1 mesh, 1 cell, 1 invalid receipt.
  // spec-0.5.0: licence has 3 invalid (grammar of the arguments, 8.5), entitlement 6 (R and its inputs, 10.3).
  assert.deepEqual([count('licence', true), count('licence', false), count('entitlement', true), count('entitlement', false)], [77, 15, 24, 8]); // spec-0.6.2: licence + 27 valid, 12 invalid (public:); entitlement + 13 valid, 2 invalid (public:)
  // SPEC 14 spec-0.5.0, the new kinds (SPEC 11): class (12, 33), normalisation (9, 15), key (7, 10), describe (6, 18), define (3, 4); counts as of c8896ad.
  assert.deepEqual([count('class', true), count('class', false), count('normalisation', true), count('normalisation', false), count('key', true), count('key', false), count('describe', true), count('describe', false), count('define', true), count('define', false)], [15, 37, 14, 27, 7, 10, 47, 109, 13, 22]); // spec-0.7.1: describe + 4 valid, 9 invalid; spec-0.7.0 draft (8ca67ea): class + 1 valid, 1 invalid; normalisation + 5 valid, 12 invalid; describe + 22 valid, 56 invalid; spec-0.6.1: class + 2 valid, 3 invalid; describe + 9 valid, 10 invalid; define + 10 valid, 18 invalid; spec-0.6.0: describe + 6 valid, 16 invalid
  assert.deepEqual([count('call', true), count('call', false)], [60, 61]); // spec-0.7.3: + 6 valid, 11 invalid; skipped kind; classes round and 0.7 round (8ca67ea): + 26 valid, 16 invalid; spec-0.6.0: + 8 valid, 3 invalid; 6 new invalid at c8896ad
  assert.deepEqual([count('envelope', true), count('envelope', false)], [106, 181]); // spec-0.7.1: + 7 valid, 16 invalid; spec-0.7.0 draft (8ca67ea): + 16 valid, 25 invalid; spec-0.6.2 (39d6849): + 2 valid, 3 invalid (test_case named); spec-0.6.1 (42979b5): + 5 valid, 4 invalid (test_case, DNS segments); spec-0.6.0 (941d9b5): + 3 valid, 2 invalid (whatif); spec-0.6.0: + 9 valid, 27 invalid; c8896ad: + 2 valid bad_request (key codes), 4 invalid
  assert.deepEqual([count('find-result', true), count('find-result', false)], [8, 14]); // spec-0.7.1: + 2 valid, 4 invalid (listed results, unknown members); the classes round (C2): a find result's publisher, source and facets, E_DESCRIBE
  assert.deepEqual([count('keys', true), count('keys', false)], [3, 28]); // unchanged at spec-0.5.0
  assert.equal(vectors.filter((v) => /foreign-unavailable/.test(v.id)).length, 7);
  for (const v of vectors.filter((x) => x.kind === 'keys' && x.valid)) assert.equal(v.declarations !== undefined, /declarations/.test(v.id), v.id);
  // SPEC 14 spec-0.4.2: the kinds batch (5, 6) and call (10, 17).
  assert.deepEqual([count('batch', true), count('batch', false)], [5, 6]); // call: 10, 17 at spec-0.4.2, 20, 25 at spec-0.5.0 (above)
  // Since 3f79313 the valid mesh vectors carry their outputs.
  for (const v of vectors.filter((x) => x.kind === 'mesh' && x.valid)) assert.ok(v.bindings !== undefined && v.endpoints !== undefined, v.id);
  // SPEC 14 spec-0.4.0: 18 slice vectors (11 valid, 7 invalid), 30 slice-lineage receipts (13, 17).
  assert.deepEqual([count('slice', true), count('slice', false)], [14, 9]); // spec-0.7.3: + 3 valid, 2 invalid
  assert.equal(vectors.filter((v) => v.kind === 'receipt' && /^(receipt\/slice-|invalid\/receipt-slice-)/.test(v.id)).length, 31); // 6d0a5c5: + receipt/slice-range-tx-after-members; not invalid/receipt-slice (spec-0.1.1)
});

test('a skipped vector\'s line is exactly {"id", "error": null, "skipped": "<kind>"} (SPEC 11, crosscheck/README.md)', () => {
  const results = runAll({ DATUMESH_BUILD: 'esm' });
  const kinds = new Set();
  for (const { v, got } of results) {
    if (!SKIPPED_KINDS.includes(v.kind)) {
      assert.equal(Object.prototype.hasOwnProperty.call(got, 'skipped'), false, v.id);
      continue;
    }
    assert.deepEqual(got, { id: v.id, error: null, skipped: v.kind }, v.id);
    kinds.add(v.kind);
  }
  assert.deepEqual([...kinds].sort(), ['asof-pick', 'call', 'catalog', 'decimal', 'excel', 'files', 'files-bindings', 'files-members', 'files-versions', 'formula', 'formula-eval', 'key-not-held']); // spec-0.7.1: the files-host kinds and key-not-held
});

for (const build of ['esm', 'cjs']) {
  test(`conformance via tools/run-vectors.mjs (${build} build)`, async (t) => {
    const results = runAll({ DATUMESH_BUILD: build });
    assert.equal(results.length, vectors.length);
    const summary = {};
    let skipped = 0;
    for (const { v, problems } of results) {
      if (SKIPPED_KINDS.includes(v.kind)) {
        assert.deepEqual(problems, [], `${v.id} must be reported as skipped`);
        skipped++;
        continue;
      }
      const k = `${v.kind}/${v.valid ? 'valid' : 'invalid'}`;
      summary[k] ??= { pass: 0, fail: 0 };
      summary[k][problems.length ? 'fail' : 'pass']++;
      await t.test(`${v.id} [${v.kind}]`, () => assert.deepEqual(problems, []));
    }
    const line = Object.keys(summary).sort().map((k) => `${k} ${summary[k].pass}/${summary[k].pass + summary[k].fail}`).join(', ');
    const passed = results.filter((r) => !SKIPPED_KINDS.includes(r.v.kind) && !r.problems.length).length;
    assert.equal(skipped, vectors.length - applicable.length);
    console.log(`DIAG: ${build}: ${passed}/${applicable.length} applicable vectors pass, ${skipped} vectors of skipped kinds (formula-evaluator, files-host, key-not-held) (${line})`);
  });
}
