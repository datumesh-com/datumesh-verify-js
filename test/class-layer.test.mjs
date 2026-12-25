// The class layer (SPEC 7, 16.1, 16.3, 5.5, 5.6, 11; provisional): what a verifier library gains.
//   - 7: an argument declaration may carry `view`, whose only value is `true` (E_SCHEMA otherwise); it is part of the
//     canonical form and so of the function hash. No existing hash changes;
//   - 16.1: `extent.from`, an array of the class's method names, ascending and unique, at least one; each a stored
//     function that takes exactly the class keys. `from` and `keys` are not used together (E_CLASS_MEMBER), a name that
//     is not such a method is E_CLASS_MEMBER, unsorted is E_CANON_SET. The class vectors of this round have no
//     `env.definer`: defineClass takes it as optional (no owner check without it);
//   - 16.3: a method name beginning with `super_` is E_CLASS_MEMBER in a class as its author writes it, unless it is
//     named in `generated` (the methods define made); a subclass does not inherit the parent's `super_` methods;
//   - 5.6: a page of the slice endpoint may carry `omitted` (`count`, `reasons`); the slice endpoint's `bad_request`
//     may carry E_FORMULA_UNBOUNDED and an optional `detail` (at most 1024 bytes);
//   - 11: the runner skips the kind `subclass` with a reason, and runs a class vector with no `env.definer`;
//   - 16.8: `linked_from` and `rebuilt_from` in a class answer are members no describe answer defines: ignored;
//   - 10.1 step 7.4: a receipt whose `type` is not the function's declared return type is E_RETURN_TYPE.
//
// The vectors of this round are copied into test/fixtures/class-layer (`<vector id with / as __>.json`): the round is
// not vendored in spec/. Written before the implementation: the tests that need it fail until the library supports the
// class layer.
//
// RELEASED TESTS THAT MOVE WHEN THE SPEC RELEASE WITH THESE VECTORS IS TAKEN IN (they stay unchanged until then; the
// runner lines of tools/vector-runner.mjs, L61-72 SKIPPED_KINDS and SKIP_REASONS, are the implementer's):
//   - test/conformance.test.mjs: the vector counts per kind, the kind list, and the SKIPPED_KINDS list (`subclass`);
//   - test/spec-0.7.1.test.mjs L365-368: SKIP_REASONS keys equal formula + files + convenience kinds.
//
// API assumed (names provisional): defineClass(descriptor, name, { definer?, functions, classes, generated? });
// checkEnvelope / checkSlicePage / checkDescribe as released; tools/vector-runner.mjs exports SKIP_REASONS with `subclass`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as lib from '../dist/esm/index.js';
import * as runnerModule from '../tools/vector-runner.mjs';
import { receiptKeys, recomputeOf } from '../tools/vector-runner.mjs';
import { root } from './helpers.mjs';

const { DatumeshError, defineClass, classHash, functionHash, canonicalize, checkEnvelope, checkSlicePage, checkDescribe, verify } = lib;
const clone = (x) => JSON.parse(JSON.stringify(x));
const sha = (t) => createHash('sha256').update(t).digest('hex');
const text = (b) => new TextDecoder().decode(b);
const FX = join(root, 'test', 'fixtures', 'class-layer');
const fixture = (id) => JSON.parse(readFileSync(join(FX, `${id.replace('/', '__')}.json`), 'utf8'));
const codeOf = (f) => {
  try {
    f();
    return 'OK';
  } catch (e) {
    if (e instanceof DatumeshError || e?.name === 'DatumeshError') return e.code;
    throw e;
  }
};

// ------------------------------------------------------------------------------------------
// 7: the view mark
// ------------------------------------------------------------------------------------------

const DATE = '{"type":"date","valid":true}';
const DATE_VIEW = '{"type":"date","valid":true,"view":true}';
const COMPANY = '{"type":"string","valid":false}';
const descriptor = (dateMember, companyMember = COMPANY) =>
  `{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{"company":${companyMember},"date":${dateMember}},"order":["company","date"],"returns":{"type":"number","unit":"1"}}}`;

test('a view argument is accepted and is in the canonical form and the hash', () => {
  const t = descriptor(DATE_VIEW);
  assert.equal(text(canonicalize(t, 'function')), t); // members in JCS order: valid before view
  assert.equal(functionHash(t), sha(t));
  assert.equal(functionHash(JSON.parse(t)), sha(t));
});

test('the mark is part of the hash, and which argument carries it matters', () => {
  const plain = functionHash(descriptor(DATE));
  const marked = functionHash(descriptor(DATE_VIEW));
  const other = functionHash(descriptor(DATE, '{"type":"string","valid":false,"view":true}'));
  assert.equal(new Set([plain, marked, other]).size, 3);
});

test('the mark is allowed on every kind of argument', () => {
  for (const decl of [
    '"type":"string","valid":false',
    '"type":"string","valid":true',
    '"type":"date","valid":true',
    '"type":"instant","valid":true',
    '"type":"number","unit":"1","valid":false',
    '"type":"boolean","valid":false',
    '"type":"string","classes":["a.example.org/account"],"valid":false',
    '"type":"string","key_normalisation":"upper_ascii","valid":false',
    '"type":"date","valid":true,"default":"asof"',
    '"type":"string","default":"main","valid":false',
  ]) {
    const member = JSON.stringify(Object.fromEntries(Object.entries({ ...JSON.parse(`{${decl}}`), view: true }).sort(([a], [b]) => (a < b ? -1 : 1))));
    const t = descriptor(member);
    assert.equal(text(canonicalize(t, 'function')), t, member);
  }
});

test('a view argument may have a default as well', () => {
  const both = functionHash(descriptor('{"default":"asof","type":"date","valid":true,"view":true}'));
  const onlyDefault = functionHash(descriptor('{"default":"asof","type":"date","valid":true}'));
  const onlyView = functionHash(descriptor(DATE_VIEW));
  assert.equal(new Set([both, onlyDefault, onlyView]).size, 3);
});

test('a formula function may use the mark', () => {
  const t =
    '{"code":{"body":"a.example.org/b(date: date)\\n","lang":"formula"},"inputs":["a.example.org/b"],"signature":{"args":{"date":{"type":"date","valid":true,"view":true}},"order":["date"],"returns":{"type":"number","unit":"1"}}}';
  assert.equal(text(canonicalize(t, 'function')), t);
});

test('the vector view: false is E_SCHEMA', async () => {
  const v = fixture('invalid/function-layer-view-false');
  assert.equal(v.error, 'E_SCHEMA');
  assert.equal(codeOf(() => canonicalize(v.input, 'function')), 'E_SCHEMA');
  const run = runnerModule.makeRunner(lib, (b) => sha(b));
  assert.deepEqual(await run(v), { id: v.id, error: 'E_SCHEMA' });
});

test('only the value true is allowed', () => {
  for (const bad of ['false', '"true"', '"view"', '1', '0', 'null', '[]', '[true]', '{}', '{"view":true}']) {
    const t = descriptor(`{"type":"date","valid":true,"view":${bad}}`);
    assert.equal(codeOf(() => canonicalize(t, 'function')), 'E_SCHEMA', bad);
  }
});

test('the mark is a member of an argument and of nothing else', () => {
  const onReturns = '{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{},"returns":{"type":"number","unit":"1","view":true}}}';
  const onSignature = '{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{},"returns":"string","view":true}}';
  const onTop = '{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{},"returns":"string"},"view":true}';
  for (const t of [onReturns, onSignature, onTop, descriptor('{"type":"date","valid":true,"view":true,"lens":true}')]) {
    assert.equal(codeOf(() => canonicalize(t, 'function')), 'E_SCHEMA', t);
  }
});

test('no existing hash changes', () => {
  for (const [t, h] of [
    [
      '{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{"base":{"type":"string","valid":false},"date":{"type":"date","valid":true},"quote":{"type":"string","valid":false}},"returns":{"type":"number","unit":{"of":{"arg":"quote"},"per":{"arg":"base"}}}}}',
      '7b58ecb8fd23b644c87951d0bd609790ff547cbb23fed27186c669ce2ce0aa80',
    ],
    [
      '{"code":{"body":"if n < 2 then n else math.example.net/fib(n: n - 1) + math.example.net/fib(n: n - 2)\\n","lang":"formula"},"inputs":["math.example.net/fib"],"signature":{"args":{"n":{"type":"number","unit":"1","valid":false}},"order":["n"],"returns":{"type":"number","unit":"1"}}}',
      '57d53ffeba8da488066cf64fd2d71e870dd661845e11cd2cee006145ab033516',
    ],
    [
      '{"code":{"body":"","lang":"stored"},"inputs":[],"signature":{"args":{"kind":{"default":"main","type":"string","valid":false},"subject":{"type":"string","valid":false}},"order":["subject","kind"],"returns":"string"}}',
      '77575d6379c49481ec759d06fbd200b5642858edf4a1d3ee76593671409beb2a',
    ],
  ]) {
    assert.equal(functionHash(t), h);
    assert.equal(sha(t), h);
  }
});

// ------------------------------------------------------------------------------------------
// 16.1: extent.from
// ------------------------------------------------------------------------------------------

const VALID_FROM = ['class/layer-extent-from', 'class/layer-extent-from-two', 'class/layer-extent-not-inherited'];
const INVALID_FROM = [
  ['invalid/class-layer-extent-from-and-keys', 'E_CLASS_MEMBER'],
  ['invalid/class-layer-extent-from-computed', 'E_CLASS_MEMBER'],
  ['invalid/class-layer-extent-from-further-argument', 'E_CLASS_MEMBER'],
  ['invalid/class-layer-extent-from-unknown', 'E_CLASS_MEMBER'],
  ['invalid/class-layer-extent-from-unsorted', 'E_CANON_SET'],
];
const define = (v, extra = {}) => defineClass(v.input, v.name, { functions: v.env.functions ?? [], classes: v.env.classes ?? [], ...extra });

test('the vectors have no definer', () => {
  for (const id of [...VALID_FROM, ...INVALID_FROM.map(([i]) => i)]) assert.equal(Object.prototype.hasOwnProperty.call(fixture(id).env, 'definer'), false, id);
});

test('valid vectors define to the flattened descriptor and hash (no definer: no owner check)', () => {
  for (const id of VALID_FROM) {
    const v = fixture(id);
    const r = define(v);
    assert.equal(r.flattened, v.flattened, id);
    assert.equal(r.classHash, v.class_hash, id);
    assert.equal(classHash(v.flattened), v.class_hash, id);
  }
});

test('a definer gives the same class; one of another namespace is still E_CLASS_OWNER', () => {
  for (const id of VALID_FROM) {
    const v = fixture(id);
    const r = define(v, { definer: 'books.example.org' });
    assert.deepEqual([r.flattened, r.classHash], [v.flattened, v.class_hash], id);
  }
  assert.equal(codeOf(() => define(fixture('class/layer-extent-from'), { definer: 'other.example.org' })), 'E_CLASS_OWNER');
});

test('invalid vectors give their codes', () => {
  for (const [id, code] of INVALID_FROM) {
    const v = fixture(id);
    assert.equal(v.error, code, id);
    assert.equal(codeOf(() => define(v)), code, id);
  }
});

test('from is in the hash, and a class without it keeps its hash', () => {
  const v = fixture('class/layer-extent-from');
  const written = JSON.parse(v.input);
  const without = clone(written);
  delete without.extent;
  const a = defineClass(written, v.name, { functions: v.env.functions, classes: v.env.classes });
  const b = defineClass(without, v.name, { functions: v.env.functions, classes: v.env.classes });
  assert.notEqual(a.classHash, b.classHash);
  assert.equal('extent' in JSON.parse(b.flattened), false);
});

test("from is the class's own: a subclass does not inherit it", () => {
  const v = fixture('class/layer-extent-not-inherited');
  const parent = v.env.classes.find((c) => 'extent' in c);
  assert.equal(JSON.parse(v.input).parent, classHash(parent));
  assert.equal('extent' in JSON.parse(v.input), false);
  assert.equal('extent' in JSON.parse(v.flattened), false);
});

test('from must be a non-empty array of names', () => {
  const v = fixture('class/layer-extent-from');
  for (const bad of [[], 'net', [1], ['net', 'net'], [''], null]) {
    const written = JSON.parse(v.input);
    written.extent = { from: bad };
    const c = codeOf(() => defineClass(written, v.name, { functions: v.env.functions, classes: v.env.classes }));
    assert.notEqual(c, 'OK', JSON.stringify(bad));
    assert.match(c, /^E_/, JSON.stringify(bad));
  }
});

// ------------------------------------------------------------------------------------------
// 16.3: super_ names
// ------------------------------------------------------------------------------------------

const SUB = fixture('subclass/layer-super-three-levels').env;
const P = SUB.classes['books.example.org/p'];
const S = SUB.classes['books.example.org/s'];
const FUNCTIONS = Object.values(SUB.functions);
const STEWARD = { namespace: 'books.example.org', process: 'https://books.example.org/classes/change' };
const B_HASH = P.methods.b;
const written = (methods, parent) => ({
  keys: parent ? {} : { x: { key_normalisation: 'none', type: 'string' } },
  methods,
  order: parent ? [] : ['x'],
  steward: STEWARD,
  ...(parent ? { parent } : {}),
});

test('the fixture classes are what they say', () => {
  assert.ok('super_a' in S.methods);
  assert.equal('super_a' in P.methods, false);
  assert.equal(S.parent, classHash(P));
});

test('a super name as written is E_CLASS_MEMBER, with and without a parent', () => {
  const phash = classHash(P);
  for (const [d, classes] of [
    [written({ b: B_HASH, super_x: B_HASH }), []],
    [written({ super_a: B_HASH }, phash), [P]],
  ]) {
    assert.equal(codeOf(() => defineClass(d, 'books.example.org/s2', { functions: FUNCTIONS, classes })), 'E_CLASS_MEMBER', Object.keys(d.methods).join());
  }
});

test('the vector of kind subclass, as a class case', () => {
  const v = fixture('invalid/subclass-layer-reserved-name');
  assert.deepEqual([v.kind, v.error], ['subclass', 'E_CLASS_MEMBER']);
  const parent = v.env.classes['books.example.org/p'];
  assert.equal(JSON.parse(v.input).parent, classHash(parent));
  const d = written({ super_a: B_HASH }, JSON.parse(v.input).parent);
  assert.equal(codeOf(() => defineClass(d, v.name, { functions: Object.values(v.env.functions), classes: [parent] })), 'E_CLASS_MEMBER');
});

test('names that only contain the prefix are not reserved', () => {
  for (const name of ['supers', 'my_super_a', 'super']) {
    const r = defineClass(written({ [name]: B_HASH }), 'books.example.org/p4', { functions: FUNCTIONS, classes: [] });
    assert.ok(name in JSON.parse(r.flattened).methods, name);
  }
});

test('a generated name is allowed and kept in the class; a name not in generated is still refused', () => {
  const phash = classHash(P);
  const d = written({ b: B_HASH, super_a: B_HASH }, phash);
  const r = defineClass(d, 'books.example.org/s3', { functions: FUNCTIONS, classes: [P], generated: ['super_a'] });
  assert.equal(JSON.parse(r.flattened).methods.super_a, B_HASH);
  const d2 = written({ super_zz: B_HASH, super_a: B_HASH }, phash);
  assert.equal(codeOf(() => defineClass(d2, 'books.example.org/s4', { functions: FUNCTIONS, classes: [P], generated: ['super_a'] })), 'E_CLASS_MEMBER');
  assert.equal(codeOf(() => defineClass(d2, 'books.example.org/s4', { functions: FUNCTIONS, classes: [P], generated: [] })), 'E_CLASS_MEMBER');
});

test("a subclass does not inherit the parent's super methods", () => {
  const r = defineClass(written({}, classHash(S)), 'books.example.org/t', { functions: FUNCTIONS, classes: [P, S] });
  const flat = JSON.parse(r.flattened);
  assert.deepEqual(Object.keys(flat.methods).sort(), Object.keys(S.methods).filter((m) => !m.startsWith('super_')).sort());
  for (const [m, h] of Object.entries(flat.methods)) assert.equal(h, S.methods[m], m);
});

test('flattening leaves super methods out over three levels', () => {
  const t = clone(S);
  t.methods = { ...S.methods, super_super_a: B_HASH };
  t.parent = classHash(P);
  const r = defineClass(written({}, classHash(t)), 'books.example.org/u', { functions: FUNCTIONS, classes: [P, t] });
  assert.deepEqual(Object.keys(JSON.parse(r.flattened).methods).filter((m) => m.startsWith('super_')), []);
});

test('other methods are inherited, and overrides are checked as before', () => {
  const r = defineClass(written({}, classHash(P)), 'books.example.org/s5', { functions: FUNCTIONS, classes: [P] });
  assert.deepEqual(JSON.parse(r.flattened).methods, P.methods);
});

// ------------------------------------------------------------------------------------------
// 5.6: omitted, and E_FORMULA_UNBOUNDED at the slice endpoint
// ------------------------------------------------------------------------------------------

const PAGE = fixture('envelope/slice-page');
const LAST = fixture('envelope/slice-last-page');
const NEXT = JSON.parse(PAGE.input).next;
const pageCheck = (body, v = PAGE, status = 200) => checkSlicePage(status, typeof body === 'string' ? body : JSON.stringify(body), receiptKeys(lib, v), v.request);
const withMember = (o, members) => ({ ...clone(o), ...members });

test('the unmarked pages are unchanged', () => {
  for (const v of [PAGE, LAST]) {
    const r = pageCheck(JSON.parse(v.input), v);
    assert.deepEqual([r.ok, r.outcome], [true, 'ok'], v.id);
  }
});

test('a page with omitted is accepted', () => {
  for (const o of [
    { count: 2, reasons: { E_FORMULA_ABSENT: 1, E_FORMULA_DIV_ZERO: 1 } },
    { count: 3, reasons: { E_FORMULA_ABSENT: 1, not_covered: 2 } }, // an outcome of 5.5 as a reason
    { count: 1, reasons: { E_FORMULA_ABSENT: 1 } },
  ]) {
    const r = pageCheck(withMember(JSON.parse(PAGE.input), { omitted: o }));
    assert.deepEqual([r.ok, r.code, r.outcome], [true, 'OK', 'ok'], JSON.stringify(o));
    assert.equal(r.page.members.length, 2);
    assert.equal(r.page.next, NEXT);
  }
});

test('a last page with omitted, and a page with no member and a next, are accepted', () => {
  assert.equal(pageCheck(withMember(JSON.parse(LAST.input), { omitted: { count: 4, reasons: { E_FORMULA_ABSENT: 4 } } }), LAST).ok, true);
  const r = pageCheck(withMember(JSON.parse(PAGE.input), { members: [], omitted: { count: 4, reasons: { E_FORMULA_ABSENT: 4 } } }));
  assert.deepEqual([r.ok, r.page.members.length, r.page.next], [true, 0, NEXT]);
});

test('every malformed omitted is E_ENVELOPE', () => {
  const raw = {
    'count 0': '{"count":0,"reasons":{"E_FORMULA_ABSENT":0}}',
    'count 0, no reasons': '{"count":0,"reasons":{}}',
    'count a string': '{"count":"2","reasons":{"E_FORMULA_ABSENT":2}}',
    'count not an integer': '{"count":1.5,"reasons":{"E_FORMULA_ABSENT":1}}',
    'count negative': '{"count":-1,"reasons":{"E_FORMULA_ABSENT":1}}',
    'reasons empty': '{"count":2,"reasons":{}}',
    'reasons missing': '{"count":2}',
    'count missing': '{"reasons":{"E_FORMULA_ABSENT":2}}',
    'reasons add up to less': '{"count":2,"reasons":{"E_FORMULA_ABSENT":1}}',
    'reasons add up to more': '{"count":2,"reasons":{"E_FORMULA_ABSENT":3}}',
    'a reason of 0': '{"count":2,"reasons":{"E_FORMULA_ABSENT":2,"E_FORMULA_DIV_ZERO":0}}',
    'a reason a string': '{"count":2,"reasons":{"E_FORMULA_ABSENT":"2"}}',
    'a reason not an integer': '{"count":2,"reasons":{"E_FORMULA_ABSENT":2.0}}',
    'reasons an array': '{"count":2,"reasons":[2]}',
    'another member': '{"count":2,"reasons":{"E_FORMULA_ABSENT":2},"total":12}',
    'a reason that is no code or outcome': '{"count":1,"reasons":{"E_NO_SUCH_CODE":1}}',
    'a reason that is a lowercase word': '{"count":1,"reasons":{"absent":1}}',
    'a reason that is an outcome with a receipt': '{"count":1,"reasons":{"ok":1}}',
    'omitted a number': '2',
    'omitted null': 'null',
    'omitted an array': '[2]',
    'omitted a string': '"two"',
  };
  const base = JSON.stringify(withMember(JSON.parse(PAGE.input), { omitted: '@@RAW@@' }));
  assert.ok(base.includes('"@@RAW@@"'));
  for (const [why, t] of Object.entries(raw)) {
    const r = pageCheck(base.replace('"@@RAW@@"', t));
    assert.deepEqual([r.ok, r.code], [false, 'E_ENVELOPE'], why);
  }
});

test('omitted beside another unknown member is still refused; omitted on a cell answer is E_ENVELOPE', () => {
  const o = { count: 1, reasons: { E_FORMULA_ABSENT: 1 } };
  assert.equal(pageCheck(withMember(JSON.parse(PAGE.input), { omitted: o, total: 12 })).code, 'E_ENVELOPE');
  const member = JSON.parse(PAGE.input).members[0];
  const request = { cell_id: lib.cellHash(member.receipt.cell), asof: PAGE.request.asof };
  assert.equal(checkEnvelope(200, JSON.stringify(member), receiptKeys(lib, PAGE), request).ok, true);
  const r = checkEnvelope(200, JSON.stringify(withMember(member, { omitted: o })), receiptKeys(lib, PAGE), request);
  assert.deepEqual([r.ok, r.code], [false, 'E_ENVELOPE']);
});

const unbounded = (body, status = 400, request = PAGE.request) => checkSlicePage(status, typeof body === 'string' ? body : JSON.stringify(body), receiptKeys(lib, PAGE), request);
const U = { outcome: 'bad_request', error: 'E_FORMULA_UNBOUNDED' };

test('bad_request E_FORMULA_UNBOUNDED at the slice endpoint, with or without a detail', () => {
  for (const body of [U, { ...U, detail: 'the argument line declares no extent' }]) {
    const r = unbounded(body);
    assert.deepEqual([r.ok, r.code, r.outcome, r.error], [true, 'OK', 'bad_request', 'E_FORMULA_UNBOUNDED']);
    assert.equal(r.receiptHash, null);
  }
});

test('the detail is at most 1024 bytes, a string of 3.5', () => {
  assert.equal(unbounded({ ...U, detail: 'x'.repeat(1024) }).ok, true);
  for (const detail of ['x'.repeat(1025), 'é'.repeat(513), 1, null, 'a\nb']) assert.equal(unbounded({ ...U, detail }).code, 'E_ENVELOPE', JSON.stringify(detail).slice(0, 20));
});

test('an extra member is refused, and the status is 400', () => {
  for (const extra of [{ reason: 'x' }, { mesh: 'https://x' }, { fault: 'E_FORMULA_ABSENT' }]) assert.equal(unbounded({ ...U, ...extra }).code, 'E_ENVELOPE', JSON.stringify(extra));
  for (const status of [200, 404, 500]) assert.equal(unbounded(U, status).ok, false, String(status));
});

test('E_FORMULA_UNBOUNDED anywhere but the slice endpoint is E_ENVELOPE', () => {
  const cellRequest = { cell_id: 'a'.repeat(64), asof: PAGE.request.asof };
  assert.equal(checkEnvelope(400, JSON.stringify(U), [], cellRequest).code, 'E_ENVELOPE');
  for (const other of [{ outcome: 'error', error: 'E_FORMULA_UNBOUNDED' }, { outcome: 'not_covered', error: 'E_FORMULA_UNBOUNDED' }, { ...U, fault: 'E_FORMULA_ABSENT' }]) {
    for (const status of [400, 404, 500]) {
      assert.equal(unbounded(other, status).ok, false, `${other.outcome} ${status}`);
      assert.equal(checkEnvelope(status, JSON.stringify(other), [], cellRequest).ok, false, `${other.outcome} ${status} (cell)`);
    }
  }
  const page = JSON.parse(PAGE.input);
  page.members = [{ ...U }];
  assert.equal(pageCheck(page).ok, false);
});

test('the other bad_request codes of the slice endpoint are as before', () => {
  assert.equal(unbounded({ outcome: 'bad_request', error: 'E_SLICE_AT_CELL' }).error, 'E_SLICE_AT_CELL');
});

// ------------------------------------------------------------------------------------------
// 11: the runner
// ------------------------------------------------------------------------------------------

const run = runnerModule.makeRunner(lib, (b) => sha(b));

test('the kind subclass is skipped with a reason', async () => {
  const { SKIPPED_KINDS, SKIP_REASONS } = runnerModule;
  assert.ok(SKIPPED_KINDS.includes('subclass'));
  assert.ok(typeof SKIP_REASONS.subclass === 'string' && SKIP_REASONS.subclass.trim().length > 0);
  for (const id of ['subclass/layer-super-three-levels', 'subclass/layer-final-opens-both', 'invalid/subclass-layer-reserved-name']) {
    const v = fixture(id);
    assert.deepEqual(await run(v), { id: v.id, error: null, skipped: 'subclass' }, id);
    assert.deepEqual(runnerModule.compare(v, { id: v.id, error: null, skipped: 'subclass' }), [], id);
  }
});

test('a class vector with no definer runs', async () => {
  for (const id of VALID_FROM) {
    const v = fixture(id);
    assert.deepEqual(await run(v), { id: v.id, error: null, flattened: v.flattened, class_hash: v.class_hash }, id);
  }
  for (const [id, code] of INVALID_FROM) assert.deepEqual(await run(fixture(id)), { id, error: code }, id);
});

// ------------------------------------------------------------------------------------------
// 16.8: members of a class answer that no describe answer defines
// ------------------------------------------------------------------------------------------

test('linked_from and rebuilt_from in a class answer are ignored', () => {
  const v = fixture('describe/class-publisher');
  const check = (a) => codeOf(() => checkDescribe(JSON.stringify(a), v.classes ?? {}, v.functions));
  assert.equal(check(JSON.parse(v.input)), 'OK');
  assert.equal(check({ ...JSON.parse(v.input), linked_from: { 'books.example.org/invoice': ['customer'] } }), 'OK');
  assert.equal(check({ ...JSON.parse(v.input), rebuilt_from: { super_a: 'books.example.org/p/a' } }), 'OK');
  assert.equal(check({ ...JSON.parse(v.input), rebuilt_from: {}, linked_from: [] }), 'OK');
});

// ------------------------------------------------------------------------------------------
// 10.1 step 7.4: the value's type
// ------------------------------------------------------------------------------------------

const SN = fixture('receipt/stored-number');
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const resign = (receipt) => {
  const r = Object.fromEntries(Object.entries(receipt).filter(([k]) => k !== 'sig'));
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(SN.keypair.seed, 'hex')]), format: 'der', type: 'pkcs8' });
  return { ...r, sig: sign(null, Buffer.from(lib.canonicalize(r, 'jcs')), key).toString('hex') };
};

test('the released vector is E_RETURN_TYPE', () => {
  const v = fixture('invalid/receipt-return-type');
  const r = verify(v.input, receiptKeys(lib, v), recomputeOf(v), null);
  assert.deepEqual([r.ok, r.code], [false, 'E_RETURN_TYPE']);
});

test('a signed value of the wrong type is refused at step 7.4; the unedited receipt recomputes', () => {
  assert.equal(resign(JSON.parse(SN.input)).sig, JSON.parse(SN.input).sig, 'the helper reproduces the vector signature');
  const rc = recomputeOf(SN);
  const ok = verify(SN.input, receiptKeys(lib, SN), rc, null);
  assert.deepEqual([ok.ok, ok.level], [true, 'recomputed']);
  for (const [type, value] of [['string', '1.0892'], ['string', 'x'], ['boolean', true], ['date', '2024-03-15']]) {
    const r = { ...JSON.parse(SN.input), type, value };
    const res = verify(JSON.stringify(resign(r)), receiptKeys(lib, SN), rc, null);
    assert.equal(res.ok, false, type);
    assert.ok(['E_RETURN_TYPE', 'E_SCHEMA', 'E_CANON_NUMBER', 'E_CANON_DATE'].includes(res.code), `${type}: ${res.code}`);
  }
  const r = { ...JSON.parse(SN.input), type: 'string', value: '1.0892' };
  assert.equal(verify(JSON.stringify(resign(r)), receiptKeys(lib, SN), rc, null).code, 'E_RETURN_TYPE');
});

const classTyped = (classes, value, valueType = 'string') => {
  const desc = clone(SN.recompute.descriptor);
  desc.signature.returns = { type: 'string', classes };
  const r = JSON.parse(SN.input);
  r.cell.fn_hash = functionHash(desc);
  r.type = valueType;
  r.value = value;
  const rc = { descriptor: JSON.stringify(desc), inputs: {}, value: { type: valueType, value } };
  return verify(JSON.stringify(resign(r)), receiptKeys(lib, SN), rc, null);
};

test('a value of the wrong type for a class-typed function is E_RETURN_TYPE', () => {
  const res = classTyped(['books.example.org/invoice'], '1.0892', 'number');
  assert.deepEqual([res.ok, res.code], [false, 'E_RETURN_TYPE']);
});

test('a key of a class the function names recomputes', () => {
  const res = classTyped(['books.example.org/invoice'], 'books.example.org/invoice(no:"A1")');
  assert.deepEqual([res.ok, res.level], [true, 'recomputed']);
});

test("a key of another class is the mesh's to refuse, not step 7.4's (READING TO CONFIRM)", () => {
  // The coordinator's list says: refused at step 7.4. Step 7.4 compares `type` only (SPEC 10.1); that the value is the
  // key of one of the declared classes is a duty of the mesh that records the value (8.1: E_KEY_ENCODING), "that the
  // object exists is not checked". So a verifier recomputes this receipt.
  const res = classTyped(['books.example.org/invoice'], 'books.example.org/credit_note(no:"A1")');
  assert.deepEqual([res.ok, res.level], [true, 'recomputed']);
});

// ------------------------------------------------------------------------------------------
// Receipts of figures worked out by a subclass's method with super in it (16.3): step 7 of 10.1 compares the
// evaluator's figure and checks the inputs' receipts; the verifier evaluates no formula.
// ------------------------------------------------------------------------------------------

const superVerify = (id) => {
  const v = fixture(id);
  return [v, verify(v.input, receiptKeys(lib, v), recomputeOf(v), null)];
};

test("S/balance of day 5 (250, a method with super) is recomputed; so is the parent's text as S sees it (240)", () => {
  const [a, ra] = superVerify('receipt/layer-super-computed');
  assert.deepEqual([ra.ok, ra.code, ra.level], [true, 'OK', 'recomputed']);
  assert.equal(JSON.parse(a.input).value, '250');
  assert.equal(JSON.parse(a.input).inputs.length, 1); // S/super_balance, by its receipt
  assert.equal(ra.hash, a.sha256);
  const [b, rb] = superVerify('receipt/layer-super-copy-computed');
  assert.deepEqual([rb.ok, rb.code, rb.level], [true, 'OK', 'recomputed']);
  assert.equal(JSON.parse(b.input).value, '240');
  assert.equal(JSON.parse(b.input).cell.fn, 'super_balance');
  assert.deepEqual(JSON.parse(a.input).inputs, [lib.receiptHash(b.input)]);
});

test('the value signed again with 260 is refused at recomputation, and verifies as signed without it', () => {
  const [v, r] = superVerify('invalid/receipt-layer-super-value-mismatch');
  assert.equal(v.error, 'E_VALUE_MISMATCH');
  assert.deepEqual([r.ok, r.code], [false, 'E_VALUE_MISMATCH']);
  const plain = verify(v.input, receiptKeys(lib, v), null, null);
  assert.deepEqual([plain.ok, plain.level], [true, 'signed']);
});

test('the runner gives the super vectors their expected outputs', async () => {
  for (const id of ['receipt/layer-super-computed', 'receipt/layer-super-copy-computed', 'invalid/receipt-layer-super-value-mismatch']) {
    const v = fixture(id);
    assert.deepEqual(runnerModule.compare(v, await run(v)), [], id);
  }
});
