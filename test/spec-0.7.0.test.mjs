// What spec-0.7.0 (draft; datumesh-spec-cr 8ca67ea) changes for a verifier library, through the public API:
// withdrawal as the null version (R1: SPEC 8.1, 5.5, 10.1), slice `members` in whatif request descriptions and
// the scenario echo (R3, 5.9), test case ids with `members` and `withdrawn` inputs (7.3), the classes round's
// `label_fold` (K8, 16.4) and find results (C2), and the version strings. The vectors run in
// test/conformance.test.mjs and test/envelope.test.mjs; these tests exercise the same rules with edited and
// re-signed copies of the vectors' bodies, so a library that only passes the vectors by shape still fails.
//
// TEST-FIRST COMMIT: these tests fail until the features exist.
//
// API assumed where the spec leaves the shape open (stated for the implementer, see the commit message):
//   - a withdrawal receipt verifies through verify() like any receipt (ok, level 'signed', hash);
//   - a not_covered envelope with a withdrawal: checkEnvelope gives ok true, outcome 'not_covered', trust and
//     receiptHash as for ok; without a receipt, trust and receiptHash are null;
//   - a malformed request description (members with add or remove, members unsorted, ...) is a TypeError;
//   - checkFindResult(result) (as datumesh-core's check_find_result) throws DatumeshError E_DESCRIBE for an
//     invalid find result, like checkDescribe, and returns normally for a valid one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import canonicalizeJcs from 'canonicalize';
import { ed25519 } from '@noble/curves/ed25519';
import * as lib from '../dist/esm/index.js';
import * as cjs from '../dist/cjs/index.js';
import { receiptKeys } from '../tools/vector-runner.mjs';
import { root, loadVectors, vector } from './helpers.mjs';

const { verify, checkEnvelope, checkKeyNormalisation, KEY_NORMALISATIONS, DatumeshError, cellHash, receiptHash, receiptPayload } = lib;
const clone = (x) => JSON.parse(JSON.stringify(x));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const codeOf = (f) => {
  try {
    f();
    return 'OK';
  } catch (e) {
    if (e instanceof DatumeshError || e?.name === 'DatumeshError') return e.code;
    throw e;
  }
};
const hex = (u8) => Buffer.from(u8).toString('hex');

/** A deep copy of obj with the member at path set (or dropped when value is undefined). */
function edit(obj, path, value) {
  const out = clone(obj);
  let node = out;
  for (const p of path.slice(0, -1)) node = node[p];
  if (value === undefined) delete node[path[path.length - 1]];
  else node[path[path.length - 1]] = value;
  return out;
}

// ------------------------------------------------------------------------------------------
// The withdrawal vectors' fixtures
// ------------------------------------------------------------------------------------------

const WR = vector('receipt/withdrawn-primary');
const WRECEIPT = JSON.parse(WR.input);
const WKEYS = receiptKeys(lib, WR);
const SEED = Buffer.from(WR.keypair.seed, 'hex');
const NC = vector('envelope/not-covered-withdrawn');
const NCBODY = JSON.parse(NC.input);
const NCKEYS = receiptKeys(lib, NC);
const NCREQ = NC.request;

/** The receipt with a fresh signature by the vector's publisher key (the other checks still apply). */
function resign(receipt) {
  const r = Object.fromEntries(Object.entries(receipt).filter(([k]) => k !== 'sig'));
  r.sig = hex(ed25519.sign(new TextEncoder().encode(canonicalizeJcs(r)), SEED)); // not receiptPayload: that validates, and some tests sign invalid forms
  return r;
}
const checkReceipt = (r) => verify(JSON.stringify(r), WKEYS);
const nc = (body, request = NCREQ, keys = NCKEYS, status = 404) => checkEnvelope(status, JSON.stringify(body), keys, request);

// ------------------------------------------------------------------------------------------
// Versions
// ------------------------------------------------------------------------------------------

test('versions name spec-0.7.1 and 0.7.1 (both builds, package.json; moved with the spec-0.7.1 bump)', () => {
  assert.equal(lib.SPEC_VERSION, 'spec-0.7.1');
  assert.equal(cjs.SPEC_VERSION, 'spec-0.7.1');
  assert.equal(lib.VERSION, '0.7.1');
  assert.equal(cjs.VERSION, '0.7.1');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.7.1');
  assert.equal(pkg.datumesh.spec, 'spec-0.7.1');
});

// ------------------------------------------------------------------------------------------
// R1: a withdrawal receipt
// ------------------------------------------------------------------------------------------

test('a signed withdrawal verifies, at level signed, with the vector\'s hash and canonical payload', () => {
  const r = checkReceipt(WRECEIPT);
  assert.deepEqual([r.ok, r.code, r.level], [true, 'OK', 'signed']);
  assert.equal(r.hash, WR.sha256);
  assert.equal(receiptHash(WR.input), WR.sha256);
  assert.equal(new TextDecoder().decode(receiptPayload(WR.input)), WR.canonical);
});

test('the re-signing helper reproduces the vector\'s signature; a re-signed edited reason verifies', () => {
  assert.equal(resign(WRECEIPT).sig, WRECEIPT.sig);
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], 'Superseded by a corrected publication.'))).ok, true);
});

test('the reason: 1024 bytes at most (the summary limit), by bytes', () => {
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], 'a'.repeat(1024)))).ok, true);
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], 'a'.repeat(1025)))).code, 'E_CANON_LIMIT');
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], 'é'.repeat(512)))).ok, true);
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], 'é'.repeat(513)))).code, 'E_CANON_LIMIT');
});

test('the reason follows the string rules (3.5) and is a non-empty string', () => {
  for (const [text, code] of [['', 'E_SCHEMA'], ['a\nb', 'E_CANON_STRING'], ['é', 'E_CANON_STRING'], ['a\u0000b', 'E_CANON_STRING']]) {
    assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], text))).code, code, JSON.stringify(text));
  }
  for (const bad of [null, 1, true, ['x'], { a: 'b' }]) assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn'], bad))).code, 'E_SCHEMA', JSON.stringify(bad));
});

test('withdrawn and a value exclude each other; one of them is required', () => {
  assert.equal(checkReceipt(resign({ ...WRECEIPT, type: 'number', value: '1.1' })).code, 'E_SCHEMA');
  assert.equal(checkReceipt(resign({ ...WRECEIPT, type: 'number' })).code, 'E_SCHEMA');
  assert.equal(checkReceipt(resign({ ...WRECEIPT, value: '1.1' })).code, 'E_SCHEMA');
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['withdrawn']))).code, 'E_SCHEMA');
});

test('only a stored cell is withdrawn: inputs is empty', () => {
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['inputs'], ['a'.repeat(64)]))).code, 'E_SCHEMA');
});

test('a withdrawal is checked as any stored receipt: signature, publisher, time order, valid echo', () => {
  assert.equal(checkReceipt(edit(WRECEIPT, ['withdrawn'], 'Another reason, same signature.')).code, 'E_SIGNATURE');
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['publisher'], 'other.example.org'))).code, 'E_PUBLISHER_MISMATCH');
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['tx'], '2024-03-17T00:00:00.000000Z'))).code, 'E_TIME_ORDER');
  assert.equal(checkReceipt(resign(edit(WRECEIPT, ['valid', 'date', 'value'], '2024-03-14'))).code, 'E_VALID_MISMATCH');
});

// ------------------------------------------------------------------------------------------
// R1: not_covered with a withdrawal (5.5), and its binding at step 5
// ------------------------------------------------------------------------------------------

test('not_covered with a withdrawal: receipt, trust and reason; trust and receipt hash are the receipt\'s', () => {
  const r = nc(NCBODY);
  assert.deepEqual([r.ok, r.code, r.outcome, r.trust, r.receiptHash], [true, 'OK', 'not_covered', 'primary', NC.receipt_hash]);
  assert.equal(r.reason, NCBODY.reason); // the withdrawal's `withdrawn` text
});

test('a relayed withdrawal (source) is trust relayed', () => {
  const v = vector('envelope/not-covered-withdrawn-relayed');
  const r = nc(JSON.parse(v.input), v.request, receiptKeys(lib, v));
  assert.deepEqual([r.ok, r.trust], [true, 'relayed']);
  assert.equal(r.reason, JSON.parse(v.input).reason);
});

test('receipt, trust and reason go together; reason is the withdrawal\'s text', () => {
  for (const drop of ['trust', 'reason']) assert.equal(nc(edit(NCBODY, [drop])).code, 'E_ENVELOPE', 'without ' + drop);
  for (const reason of ['', NCBODY.reason + ' ', 1]) assert.equal(nc(edit(NCBODY, ['reason'], reason)).code, 'E_ENVELOPE', JSON.stringify(reason));
  for (const trust of ['computed', 'relayed', 'bogus']) assert.equal(nc(edit(NCBODY, ['trust'], trust)).code, 'E_ENVELOPE', trust);
});

test('a withdrawal is not a fault and not an error', () => {
  assert.equal(nc({ ...NCBODY, fault: 'E_FORMULA_ABSENT' }).code, 'E_ENVELOPE');
  assert.equal(nc({ ...NCBODY, error: 'E_NAME_UNBOUND' }).code, 'E_ENVELOPE');
});

test('only a withdrawal is a receipt of not_covered; a withdrawal is never ok or stale', () => {
  const ok = vector('envelope/ok-primary');
  const body = JSON.parse(ok.input);
  assert.equal(nc({ ...body, outcome: 'not_covered', reason: 'x' }, ok.request, receiptKeys(lib, ok)).code, 'E_ENVELOPE');
  for (const [outcome, extra] of [['ok', {}], ['stale', { age_seconds: 1 }]]) {
    const b = { ...edit(NCBODY, ['reason']), outcome, ...extra };
    assert.equal(checkEnvelope(200, JSON.stringify(b), NCKEYS, NCREQ).code, 'E_ENVELOPE', outcome);
  }
});

test('the status of a not_covered with a withdrawal is 404', () => {
  for (const status of [200, 202, 400, 403, 500]) assert.equal(nc(NCBODY, NCREQ, NCKEYS, status).code, 'E_ENVELOPE', String(status));
});

test('step 4: the withdrawal\'s signature is verified', () => {
  const bad = edit(NCBODY, ['receipt', 'withdrawn'], 'Altered after signing.');
  bad.reason = 'Altered after signing.';
  assert.equal(nc(bad).code, 'E_SIGNATURE');
});

test('step 5: the cell, the asof (the withdrawal stands from its asof on) and the pin', () => {
  assert.equal(nc(NCBODY, { ...NCREQ, cell_id: '0'.repeat(64) }).code, 'E_ENVELOPE');
  assert.equal(nc(NCBODY, { ...NCREQ, asof: '2024-03-18T09:00:00.000000Z' }).code, 'OK');
  assert.equal(nc(NCBODY, { ...NCREQ, asof: '2024-03-16T09:00:00.000000Z' }).code, 'OK');
  assert.equal(nc(NCBODY, { ...NCREQ, asof: '2024-03-16T08:59:59.999999Z' }).code, 'E_ENVELOPE');
  assert.equal(nc(NCBODY, { cell_id: NCREQ.cell_id }).code, 'OK');
  const fnHash = NCBODY.receipt.cell.fn_hash;
  const pinned = { ...NCBODY, fn_hash: fnHash }; // a pinned answer echoes fn_hash (5.5 step 3a)
  assert.equal(nc(pinned, { ...NCREQ, fn_hash: fnHash }).code, 'OK');
  assert.equal(nc(pinned, { ...NCREQ, fn_hash: '1'.repeat(64) }).code, 'E_ENVELOPE');
  assert.equal(nc({ ...NCBODY, fn_hash: '1'.repeat(64) }).code, 'E_ENVELOPE'); // step 6: fn_hash equals the receipt's
  assert.equal(nc({ ...NCBODY, fn_hash: fnHash }).code, 'OK');
});

test('step 6: a primary withdrawal is never computed, whatever host was asked', () => {
  assert.equal(nc(edit(NCBODY, ['trust'], 'computed'), { ...NCREQ, mesh: 'rates.example.org' }).code, 'E_ENVELOPE');
});

test('reason without a receipt (a label\'s answer, 16.7): reason alone, non-empty string within the summary limit', () => {
  const v = vector('envelope/not-covered-reason-label');
  const body = JSON.parse(v.input);
  const keys = receiptKeys(lib, v);
  assert.deepEqual(Object.keys(body).sort(), ['outcome', 'reason']);
  const r = nc(body, v.request, keys);
  assert.deepEqual([r.ok, r.code, r.trust, r.receiptHash], [true, 'OK', null, null]);
  assert.equal(r.reason, body.reason);
  for (const bad of [{ reason: '' }, { reason: 5 }, { reason: 'x'.repeat(1025) }, { trust: 'primary' }, { fault: 'E_FORMULA_ABSENT' }, { error: 'E_NAME_UNBOUND' }]) {
    assert.equal(nc({ ...body, ...bad }, v.request, keys).code, 'E_ENVELOPE', JSON.stringify(bad));
  }
});

test('reason on another outcome is refused', () => {
  const ok = vector('envelope/ok-primary');
  assert.equal(checkEnvelope(200, JSON.stringify({ ...JSON.parse(ok.input), reason: 'x' }), receiptKeys(lib, ok), ok.request).code, 'E_ENVELOPE');
});

test('a slice page leaves a withdrawn cell out: a withdrawal as a member is E_ENVELOPE', () => {
  for (const id of ['invalid/envelope-slice-member-withdrawn', 'invalid/envelope-slice-member-not-covered-withdrawn']) {
    const v = vector(id);
    const r = lib.checkSlicePage(v.status, v.input, receiptKeys(lib, v), v.request);
    assert.equal(r.code, 'E_ENVELOPE', id);
  }
});

// ------------------------------------------------------------------------------------------
// R3: slice members in whatif request descriptions and the scenario echo (5.9)
// ------------------------------------------------------------------------------------------

const MS = vector('envelope/scenario-slice-members');
const MBODY = JSON.parse(MS.input);
const MREQ = MS.request;
const MKEYS = receiptKeys(lib, MS);
const scen = (body, request = MREQ, keys = MKEYS) => checkEnvelope(200, JSON.stringify(body), keys, request);
const throwsRequest = (f, msg) => assert.throws(f, TypeError, msg); // the caller's error (5.5), not an E_* code

test('a members override: the scenario is echoed {slice, members}, the members sorted by cell id', () => {
  const r = scen(MBODY);
  assert.deepEqual([r.ok, r.code, r.outcome, r.kind], [true, 'OK', 'scenario', 'scenario']);
  assert.deepEqual(r.scenario.overrides, MBODY.scenario.overrides);
  const ov = r.scenario.overrides[0];
  assert.deepEqual(Object.keys(ov).sort(), ['members', 'slice']);
  const ids = ov.members.map((m) => cellHash(m.cell));
  assert.deepEqual(ids, [...ids].sort());
  assert.deepEqual(MREQ.overrides, MBODY.scenario.overrides); // the echo is the request's, canonical
});

test('an empty members is a valid override and must be present', () => {
  const v = vector('envelope/scenario-slice-members-empty');
  const body = JSON.parse(v.input);
  assert.deepEqual(body.scenario.overrides[0].members, []);
  assert.equal(scen(body, v.request, receiptKeys(lib, v)).code, 'OK');
  throwsRequest(() => scen(body, edit(v.request, ['overrides', 0, 'members']), receiptKeys(lib, v)));
});

test('the echo must equal the request\'s members, byte for byte after canonical JSON', () => {
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members', 0, 'value', 'value'], '9.9')).code, 'E_ENVELOPE');
  const dropped = clone(MBODY);
  dropped.scenario.overrides[0].members.pop();
  assert.equal(scen(dropped).code, 'E_ENVELOPE');
  const members = MBODY.scenario.overrides[0].members;
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members'], [...members].reverse())).code, 'E_ENVELOPE');
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members'], [...members, members[0]])).code, 'E_ENVELOPE');
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members'], [])).code, 'E_ENVELOPE');
});

test('the echo of a members request is never the add and remove form, and never both', () => {
  const o = MBODY.scenario.overrides[0];
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0], { slice: o.slice, add: [], remove: [] })).code, 'E_ENVELOPE');
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'add'], [])).code, 'E_ENVELOPE');
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'remove'], [])).code, 'E_ENVELOPE');
});

test('the echo\'s members are well-formed {cell, value} entries', () => {
  for (const bad of [null, {}, 'x', 1, [null], [{}], [{ cell: 1, value: 1 }]]) {
    assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members'], bad)).code, 'E_ENVELOPE', JSON.stringify(bad));
  }
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members', 0, 'extra'], 1)).code, 'E_ENVELOPE');
  assert.equal(scen(edit(MBODY, ['scenario', 'overrides', 0, 'members', 0, 'value', 'type'], 'string')).code, 'E_ENVELOPE');
});

test('two members overrides are sorted by slice id in the echo and in the request', () => {
  const v = vector('envelope/scenario-slice-members-two-slices');
  const body = JSON.parse(v.input);
  const keys = receiptKeys(lib, v);
  const ovs = body.scenario.overrides;
  assert.equal(ovs.length, 2);
  assert.equal(scen(body, v.request, keys).code, 'OK');
  const swapped = edit(body, ['scenario', 'overrides'], [...ovs].reverse());
  assert.equal(scen(swapped, v.request, keys).code, 'E_ENVELOPE');
  throwsRequest(() => scen(swapped, edit(v.request, ['overrides'], [...v.request.overrides].reverse()), keys));
});

test('malformed request descriptions with members are the caller\'s error (TypeError)', () => {
  assert.equal(scen(MBODY).code, 'OK'); // the well-formed description is accepted
  const o = MREQ.overrides[0];
  const m0 = o.members[0];
  const bad = [
    [{ ...o, add: [] }], // members excludes add
    [{ ...o, remove: [] }], // and remove
    [{ ...o, add: [], remove: [] }],
    [{ ...o, members: {} }], // members is an array
    [{ ...o, members: null }],
    [{ ...o, members: [m0, m0] }], // a cell twice
    [{ ...o, members: [...o.members].reverse() }], // not sorted by cell id
    [{ ...o, members: [{ cell: m0.cell }] }], // no value
    [{ ...o, members: [{ cell: m0.cell, value: { type: 'number', value: '01' } }] }],
    [{ ...o, members: [{ ...m0, extra: 1 }] }],
    [{ members: o.members }], // no slice
    [{ ...o, slice: m0.cell }], // a cell is not a slice
  ];
  for (const overrides of bad) throwsRequest(() => scen(MBODY, { ...MREQ, overrides }), JSON.stringify(overrides).slice(0, 80));
});

test('a slice may not be overridden twice, by members or by add and remove', () => {
  assert.equal(scen(MBODY).code, 'OK');
  const o = MREQ.overrides[0];
  throwsRequest(() => scen(MBODY, { ...MREQ, overrides: [o, o] }));
  throwsRequest(() => scen(MBODY, { ...MREQ, overrides: [o, { slice: o.slice, add: [], remove: [] }] }));
});

test('the one-member and with-value vectors, through the API', () => {
  for (const id of ['scenario-slice-members-one', 'scenario-slice-members-with-value']) {
    const v = vector('envelope/' + id);
    const r = checkEnvelope(v.status, v.input, receiptKeys(lib, v), v.request);
    assert.deepEqual([r.ok, r.outcome], [true, 'scenario'], id);
    assert.deepEqual(r.scenario.overrides, JSON.parse(v.input).scenario.overrides, id);
  }
});

test('the bad_request answers for members with add or remove, or a cell that is not a member: E_SLICE_MEMBER', () => {
  for (const id of ['whatif-bad-request-members-with-add', 'whatif-bad-request-members-with-remove', 'whatif-bad-request-members-not-member']) {
    const v = vector('envelope/' + id);
    const r = checkEnvelope(v.status, v.input, receiptKeys(lib, v), v.request);
    assert.deepEqual([r.ok, r.outcome], [true, 'bad_request'], id);
    assert.equal(JSON.parse(v.input).error, 'E_SLICE_MEMBER');
  }
});

test('a scenario with members is never a receipt, and needs overrides in the request', () => {
  const r = scen(MBODY);
  assert.deepEqual([r.trust, r.receiptHash, r.fault], [null, null, null]);
  const { overrides, ...noOverrides } = MREQ;
  assert.equal(scen(MBODY, noOverrides).code, 'E_ENVELOPE');
});

// ------------------------------------------------------------------------------------------
// 7.3: test case ids with members and withdrawn inputs
// ------------------------------------------------------------------------------------------

const caseId = (test) => sha256(canonicalizeJcs(test)).slice(0, 16);

test('the case id is the first 16 hex digits of the SHA-256 of the test\'s JCS (members and withdrawn inputs)', () => {
  for (const name of ['members', 'members-empty', 'members-one', 'withdrawn', 'withdrawn-in-members']) {
    const v = vector('jcs/test-case-id-inputs-' + name);
    assert.equal(caseId(JSON.parse(v.input)), v.sha256.slice(0, 16), name);
    assert.ok(v.description.includes(caseId(JSON.parse(v.input))), name);
    assert.equal(sha256(lib.canonicalize(v.input, 'jcs')), v.sha256, name); // the library's own JCS agrees
  }
});

test('two tests with different members are two cases; member order in the object does not matter', () => {
  const a = JSON.parse(vector('jcs/test-case-id-inputs-members').input);
  const k = Object.keys(a.inputs)[0];
  const b = clone(a);
  b.inputs[k].members = Object.fromEntries(Object.entries(b.inputs[k].members).reverse());
  assert.equal(caseId(a), caseId(b));
  const first = Object.keys(b.inputs[k].members)[0];
  b.inputs[k].members[first].value = '1.15';
  assert.notEqual(caseId(a), caseId(b));
  const c = clone(a);
  c.inputs[k].members = {};
  assert.notEqual(caseId(a), caseId(c));
});

// ------------------------------------------------------------------------------------------
// K8: label_fold
// ------------------------------------------------------------------------------------------

test('label_fold is the last key normalisation rule', () => {
  assert.equal(KEY_NORMALISATIONS.at(-1), 'label_fold');
  assert.equal(KEY_NORMALISATIONS.length, 7);
});

test('label_fold: a canonical label is its own folding', () => {
  for (const good of ['apple', 'green apple', 'strasse', 'a1', 'σσ']) assert.equal(codeOf(() => checkKeyNormalisation('label_fold', good)), 'OK', good);
  for (const bad of ['Apple', 'green  apple', 'straße', ' apple', 'apple ', 'a b', 'İ', 'APPLE', '']) {
    assert.equal(codeOf(() => checkKeyNormalisation('label_fold', bad)), 'E_KEY_NORMALISATION', JSON.stringify(bad));
  }
  assert.ok(['E_KEY_NORMALISATION', 'E_CANON_STRING'].includes(codeOf(() => checkKeyNormalisation('label_fold', 'é'))));
});

// ------------------------------------------------------------------------------------------
// C2: find results
// ------------------------------------------------------------------------------------------

test('every find-result vector (22): valid ones pass, invalid ones are E_DESCRIBE', () => {
  const vs = loadVectors().filter((v) => v.kind === 'find-result');
  assert.equal(vs.length, 22); // 16 at spec-0.7.0; spec-0.7.1 (0edfd28): + 6 (listed results, unknown members)
  for (const v of vs) assert.equal(codeOf(() => lib.checkFindResult(v.input)), v.valid ? 'OK' : v.error, v.id);
});

test('facets of a find result: at most five keys, each 1 to 8 names of at most 32 bytes, ascending and unique', () => {
  const base = JSON.parse(vector('describe/find-result-facets').input);
  const check = (facets) => codeOf(() => lib.checkFindResult(JSON.stringify({ ...base, facets })));
  assert.equal(check(base.facets), 'OK');
  const badFacets = [{}, { thing: [] }, { thing: 'currency' }, { thing: ['b', 'a'] }, { thing: ['a', 'a'] }, { thing: [1] }, { thing: ['Currency'] }, { thing: ['a'.repeat(33)] }, { unit: ['x'] }, { thing: Array.from({ length: 9 }, (_, i) => `f${i}`) }, [], 'x', null];
  for (const bad of badFacets) assert.equal(check(bad), 'E_DESCRIBE', JSON.stringify(bad));
  for (const good of [{ thing: ['a'.repeat(32)] }, { domain: Array.from({ length: 8 }, (_, i) => `f${i}`) }, { region: ['none'] }]) assert.equal(check(good), 'OK', JSON.stringify(good));
});
