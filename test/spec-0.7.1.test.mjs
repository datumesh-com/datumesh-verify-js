// What spec-0.7.1 (datumesh-spec branch spec-0.7.1 at 0edfd28, not yet released) changes for a verifier library,
// through the public API:
//   - 10.2 appends three codes, in this order: E_LISTED_ELSEWHERE, E_FILES_DOC, E_KEY_NOT_HELD;
//   - 5.5 (S1, D126): a not_covered envelope may carry `error` E_LISTED_ELSEWHERE with `mesh` and `name`, both
//     required, allowed with that code only; `mesh` is exactly the origin of `name`'s host, https://<host>, or for
//     an unrooted host (2.5) a loopback origin (9.6). A verifier treats it as E_NAME_UNBOUND: a well-formed
//     not_covered. No error envelope carries E_LISTED_ELSEWHERE or E_KEY_NOT_HELD (5.5); E_FILES_DOC is not among
//     the codes 5.5 refuses there, so an error envelope may carry it, as it may E_MESH_DOC;
//   - 16.8 and 9.6 (S2, D127): a function answer or a find result of a listed name carries `listed` (true), `mesh`,
//     `publisher` and `last_seen` (a date), together; `mesh` and `last_seen` are absent otherwise; a class answer is
//     never listed. A member of a class answer, a function answer or a find result that no describe answer or find
//     result defines is ignored; one defined for another kind is still refused; object and catalogue answers and
//     the objects inside any answer keep their exact members;
//   - the kinds of a host of plain files and key-not-held are not this library's: the runner skips them with a
//     reason (SKIP_REASONS), and every receipt in the new vectors still verifies by section 10 here.
// The vectors run in test/conformance.test.mjs and test/envelope.test.mjs; these tests exercise the same rules with
// edited copies of the vectors' bodies, so a library that only passes the vectors by shape still fails. Every
// expected code was checked against the reference tool (tools/canon.py, tools/files.py at 0edfd28) as a black box.
//
// TEST-FIRST COMMIT: these tests fail until the library supports spec-0.7.1.
//
// API assumed (as for the earlier rounds): checkEnvelope / checkSlicePage / checkBatch return results with ok,
// code, outcome, error, trust, receiptHash and fault; checkDescribe and checkFindResult throw DatumeshError for an
// invalid answer and return normally for a valid one; tools/vector-runner.mjs exports SKIPPED_KINDS, FILES_KINDS and
// SKIP_REASONS (kind -> reason).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as lib from '../dist/esm/index.js';
import * as runnerModule from '../tools/vector-runner.mjs';
import { receiptKeys } from '../tools/vector-runner.mjs';
import { loadVectors, vector } from './helpers.mjs';

const { ERROR_CODES, DatumeshError, checkEnvelope, checkSlicePage, checkBatch, checkDescribe, checkFindResult, verify, receiptHash, FAULTS } = lib;
const clone = (x) => JSON.parse(JSON.stringify(x));
const without = (o, ...names) => Object.fromEntries(Object.entries(clone(o)).filter(([k]) => !names.includes(k)));
const codeOf = (f) => {
  try {
    f();
    return 'OK';
  } catch (e) {
    if (e instanceof DatumeshError || e?.name === 'DatumeshError') return e.code;
    throw e;
  }
};

const NEW_CODES = ['E_LISTED_ELSEWHERE', 'E_FILES_DOC', 'E_KEY_NOT_HELD'];
const FORMULA = ['formula', 'formula-eval', 'excel', 'decimal', 'call'];
const FILES = ['files', 'files-bindings', 'files-versions', 'files-members', 'catalog', 'asof-pick'];
const CONVENIENCE = ['key-not-held'];
const CLASS_LAYER = ['subclass']; // the class layer: an example of the kind needs define, which a verifier does not have

// ------------------------------------------------------------------------------------------
// 10.2: the three codes
// ------------------------------------------------------------------------------------------

test('10.2: E_LISTED_ELSEWHERE, E_FILES_DOC and E_KEY_NOT_HELD follow the whatif codes, last, in that order', () => {
  assert.deepEqual(ERROR_CODES.slice(-3), NEW_CODES);
  assert.deepEqual(ERROR_CODES.slice(-5, -3), ['E_WHATIF_UNSUPPORTED', 'E_WHATIF_NO_SOLUTION']);
  assert.equal(ERROR_CODES.length, 71); // spec-0.7.3: three more, after E_CANON_DATE (10.2)
  for (const c of NEW_CODES) assert.equal(FAULTS.includes(c), false, c);
});

// ------------------------------------------------------------------------------------------
// 5.5: E_LISTED_ELSEWHERE, with mesh and name
// ------------------------------------------------------------------------------------------

const LE = vector('envelope/not-covered-listed-elsewhere');
const LEBODY = JSON.parse(LE.input); // name source.example.org/bank_rate, mesh https://source.example.org
const LEKEYS = receiptKeys(lib, LE);
const LEREQ = LE.request;
const UNROOTED = JSON.parse(vector('envelope/not-covered-listed-elsewhere-unrooted').input); // source.local.invalid
const env = (body, status = 404, request = LEREQ) => checkEnvelope(status, JSON.stringify(body), LEKEYS, request);
const okEnv = (body, status = 404, request = LEREQ) => {
  const r = env(body, status, request);
  assert.deepEqual([r.ok, r.code], [true, 'OK'], `${JSON.stringify(body)} ${status}: ${r.code} ${r.detail}`);
  return r;
};
const refused = (body, status = 404, request = LEREQ) => {
  const r = env(body, status, request);
  assert.deepEqual([r.ok, r.code], [false, 'E_ENVELOPE'], `${JSON.stringify(body)} ${status}`);
};

test('E_LISTED_ELSEWHERE: a well-formed not_covered, with no trust and no receipt', () => {
  const r = okEnv(LEBODY);
  assert.deepEqual([r.outcome, r.error, r.trust, r.receiptHash, r.fault], ['not_covered', 'E_LISTED_ELSEWHERE', null, null, null]);
});

test('E_LISTED_ELSEWHERE: the result gives mesh and name as members, like error (null on every other result)', () => {
  const r = okEnv(LEBODY);
  assert.deepEqual([r.mesh, r.name], [LEBODY.mesh, LEBODY.name]);
  assert.ok(Object.keys(r).includes('mesh') && Object.keys(r).includes('name'));
  assert.deepEqual(JSON.parse(JSON.stringify(r)).mesh, LEBODY.mesh); // a client that logs or forwards the result keeps where to read the name
  const u = okEnv(UNROOTED);
  assert.deepEqual([u.mesh, u.name], [UNROOTED.mesh, UNROOTED.name]);
  const unbound = okEnv({ outcome: 'not_covered', error: 'E_NAME_UNBOUND' });
  assert.deepEqual([unbound.mesh, unbound.name], [null, null]);
  const bad = env(without(LEBODY, 'mesh'));
  assert.deepEqual([bad.ok, bad.mesh, bad.name], [false, null, null]);
  const page = checkSlicePage(404, vector('envelope/slice-listed-elsewhere').input, LEKEYS, vector('envelope/slice-listed-elsewhere').request);
  assert.deepEqual([page.mesh, page.name], [LEBODY.mesh, LEBODY.name]);
});

test('E_LISTED_ELSEWHERE is answered as E_NAME_UNBOUND is (S1: never a verification result)', () => {
  const listed = okEnv(LEBODY);
  const unbound = okEnv({ outcome: 'not_covered', error: 'E_NAME_UNBOUND' });
  for (const k of ['ok', 'code', 'kind', 'outcome', 'trust', 'receiptHash', 'fault', 'fnHash', 'path', 'pending', 'scenario']) assert.deepEqual(listed[k], unbound[k], k);
});

test('E_LISTED_ELSEWHERE: HTTP 404 only', () => {
  for (const s of [200, 400, 403, 500, 502]) refused(LEBODY, s);
});

test('E_LISTED_ELSEWHERE: mesh and name are both required', () => {
  for (const names of [['mesh'], ['name'], ['mesh', 'name']]) refused(without(LEBODY, ...names));
});

test('mesh and name: with E_LISTED_ELSEWHERE only', () => {
  const extra = { mesh: LEBODY.mesh, name: LEBODY.name };
  for (const [base, status] of [
    [{ outcome: 'not_covered', error: 'E_NAME_UNBOUND' }, 404],
    [{ outcome: 'not_covered', error: 'E_NAMESPACE_SUSPENDED' }, 404],
    [{ outcome: 'not_covered' }, 404],
    [{ outcome: 'not_covered', fault: 'E_FORMULA_DIV_ZERO' }, 404],
    [{ outcome: 'error', error: 'E_EVAL_UNAVAILABLE' }, 500],
    [{ outcome: 'bad_request', error: 'E_PARSE_URI' }, 400],
    [{ outcome: 'unlicensed' }, 403],
    [{ outcome: 'rate_limited', retry_after_seconds: 5 }, 429],
  ]) {
    okEnv(base, status); // the base is valid
    refused({ ...base, ...extra }, status);
  }
  for (const m of ['mesh', 'name']) refused({ outcome: 'not_covered', error: 'E_NAME_UNBOUND', [m]: LEBODY[m] });
});

test('E_LISTED_ELSEWHERE is never an error or bad_request code', () => {
  for (const [outcome, status] of [['error', 500], ['error', 502], ['bad_request', 400]]) {
    refused({ ...LEBODY, outcome }, status);
    refused({ outcome, error: 'E_LISTED_ELSEWHERE' }, status);
  }
});

test('E_LISTED_ELSEWHERE: not with fault, nor with a receipt', () => {
  refused({ ...LEBODY, fault: 'E_FORMULA_DIV_ZERO' });
  refused(JSON.parse(vector('invalid/envelope-listed-elsewhere-with-receipt').input));
});

test('mesh is exactly the origin of the name\'s host, https://<host>', () => {
  for (const mesh of ['https://other.example.org', 'https://source.example.org/', 'https://source.example.org:443', 'https://source.example.org/bank_rate', 'http://source.example.org', 'HTTPS://source.example.org', 'https://SOURCE.example.org', 'https://example.org', 'https://www.source.example.org', 'http://127.0.0.1:8081', 'http://localhost', 'source.example.org', '', 5, null, ['x']]) refused({ ...LEBODY, mesh });
});

test('the name\'s host is its first segment, never a later DNS segment (2.3)', () => {
  const name = 'source.example.org/relay/ecb.europa.eu/fx_reference';
  okEnv({ ...LEBODY, name });
  refused({ ...LEBODY, name, mesh: 'https://ecb.europa.eu' });
});

test('mesh follows the name', () => {
  okEnv({ ...LEBODY, name: 'other.example.net/bank_rate', mesh: 'https://other.example.net' });
  refused({ ...LEBODY, name: 'other.example.net/bank_rate' });
});

test('an unrooted host\'s mesh may be a loopback origin (9.6)', () => {
  okEnv(UNROOTED);
  for (const mesh of ['https://source.local.invalid', 'http://127.0.0.1', 'http://127.0.0.1:8081', 'http://[::1]', 'http://[::1]:9', 'http://localhost', 'http://localhost:65535', 'http://localhost:1']) okEnv({ ...UNROOTED, mesh });
  for (const mesh of ['http://127.0.0.1:0', 'http://127.0.0.1:08081', 'http://127.0.0.1:65536', 'http://LOCALHOST', 'http://127.0.0.2', 'http://127.0.0.1:8081/', 'https://localhost', 'https://127.0.0.1', 'http://source.local.invalid', 'https://other.local.invalid', 'http://[0:0:0:0:0:0:0:1]']) refused({ ...UNROOTED, mesh });
});

test('name is a full function name', () => {
  for (const name of ['source.example.org', 'Bank Rate', 'source.example.org/Bank_Rate', 'source.example.org/', '/bank_rate', '', 7, null, { fn: 'bank_rate' }]) refused({ ...LEBODY, name });
});

test('E_LISTED_ELSEWHERE: the pin echo as for any not_covered', () => {
  const v = vector('envelope/not-covered-listed-elsewhere-pinned');
  const body = JSON.parse(v.input);
  okEnv(body, 404, v.request);
  refused(without(body, 'fn_hash'), 404, v.request);
  refused({ ...body, fn_hash: '0'.repeat(64) }, 404, v.request);
});

test('E_LISTED_ELSEWHERE at the slice endpoint', () => {
  const v = vector('envelope/slice-listed-elsewhere');
  const r = checkSlicePage(404, v.input, LEKEYS, v.request);
  assert.deepEqual([r.ok, r.code, r.outcome, r.error, r.page], [true, 'OK', 'not_covered', 'E_LISTED_ELSEWHERE', null]);
  const bad = checkSlicePage(404, JSON.stringify(without(JSON.parse(v.input), 'mesh')), LEKEYS, v.request);
  assert.deepEqual([bad.ok, bad.code], [false, 'E_ENVELOPE']);
});

test('E_LISTED_ELSEWHERE in a batch item', () => {
  const items = [{ status: 404, envelope: LEBODY }, { status: 404, envelope: without(LEBODY, 'mesh') }];
  const r = checkBatch(200, JSON.stringify(items), LEKEYS, [LEREQ, LEREQ]);
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(r.items.map((i) => [i.ok, i.code, i.outcome]), [[true, 'OK', 'not_covered'], [false, 'E_ENVELOPE', null]]);
});

// ------------------------------------------------------------------------------------------
// 5.5 and 5.6: E_KEY_NOT_HELD in no protocol envelope; E_FILES_DOC may be an error envelope's code
// ------------------------------------------------------------------------------------------

test('E_KEY_NOT_HELD is carried by no protocol envelope (5.6)', () => {
  for (const [body, status] of [[{ outcome: 'not_covered', error: 'E_KEY_NOT_HELD' }, 404], [{ outcome: 'error', error: 'E_KEY_NOT_HELD' }, 500], [{ outcome: 'bad_request', error: 'E_KEY_NOT_HELD' }, 400], [JSON.parse(vector('key-not-held/body').input), 404]]) assert.equal(env(body, status).code, 'E_ENVELOPE', JSON.stringify(body));
});

test('E_FILES_DOC is a code an error envelope may carry (5.5 refuses it nowhere), and no other outcome\'s', () => {
  for (const s of [500, 502, 503]) {
    const r = env({ outcome: 'error', error: 'E_FILES_DOC' }, s);
    assert.deepEqual([r.ok, r.code, r.outcome, r.error], [true, 'OK', 'error', 'E_FILES_DOC'], String(s));
  }
  assert.equal(env({ outcome: 'not_covered', error: 'E_FILES_DOC' }, 404).code, 'E_ENVELOPE');
  assert.equal(env({ outcome: 'bad_request', error: 'E_FILES_DOC' }, 400).code, 'E_ENVELOPE');
});

test('an empty slice still answers a key the mesh does not hold (the JSON /slice is unchanged)', () => {
  const v = vector('envelope/slice-empty-for-key-not-held');
  const r = checkSlicePage(v.status, v.input, receiptKeys(lib, v), v.request);
  assert.deepEqual([r.ok, r.outcome, r.page.members.length], [true, 'ok', 0]);
});

// ------------------------------------------------------------------------------------------
// 16.8: listed function answers
// ------------------------------------------------------------------------------------------

const FL = vector('describe/function-listed');
const FLANSWER = JSON.parse(FL.input);
const FLFNS = FL.functions;
const LISTED = ['listed', 'mesh', 'last_seen'];
const NONE = Symbol('no functions held');
const describe = (a, classes = {}, functions = FLFNS) => codeOf(() => checkDescribe(JSON.stringify(a), classes, functions === NONE ? undefined : functions));

test('a listed function answer passes, with or without the held descriptor; the same name held passes too', () => {
  assert.equal(describe(FLANSWER), 'OK');
  assert.equal(checkDescribe(JSON.stringify(FLANSWER), {}, FLFNS).kind, 'function');
  assert.equal(describe(FLANSWER, {}, NONE), 'OK');
  assert.equal(describe(without(FLANSWER, ...LISTED)), 'OK');
});

test('listed is true when present', () => {
  for (const listed of [false, 'true', 1, null, [], {}]) assert.equal(describe({ ...FLANSWER, listed }), 'E_DESCRIBE', JSON.stringify(listed));
});

test('listed, mesh, publisher and last_seen go together; mesh and last_seen are absent on a held name', () => {
  for (const m of ['listed', 'mesh', 'publisher', 'last_seen']) assert.equal(describe(without(FLANSWER, m)), 'E_DESCRIBE', m);
  const held = without(FLANSWER, ...LISTED);
  for (const m of ['mesh', 'last_seen']) assert.equal(describe({ ...held, [m]: FLANSWER[m] }), 'E_DESCRIBE', m);
});

test('a listed answer\'s mesh is the origin of the host of fn', () => {
  for (const mesh of ['https://other.example.org', 'https://source.example.org/', 'http://source.example.org', 'https://source.example.org:443', 'http://127.0.0.1:8081', '', 1]) assert.equal(describe({ ...FLANSWER, mesh }), 'E_DESCRIBE', String(mesh));
});

test('a listed name under an unrooted host: https://<host> or a loopback origin', () => {
  const a = { ...FLANSWER, fn: 'source.local.invalid/fx_rate', publisher: 'source.local.invalid' };
  for (const mesh of ['https://source.local.invalid', 'http://127.0.0.1:8081', 'http://localhost']) assert.equal(describe({ ...a, mesh }), 'OK', mesh);
  assert.equal(describe({ ...a, mesh: 'https://source.example.org' }), 'E_DESCRIBE');
});

test('last_seen is a date (3.2)', () => {
  for (const last_seen of ['2026-11-30T12:00:00.000000Z', '2026-02-30', '2026-11-3', '30/11/2026', '', 20261130, null]) assert.equal(describe({ ...FLANSWER, last_seen }), 'E_DESCRIBE', String(last_seen));
});

test('a listed answer\'s publisher is the host of fn, and it is checked against the held descriptor as any', () => {
  assert.equal(describe({ ...FLANSWER, publisher: 'other.example.org' }), 'E_DESCRIBE');
  const args = clone(FLANSWER.args);
  args.quote.type = 'date';
  assert.equal(describe({ ...FLANSWER, args }), 'E_DESCRIBE');
  assert.equal(describe(without(FLANSWER, 'fn_hash')), 'E_DESCRIBE');
});

test('a class answer is never listed', () => {
  const v = vector('describe/class');
  const cls = JSON.parse(v.input);
  assert.equal(describe(cls, v.classes, NONE), 'OK');
  for (const extra of [{ listed: true }, { mesh: 'https://rates.example.org' }, { last_seen: '2026-11-30' }, { listed: true, mesh: 'https://rates.example.org', publisher: 'rates.example.org', last_seen: '2026-11-30' }]) assert.equal(describe({ ...cls, ...extra }, v.classes, NONE), 'E_DESCRIBE', JSON.stringify(extra));
});

// ------------------------------------------------------------------------------------------
// 16.8: unknown members
// ------------------------------------------------------------------------------------------

const UNKNOWN = { x_rank: 3, score: '0.93', served_by: { region: 'eu', nested: [1, { a: true }] }, zz: false };

test('unknown members of a function answer are ignored, listed or not', () => {
  for (const base of [FLANSWER, without(FLANSWER, ...LISTED), without(FLANSWER, ...LISTED, 'publisher')]) assert.equal(describe({ ...base, ...UNKNOWN }), 'OK', Object.keys(base).join());
});

test('unknown members of a class answer are ignored', () => {
  for (const id of ['describe/class', 'describe/class-publisher', 'describe/class-facets', 'describe/class-functions']) {
    const v = vector(id);
    assert.equal(codeOf(() => checkDescribe(JSON.stringify({ ...JSON.parse(v.input), ...UNKNOWN }), v.classes, v.functions)), 'OK', id);
  }
});

test('with unknown members set aside, the rest is checked as before', () => {
  assert.equal(describe({ ...FLANSWER, fn_hash: 'ABC', ...UNKNOWN }), 'E_DESCRIBE');
  assert.equal(describe({ ...without(FLANSWER, 'args'), ...UNKNOWN }), 'E_DESCRIBE');
  const v = vector('describe/class');
  assert.equal(describe({ ...JSON.parse(v.input), class_hash: '0'.repeat(64), ...UNKNOWN }, v.classes, NONE), 'E_DESCRIBE');
});

test('a member another kind defines is still refused', () => {
  const v = vector('describe/class');
  const cls = JSON.parse(v.input);
  const obj = JSON.parse(vector('describe/object').input);
  for (const [m, value] of [['class_hash', cls.class_hash], ['methods', {}], ['descriptor', cls.descriptor], ['call', obj.call], ['object_id', obj.object_id], ['short_id', obj.short_id], ['same_as', obj.same_as], ['domains', []], ['rule', 'x'], ['host', 'x'], ['extensions', {}], ['resolved', {}], ['class', cls.class], ['object', {}]]) assert.equal(describe({ ...FLANSWER, [m]: value }), 'E_DESCRIBE', `function answer with ${m}`);
  for (const [m, value] of [['fn', 'rates.example.org/fx_rate'], ['fn_hash', '0'.repeat(64)], ['args', {}], ['returns', 'string'], ['call', obj.call], ['short_id', obj.short_id], ['domains', []], ['listed', true], ['source', {}], ['tests', {}]]) assert.equal(describe({ ...cls, [m]: value }, v.classes, NONE), 'E_DESCRIBE', `class answer with ${m}`);
});

test('object and catalogue answers keep their exact members', () => {
  const v = vector('describe/object');
  assert.equal(codeOf(() => checkDescribe(v.input, v.classes)), 'OK');
  assert.equal(codeOf(() => checkDescribe(JSON.stringify({ ...JSON.parse(v.input), x_rank: 3 }), v.classes)), 'E_DESCRIBE');
  const c = vector('describe/catalog');
  assert.equal(codeOf(() => checkDescribe(c.input, c.classes ?? {})), 'OK');
  assert.equal(codeOf(() => checkDescribe(JSON.stringify({ ...JSON.parse(c.input), x_rank: 3 }), c.classes ?? {})), 'E_DESCRIBE');
});

test('the objects inside an answer keep their exact members (method entries, tests, source)', () => {
  const v = vector('describe/class');
  const cls = JSON.parse(v.input);
  const m = Object.keys(cls.methods).sort()[0];
  const inner = clone(cls);
  inner.methods[m].x_rank = 3;
  assert.equal(codeOf(() => checkDescribe(JSON.stringify(inner), v.classes)), 'E_DESCRIBE');
  const fts = vector('describe/function-tests-source');
  assert.equal(codeOf(() => checkDescribe(fts.input, fts.classes ?? {}, fts.functions)), 'OK');
  for (const member of ['tests', 'source']) {
    const b = JSON.parse(fts.input);
    b[member].x_rank = 3;
    assert.equal(codeOf(() => checkDescribe(JSON.stringify(b), fts.classes ?? {}, fts.functions)), 'E_DESCRIBE', member);
  }
});

// ------------------------------------------------------------------------------------------
// 9.6 and 16.8: listed find results
// ------------------------------------------------------------------------------------------

const FR = JSON.parse(vector('describe/find-result-listed').input);
const find = (r) => codeOf(() => checkFindResult(JSON.stringify(r)));

test('a listed find result, the same name held, and unknown members pass', () => {
  assert.equal(find(FR), 'OK');
  assert.equal(find(without(FR, ...LISTED)), 'OK');
  assert.equal(find({ ...FR, ...UNKNOWN }), 'OK');
});

test('a find result: listed, mesh, publisher and last_seen go together', () => {
  for (const m of ['listed', 'mesh', 'publisher', 'last_seen']) assert.equal(find(without(FR, m)), 'E_DESCRIBE', m);
  const held = without(FR, ...LISTED);
  for (const m of ['mesh', 'last_seen']) assert.equal(find({ ...held, [m]: FR[m] }), 'E_DESCRIBE', m);
  for (const listed of [false, 'true', 1, null]) assert.equal(find({ ...FR, listed }), 'E_DESCRIBE', String(listed));
});

test('a listed find result names its fn; its mesh is the origin of fn\'s host; last_seen a date', () => {
  assert.equal(find(without(FR, 'fn')), 'E_DESCRIBE');
  assert.equal(find({ ...FR, fn: 5 }), 'E_DESCRIBE');
  for (const mesh of ['https://other.example.org', 'https://source.example.org/', 'http://source.example.org', 'http://127.0.0.1:8081']) assert.equal(find({ ...FR, mesh }), 'E_DESCRIBE', mesh);
  assert.equal(find({ ...FR, fn: 'source.local.invalid/fx_rate', publisher: 'source.local.invalid', mesh: 'http://127.0.0.1:8081' }), 'OK');
  for (const last_seen of ['2026-11-30T00:00:00.000000Z', '2026-13-01', 20261130]) assert.equal(find({ ...FR, last_seen }), 'E_DESCRIBE', String(last_seen));
});

// ------------------------------------------------------------------------------------------
// The vector runner: the kinds that are not this library's are skipped, visibly, with a reason
// ------------------------------------------------------------------------------------------

test('the runner lists every skipped kind with its reason (files kinds and key-not-held: tools/files.py)', () => {
  const { SKIPPED_KINDS, SKIP_REASONS, FILES_KINDS } = runnerModule;
  assert.deepEqual([...SKIPPED_KINDS].sort(), [...FORMULA, ...FILES, ...CONVENIENCE, ...CLASS_LAYER].sort());
  assert.deepEqual(Object.keys(SKIP_REASONS).sort(), [...SKIPPED_KINDS].sort());
  for (const [k, reason] of Object.entries(SKIP_REASONS)) assert.ok(typeof reason === 'string' && reason.trim().length > 0, k);
  for (const k of [...FILES, ...CONVENIENCE]) assert.match(SKIP_REASONS[k], /tools\/files\.py/, k);
  assert.deepEqual([...FILES_KINDS], FILES);
});

test('every files-host and key-not-held vector gets the skip line, in process (118)', async () => {
  const run = runnerModule.makeRunner(lib, (b) => createHash('sha256').update(b).digest('hex'));
  let n = 0;
  for (const v of loadVectors().filter((x) => [...FILES, ...CONVENIENCE].includes(x.kind))) {
    assert.deepEqual(await run(v), { id: v.id, error: null, skipped: v.kind }, v.id);
    n++;
  }
  assert.equal(n, 118);
});

// ------------------------------------------------------------------------------------------
// Every receipt in the new vectors verifies by section 10 (spec 14: "Every receipt in them is signed with the
// vector keys of tools/gen_vectors.py and verifies by section 10 with its host's key document alone"). Verification
// is unchanged by spec-0.7.1 (F2.6): a guard, which passes before the implementation as after it.
// ------------------------------------------------------------------------------------------

test('every receipt of the asof-pick vectors verifies by section 10 (16 of 18; the tampered one E_SIGNATURE, the unknown key E_KEY_UNKNOWN)', () => {
  let seen = 0;
  let ok = 0;
  for (const v of loadVectors().filter((x) => x.kind === 'asof-pick')) {
    const keys = receiptKeys(lib, v);
    for (const [h, text] of Object.entries(v.receipts)) {
      const r = verify(text, keys, null, null);
      seen++;
      if (v.error === 'E_SIGNATURE' || v.error === 'E_KEY_UNKNOWN') {
        assert.deepEqual([r.ok, r.code], [false, v.error], v.id);
        continue;
      }
      assert.deepEqual([r.ok, r.code, r.level], [true, 'OK', 'signed'], `${v.id} ${h}: ${r.code} ${r.detail}`);
      assert.equal(r.hash, receiptHash(text), v.id);
      const receipt = JSON.parse(text);
      assert.equal(r.key, receipt.computed_by, v.id);
      assert.equal(receipt.publisher, v.host, v.id);
      if (v.id === 'invalid/asof-pick-receipt-other-hash') assert.notEqual(r.hash, h); // its host serves it under another hash
      else assert.equal(r.hash, h, v.id);
      if (v.valid && v.picked === h) assert.equal('withdrawn' in receipt, v.outcome === 'not_covered', v.id);
      ok++;
    }
  }
  assert.deepEqual([seen, ok], [18, 16]);
});

test('the receipt of the new envelope vectors verifies, and its envelope checks', () => {
  const v = vector('envelope/job-result-reused-for-named-asof');
  const r = checkEnvelope(v.status, v.input, receiptKeys(lib, v), v.request);
  assert.deepEqual([r.ok, r.receiptHash, r.trust], [true, v.receipt_hash, v.trust]);
  assert.equal(verify(JSON.stringify(JSON.parse(v.input).receipt), receiptKeys(lib, v), null, null).hash, v.receipt_hash);
});
