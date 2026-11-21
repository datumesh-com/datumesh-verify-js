// What spec-0.6.2 changes for a verifier library (SPEC.md 7.1, 8.1, 8.5, 10.3, units.md; D111,
// D114), through the public API. The vectors run in test/conformance.test.mjs; these tests pin the
// rules the vectors do not state in one place:
//   - units: the literals `shares` and `pure`, a rate per `shares`, and a resolved rate as the
//     value of a whole-unit argument reference (units.md 2.3, 3, 4);
//   - licences: the `public:<https URL>` form, its 512 limit, the tier table with public
//     information as tier 2, step 5's byte-greatest rule, entitlement `open` for public inputs.
// The named test_case vectors (P3) are ordinary vectors: the runner test below confirms them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from '../dist/esm/index.js';
import * as cjs from '../dist/cjs/index.js';
import { makeRunner, compare, SKIPPED_KINDS } from '../tools/vector-runner.mjs';
import { root, loadVectors, vector } from './helpers.mjs';

const { canonicalize, functionHash, resolvedUnit, inheritLicence, checkEntitlement, inputLicences, licenceTier, keysFromResponse, DatumeshError } = lib;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const run = makeRunner(lib, sha256);
const all = loadVectors();
const fresh = all.filter((v) => /^spec-0\.6\.2/.test(v.description ?? ''));
const codeOf = (f) => {
  try {
    f();
    return 'OK';
  } catch (e) {
    // By name too: the CommonJS build's DatumeshError is another class than the ESM one.
    if (e instanceof DatumeshError || e?.name === 'DatumeshError') return e.code;
    throw e;
  }
};
const FN = 'calc.example.net/convert';
const T0 = '2024-03-16T09:00:00.000000Z';
const SEC = 'public:https://www.sec.gov/privacy';
const TREASURY = 'public:https://home.treasury.gov/privacy-policy-and-legal-notices-and-more';
const RESTRICTED = 'https://rates.example.org/licences/restricted';

// ------------------------------------------------------------------------------------------
// The runner: every new vector of the kinds the library runs
// ------------------------------------------------------------------------------------------

test('there are 159 spec-0.6.2 vectors, 124 of them for a verifier library; the runner gives every one its stated answer', async () => {
  assert.equal(fresh.length, 159);
  assert.equal(fresh.filter((v) => !SKIPPED_KINDS.includes(v.kind)).length, 124);
  const by = {};
  for (const v of fresh) by[v.kind] = (by[v.kind] ?? 0) + 1;
  assert.deepEqual(by, { unit: 31, function: 19, licence: 39, entitlement: 15, receipt: 15, envelope: 5, formula: 21, 'formula-eval': 14 });
  for (const v of fresh) {
    if (SKIPPED_KINDS.includes(v.kind)) assert.deepEqual(await run(v), { id: v.id, error: null, skipped: v.kind }, v.id);
    else assert.deepEqual(compare(v, await run(v)), [], v.id);
  }
});

test('the named test_case vectors (P3) are ordinary: they pass with no special code', async () => {
  const ids = ['envelope/test-case-named-primary', 'envelope/test-case-named-counterexample', 'receipt/test-case-named-true', 'receipt/test-case-named-counterexample', 'function/test-case-named', 'invalid/envelope-test-case-named-computed', 'invalid/envelope-test-case-named-computed-true', 'invalid/envelope-test-case-named-relayed'];
  const byId = Object.fromEntries(all.map((v) => [v.id, v]));
  for (const id of ids) {
    assert.ok(byId[id], id);
    assert.deepEqual(compare(byId[id], await run(byId[id])), [], id);
  }
});

// ------------------------------------------------------------------------------------------
// Units
// ------------------------------------------------------------------------------------------

const desc = (args, returns) => ({ code: { body: '', lang: 'stored' }, inputs: [], signature: { args, returns } });
const retDesc = (unit) => desc({ date: { type: 'date', valid: true } }, { type: 'number', unit });
const fnCode = (d) => codeOf(() => canonicalize(d, 'function'));
const argDesc = (unit) => desc({ x: { type: 'number', unit, valid: false } }, 'boolean');

test('units.md 2.3: `shares` and `pure` are literal units, as a return unit and as an argument unit', () => {
  for (const u of ['shares', 'pure']) {
    assert.equal(fnCode(retDesc(u)), 'OK', u);
    assert.equal(fnCode(argDesc(u)), 'OK', u);
  }
  // Byte for byte: no case folding, no singular, `pure` is not `1`.
  for (const u of ['Shares', 'SHARES', 'share', 'Pure', 'PURE', 'pures']) assert.equal(fnCode(retDesc(u)), 'E_CANON_UNIT', u);
  assert.notEqual(functionHash(retDesc('pure')), functionHash(retDesc('1')));
  assert.notEqual(functionHash(retDesc('shares')), functionHash(retDesc('count')));
});

test('units.md 1, 2.3: a rate\'s `per` may be `shares`; `of` may not, and no other count or ratio may be `per`', () => {
  assert.equal(fnCode(retDesc({ of: 'USD', per: 'shares' })), 'OK');
  assert.equal(fnCode(retDesc({ of: 'EUR', per: 'shares' })), 'OK');
  assert.equal(fnCode(desc({ date: { type: 'date', valid: true }, x: { type: 'string', valid: false } }, { type: 'number', unit: { of: { arg: 'x' }, per: 'shares' } })), 'OK');
  for (const [what, unit] of Object.entries({
    'of shares': { of: 'shares', per: 'USD' },
    'shares both': { of: 'shares', per: 'shares' },
    'of pure': { of: 'pure', per: 'EUR' },
    'per pure': { of: 'USD', per: 'pure' },
    'per count': { of: 'USD', per: 'count' },
    'per 1': { of: 'USD', per: '1' },
    'per a physical unit': { of: 'USD', per: 'kWh' },
    'per shares, capitalised': { of: 'USD', per: 'Shares' },
  })) assert.equal(fnCode(retDesc(unit)), 'E_CANON_UNIT', what);
  // Still not a literal: the string form of a rate (units.md 1).
  for (const s of ['USD/shares', 'USD/EUR', 'EUR/shares']) assert.equal(fnCode(retDesc(s)), 'E_CANON_UNIT', s);
  // Both sides references: whether `per` is a currency or `shares` is for resolution.
  const both = desc({ date: { type: 'date', valid: true }, per: { type: 'string', valid: false }, of: { type: 'string', valid: false } }, { type: 'number', unit: { of: { arg: 'of' }, per: { arg: 'per' } } });
  assert.equal(fnCode(both), 'OK');
  assert.equal(functionHash(retDesc({ of: 'USD', per: 'shares' })).length, 64);
});

const ratioDesc = desc({ date: { type: 'date', valid: true }, per: { type: 'string', valid: false }, of: { type: 'string', valid: false } }, { type: 'number', unit: { of: { arg: 'of' }, per: { arg: 'per' } } });
const unitArgDesc = desc({ date: { type: 'date', valid: true }, unit: { type: 'string', valid: false }, concept: { type: 'string', valid: false } }, { type: 'number', unit: { arg: 'unit' } });
const cellOf = (d, args) => ({ ns: 'data.example.org', fn_hash: functionHash(d), fn: 'f', args: { date: { type: 'date', value: '2025-12-31' }, ...Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { type: 'string', value: v }])) } });
const resolveRate = (per, of) => resolvedUnit(ratioDesc, cellOf(ratioDesc, { per, of }));
const resolveArg = (unit) => resolvedUnit(unitArgDesc, cellOf(unitArgDesc, { unit, concept: 'X' }));

test('units.md 3: a rate resolves to <of>/<per>, `per` may resolve to `shares`; `of` must be a currency', () => {
  assert.equal(resolveRate('shares', 'EUR'), 'EUR/shares');
  assert.equal(resolveRate('shares', 'USD'), 'USD/shares');
  assert.equal(resolveRate('EUR', 'USD'), 'USD/EUR'); // unchanged
  const bad = [
    ['count', 'USD'], // per is not a currency or shares
    ['pure', 'USD'],
    ['1', 'USD'],
    ['EUR', 'shares'], // of is not a currency
    ['EUR', 'pure'],
    ['EUR', 'USD/shares'], // of may not resolve to a rate
    ['USD/shares', 'EUR'], // per may not resolve to a rate
    ['Shares', 'USD'],
    ['', 'USD'],
  ];
  for (const [per, of] of bad) assert.equal(codeOf(() => resolveRate(per, of)), 'E_CANON_UNIT', `${of} per ${per}`);
});

test('units.md 3: a whole-unit argument reference takes a listed literal, or a resolved rate <of>/<per> split at its one `/`', () => {
  // Literals, including `shares`, `pure` as filed, and those that contain a `/`.
  for (const u of ['EUR', 'shares', 'pure', '1', 'count', 'percent', 'm/s', 'km/h', 'W/m2', 'kWh']) assert.equal(resolveArg(u), u, u);
  // A rate's resolved form: a currency, a `/`, a currency or `shares`.
  for (const u of ['USD/shares', 'EUR/USD', 'USD/EUR', 'GBP/shares']) assert.equal(resolveArg(u), u, u);
  // Two `/`, an empty side, a side not allowed there, or something that is no unit.
  for (const u of ['USD/EUR/GBP', 'USD//EUR', '/EUR', 'USD/', '/', 'shares/USD', 'shares/shares', 'pure/EUR', 'USD/pure', 'USD/count', 'USD/m', 'usd/shares', 'USD/Shares', 'USD/SHARES', 'm/s/s', 'Pure', 'SHARES', 'nonsense', '']) assert.equal(codeOf(() => resolveArg(u)), 'E_CANON_UNIT', JSON.stringify(u));
  // A listed literal with a `/` is a literal, never split.
  assert.equal(resolveArg('km/h'), 'km/h');
  assert.equal(resolveArg('W/m2'), 'W/m2');
});

test('units.md 3: a referenced argument still must be bound and a string (E_ARG_MISSING, E_ARG_TYPE); a rate in a signature is only the object form', () => {
  const missing = { ...cellOf(unitArgDesc, { unit: 'EUR' }) };
  delete missing.args.unit;
  assert.equal(codeOf(() => resolvedUnit(unitArgDesc, missing)), 'E_ARG_MISSING');
  const typed = cellOf(unitArgDesc, { unit: 'EUR' });
  typed.args.unit = { type: 'number', value: '1' };
  assert.equal(codeOf(() => resolvedUnit(unitArgDesc, typed)), 'E_ARG_TYPE');
  assert.equal(fnCode(retDesc('USD/shares')), 'E_CANON_UNIT');
});

test('units: the new unit vectors through resolvedUnit and the descriptor check, both builds', () => {
  const units = fresh.filter((v) => v.kind === 'unit');
  assert.equal(units.length, 31);
  for (const lb of [lib, cjs]) {
    for (const v of units) {
      const { descriptor, cell } = JSON.parse(v.input);
      if (v.valid) assert.equal(lb.resolvedUnit(descriptor, cell), v.unit, v.id);
      else assert.equal(codeOf(() => lb.resolvedUnit(descriptor, cell)), v.error, v.id);
    }
  }
  const fns = fresh.filter((v) => v.kind === 'function');
  assert.equal(fns.length, 19);
  for (const v of fns) {
    if (v.valid) assert.equal(Buffer.from(lib.canonicalize(v.input, 'function')).toString('utf8'), v.canonical, v.id);
    else assert.equal(codeOf(() => lib.canonicalize(v.input, 'function')), v.error, v.id);
  }
});

test('the embedded unit list holds `shares` and `pure` in the ratio group (src/units-data.ts from spec/units.md)', () => {
  const md = readFileSync(join(root, 'spec', 'units.md'), 'utf8');
  assert.match(md, /^percent permille bp 1 count shares pure$/m);
  const data = readFileSync(join(root, 'src', 'units-data.ts'), 'utf8');
  assert.match(data, /'shares'|"shares"/);
  assert.match(data, /'pure'|"pure"/);
});

// ------------------------------------------------------------------------------------------
// Licences: the public: form (8.1), the tiers (8.5), step 5, entitlement (10.3)
// ------------------------------------------------------------------------------------------

test('8.1: `public:<https URL>` is a licence; the prefix, the scheme and the lower-case literal are exact', () => {
  for (const l of [SEC, TREASURY, 'public:https://a', 'public:https://example.org/terms?x=1#y']) assert.equal(codeOf(() => licenceTier(l)), 'OK', l);
  const bad = {
    'no URL': 'public:',
    'http': 'public:http://www.sec.gov/privacy',
    'an SPDX identifier': 'public:CC0-1.0',
    'bare https': 'public:www.sec.gov/privacy',
    'no colon': 'publichttps://www.sec.gov/privacy',
    'uppercase': 'Public:https://www.sec.gov/privacy',
    'all uppercase': 'PUBLIC:https://www.sec.gov/privacy',
    'doubled prefix': 'public:public:https://www.sec.gov/privacy',
    'leading space': ' public:https://www.sec.gov/privacy',
    'a space in the URL': 'public:https://www.sec.gov/pri vacy',
    'a tab in the URL': 'public:https://www.sec.gov/pri\tvacy',
    'non-ASCII': 'public:https://www.sec.gov/privacyé',
    'uppercase scheme': 'public:HTTPS://www.sec.gov/privacy',
    'a trailing newline': 'public:https://www.sec.gov/privacy\n',
  };
  for (const [what, l] of Object.entries(bad)) assert.equal(codeOf(() => licenceTier(l)), 'E_CANON_LICENCE', what);
});

test('8.1, 4.5: the whole `public:` string, prefix included, is at most 512 characters; grammar is checked before length', () => {
  const url = (n) => `public:https://${'a'.repeat(n - 'public:https://'.length)}`;
  assert.equal(url(512).length, 512);
  assert.equal(codeOf(() => licenceTier(url(512))), 'OK');
  assert.equal(codeOf(() => licenceTier(url(513))), 'E_CANON_LIMIT');
  // An https URL keeps its 512 for the URL alone, as before.
  const https = (n) => `https://${'a'.repeat(n - 'https://'.length)}`;
  assert.equal(codeOf(() => licenceTier(https(512))), 'OK');
  assert.equal(codeOf(() => licenceTier(https(513))), 'E_CANON_LIMIT');
  // Grammar first: a too-long string that is malformed is E_CANON_LICENCE.
  assert.equal(codeOf(() => licenceTier(`public:http://${'a'.repeat(600)}`)), 'E_CANON_LICENCE');
  assert.equal(codeOf(() => licenceTier(`public:${'a'.repeat(600)}`)), 'E_CANON_LICENCE');
  // The same limit in a receipt's licence (the receipt vectors) and in a declaration.
  const long = vector('receipt/licence-public-max-length');
  assert.equal(JSON.parse(long.input).licence.length, 512);
  assert.equal(lib.verify(long.input, Object.entries(long.keys).map(([h, e]) => keysFromResponse(h, e.https.status, e.https.body))).ok, true);
});

test('8.5: the tier table: 1 public domain, 2 public information, 3 attribution, 4 share-alike, 5 restricted', () => {
  const tiers = {
    'CC0-1.0': 1, 'PDDL-1.0': 1,
    [SEC]: 2, [TREASURY]: 2, 'public:https://a': 2,
    MIT: 3, 'Apache-2.0': 3, 'CC-BY-4.0': 3, 'OGL-UK-3.0': 3,
    'CC-BY-SA-4.0': 4, 'ODbL-1.0': 4,
    'CC-BY-NC-4.0': 5, 'cc0-1.0': 5, mit: 5, [RESTRICTED]: 5,
  };
  for (const [l, t] of Object.entries(tiers)) assert.equal(licenceTier(l), t, l);
  assert.throws(() => licenceTier(2), TypeError);
});

const I = (L, D = null, meshLicence = 'CC-BY-4.0', issued = T0) => inheritLicence(L, D, FN, issued, meshLicence);

test('8.5 step 5: a public: input is open, needs no declaration, and sits between public domain and attribution', () => {
  assert.deepEqual(I([SEC]), { licence: SEC, reason: 'open' });
  assert.deepEqual(I([SEC, SEC]), { licence: SEC, reason: 'open' });
  assert.deepEqual(I([SEC, 'CC0-1.0']), { licence: SEC, reason: 'open' }); // above public domain
  assert.deepEqual(I(['PDDL-1.0', SEC, 'CC0-1.0']), { licence: SEC, reason: 'open' });
  assert.deepEqual(I([SEC, 'CC-BY-4.0']), { licence: 'CC-BY-4.0', reason: 'open' }); // attribution wins
  assert.deepEqual(I([SEC, 'MIT']), { licence: 'MIT', reason: 'open' });
  assert.deepEqual(I([TREASURY, 'CC0-1.0', 'CC-BY-4.0']), { licence: 'CC-BY-4.0', reason: 'open' });
  assert.deepEqual(I([SEC, 'CC-BY-SA-4.0']), { licence: 'CC-BY-SA-4.0', reason: 'open' }); // share-alike wins; public is not share-alike
  assert.deepEqual(I([SEC, 'ODbL-1.0', 'CC0-1.0']), { licence: 'ODbL-1.0', reason: 'open' });
  assert.deepEqual(I([], null, SEC), { licence: SEC, reason: 'no_inputs' }); // a mesh's own licence may be public:
});

test('8.5 step 5: of several different public: licences the one greatest in byte order wins, whatever the order', () => {
  assert.ok(SEC > TREASURY); // `www` over `home`
  for (const L of [[SEC, TREASURY], [TREASURY, SEC], [TREASURY, SEC, TREASURY], [SEC, 'CC0-1.0', TREASURY]]) assert.deepEqual(I(L), { licence: SEC, reason: 'open' });
  // Byte order, not length or locale: a prefix is less than the longer string.
  const a = 'public:https://example.org/terms';
  const b = 'public:https://example.org/terms/v2';
  assert.deepEqual(I([a, b]), { licence: b, reason: 'open' });
  assert.deepEqual(I([b, a]), { licence: b, reason: 'open' });
  // Case counts byte for byte: lower case is greater than upper case in the path.
  const up = 'public:https://example.org/Terms';
  const lo = 'public:https://example.org/terms';
  assert.deepEqual(I([up, lo]), { licence: lo, reason: 'open' });
  assert.deepEqual(I([lo, up]), { licence: lo, reason: 'open' });
  // Three different ones; a higher-tier open licence still wins over all of them.
  const three = [SEC, TREASURY, 'public:https://data.example.gov/open'];
  assert.deepEqual(I(three), { licence: SEC, reason: 'open' });
  assert.deepEqual(I([...three, 'CC-BY-4.0']), { licence: 'CC-BY-4.0', reason: 'open' });
  // Byte order is UTF-8 byte order for the characters the grammar admits (ASCII): code unit order agrees.
  assert.deepEqual(I(['public:https://a.example/~', 'public:https://a.example/z']), { licence: 'public:https://a.example/~', reason: 'open' });
});

test('8.5 steps 2 and 4 with public: inputs: share-alike conflicts only with another share-alike or a restricted licence; a restricted one needs its declaration and wins over public information', () => {
  const decl = { [FN]: [{ licence: RESTRICTED, valid_from: '2020-01-01T00:00:00.000000Z' }] };
  assert.deepEqual(I([SEC, RESTRICTED], decl), { licence: RESTRICTED, reason: 'declared' });
  assert.deepEqual(I([RESTRICTED, SEC, TREASURY, 'CC0-1.0'], decl), { licence: RESTRICTED, reason: 'declared' });
  assert.deepEqual(I([SEC, RESTRICTED]), { licence: null, reason: 'not_declared' });
  assert.deepEqual(I([SEC, RESTRICTED], { [FN]: [{ licence: RESTRICTED, valid_from: '2025-01-01T00:00:00.000000Z' }] }), { licence: null, reason: 'declaration_not_open' });
  assert.deepEqual(I([SEC, 'CC-BY-SA-4.0', RESTRICTED], decl), { licence: null, reason: 'share_alike_conflict' });
  assert.deepEqual(I([SEC, 'CC-BY-SA-4.0', 'ODbL-1.0']), { licence: null, reason: 'share_alike_conflict' });
  assert.deepEqual(I([SEC, 'CC-BY-SA-4.0']), { licence: 'CC-BY-SA-4.0', reason: 'open' });
  // A public: licence is never itself restricted: two different ones are no restricted_conflict.
  assert.notEqual(I([SEC, TREASURY]).reason, 'restricted_conflict');
  // A declaration naming a public: licence changes nothing: public information needs none.
  assert.deepEqual(I([SEC], { [FN]: [] }), { licence: SEC, reason: 'open' });
});

test('8.5: inheritLicence refuses a malformed public: licence with the same codes as 8.1, in the lineage list as in the mesh licence', () => {
  assert.equal(codeOf(() => I(['public:http://www.sec.gov/privacy'])), 'E_CANON_LICENCE');
  assert.equal(codeOf(() => I(['public:'])), 'E_CANON_LICENCE');
  assert.equal(codeOf(() => I([SEC, 'public:CC0-1.0'])), 'E_CANON_LICENCE');
  assert.equal(codeOf(() => I([], null, 'public:http://x')), 'E_CANON_LICENCE');
  assert.equal(codeOf(() => I([`public:https://${'a'.repeat(600)}`])), 'E_CANON_LIMIT');
});

test('licence vectors: the new public-* ones through inheritLicence, both builds (a pure function, one result per vector)', () => {
  const vs = fresh.filter((v) => v.kind === 'licence');
  assert.equal(vs.length, 39);
  for (const lb of [lib, cjs]) {
    for (const v of vs) {
      const call = () => lb.inheritLicence(v.licences, v.declarations ?? null, v.fn, v.issued, v.mesh_licence);
      if (v.valid) assert.deepEqual(call(), { licence: v.licence, reason: v.reason }, v.id);
      else assert.equal(codeOf(call), v.error, v.id);
    }
  }
});

test('10.3 entitlement: a computed receipt over public inputs that carries the rule\'s licence is entitled with `open`; another licence is licence_mismatch; a stored one is no_inputs', () => {
  const ids = fresh.filter((v) => v.kind === 'entitlement').map((v) => v.id);
  assert.equal(ids.length, 15);
  const results = {};
  for (const id of ids) {
    const v = vector(id);
    const ks = Object.entries(v.keys).map(([h, e]) => keysFromResponse(h, e.https.status, e.https.body));
    const check = () => {
      const R = JSON.parse(v.input);
      const L = inputLicences(v.input, v.receipts ?? {}, v.manifests ?? {}, ks);
      const K = ks.find((k) => k.host === R.cell.ns.split('/')[0]);
      return checkEntitlement(v.input, L, K);
    };
    // The two invalid ones (invalid/entitlement-public-*) are refused with their codes, not answered.
    if (!v.valid) {
      assert.equal(codeOf(check), v.error, id);
      continue;
    }
    const e = check();
    assert.deepEqual([e.entitled, e.reason], [v.entitled, v.reason], id);
    results[id] = e;
  }
  assert.deepEqual([results['entitlement/public-open'].entitled, results['entitlement/public-open'].reason], [true, 'open']);
  assert.ok(results['entitlement/public-open'].licence.startsWith('public:'));
  assert.deepEqual([results['entitlement/stored-public'].entitled, results['entitlement/stored-public'].reason], [true, 'no_inputs']);
  assert.deepEqual([results['entitlement/public-with-cc0-mismatch'].entitled, results['entitlement/public-with-cc0-mismatch'].reason], [false, 'licence_mismatch']);
  assert.deepEqual([results['entitlement/public-share-alike-conflict'].entitled, results['entitlement/public-share-alike-conflict'].reason], [false, 'share_alike_conflict']);
  // The rule's licence is the one the receipt must carry: the greatest public: licence of two.
  assert.equal(results['entitlement/public-two-greatest'].licence, SEC);
  assert.equal(results['entitlement/public-two-greatest'].reason, 'open');
  assert.equal(results['entitlement/public-two-lesser-mismatch'].reason, 'licence_mismatch');
});

test('10.3 entitlement: no new reason, the reason set is still the eight of spec-0.5.0', () => {
  const reasons = new Set(fresh.filter((v) => v.kind === 'entitlement' && v.valid).map((v) => v.reason));
  for (const r of reasons) assert.ok(['no_inputs', 'open', 'declared', 'share_alike_conflict', 'restricted_conflict', 'not_declared', 'declaration_not_open', 'licence_mismatch'].includes(r), r);
});

test('a receipt with a public: licence verifies; a malformed one is E_CANON_LICENCE in the receipt (the receipt vectors)', () => {
  const ok = vector('receipt/licence-public');
  const ks = (v) => Object.entries(v.keys).map(([h, e]) => keysFromResponse(h, e.https.status, e.https.body));
  assert.equal(JSON.parse(ok.input).licence.startsWith('public:'), true);
  assert.equal(lib.verify(ok.input, ks(ok)).ok, true);
  for (const v of fresh.filter((x) => x.kind === 'receipt' && !x.valid)) assert.equal(codeOf(() => lib.canonicalize(v.input, 'receipt')), v.error, v.id);
});
